import { randomUUID } from "node:crypto";
import { requireOwnUploads } from "../lib/file-access.js";
import { createImageZipStream } from "../lib/image-zip.js";
import { z } from "zod";
import { parse } from "../lib/validation.js";
import { hasPermission, hasRole } from "../lib/authz.js";
import { HttpError } from "../lib/http-error.js";
import { audit } from "../lib/audit.js";
import { createNotification, publishNotification } from "../lib/notifications.js";
import { queuePushNotification } from "../lib/push-notifications.js";

const createSchema = z.object({
  type: z.enum(["DIRECT", "GROUP", "DEPARTMENT", "PROJECT", "ANNOUNCEMENT"]),
  name: z.string().trim().min(2).max(200).optional(),
  description: z.string().max(2000).optional(),
  departmentId: z.uuid().nullable().optional(),
  memberIds: z.array(z.uuid()).default([]),
});

const renameGroupSchema = z.object({
  name: z.string().trim().min(2).max(200),
});

// Group membership is a separate activity from message delivery. A fresh event
// ID makes a legitimate leave/rejoin produce a new notification, while the
// existing-member guard prevents duplicates for an unchanged membership.
async function notifyAddedGroupMembers(app, conversation, members, actor) {
  if (conversation.type !== "GROUP") return;
  const eventId = randomUUID();
  const actorName = actor.displayName || "A colleague";
  const groupName = conversation.name || "Unnamed group";
  await Promise.all(
    members
      .filter(({ userId }) => userId !== actor.id)
      .map(({ userId }) =>
        createNotification(app, {
          userId,
          type: "GROUP_MEMBER_ADDED",
          title: "Added to a group",
          body: `${actorName} added you to the group "${groupName}".`,
          relatedEntityType: "CONVERSATION",
          relatedEntityId: conversation.id,
          deduplicationKey: `group-member-added:${conversation.id}:${userId}:${eventId}`,
        }),
      ),
  );
}

const messageSchema = z
  .object({
    content: z.string().trim().max(20000),
    replyToMessageId: z.uuid().nullable().optional(),
    attachmentIds: z.array(z.uuid()).max(50).default([]),
  })
  .refine(
    (x) => x.content.length || x.attachmentIds.length,
    "Write a message or attach a file",
  );

const forwardSchema = z.strictObject({
  conversationIds: z.array(z.uuid()).max(20).default([]),
  userIds: z.array(z.uuid()).max(20).default([]),
}).refine(({ conversationIds, userIds }) =>
  conversationIds.length + userIds.length > 0 &&
  conversationIds.length + userIds.length <= 20,
  "Select between 1 and 20 recipients",
);

const editSchema = z.object({ content: z.string().trim().min(1).max(20000) });
const reactionSchema = z.object({
  emoji: z.string().trim().min(1).max(32),
});

const reactionNotificationLabel = (value) =>
  ({
    ":ship-it:": "Ship it",
    ":approved:": "Approved",
    ":great-idea:": "Great idea",
    ":excellent:": "Excellent",
    ":magic:": "Magic",
    ":teamwork:": "Teamwork",
  })[value] || value;

async function createOrReactivateReactionNotification(app, input) {
  const existing = await app.prisma.notification.findUnique({
    where: { deduplicationKey: input.deduplicationKey },
  });

  if (!existing) return createNotification(app, input);

  const notification = await app.prisma.notification.update({
    where: { id: existing.id },
    data: {
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      relatedEntityType: input.relatedEntityType,
      relatedEntityId: input.relatedEntityId,
      isRead: false,
      readAt: null,
      createdAt: new Date(),
    },
  });
  app.io
    ?.to(`user:${input.userId}`)
    .emit("notification:created", notification);
  await queuePushNotification(app, notification);
  return notification;
}

const conversationInclude = {
  members: {
    where: { leftAt: null },
    include: {
      user: {
        select: { id: true, displayName: true, email: true, lastSeenAt: true },
      },
    },
  },
  messages: {
    where: { deletedAt: null, type: { not: "SYSTEM" } },
    take: 1,
    orderBy: { createdAt: "desc" },
    include: { sender: { select: { id: true, displayName: true } } },
  },
};

const messageInclude = {
  sender: { select: { id: true, displayName: true, email: true } },
  replyToMessage: {
    select: {
      id: true,
      content: true,
      sender: { select: { id: true, displayName: true } },
    },
  },
  attachments: { include: { file: true } },
  receipts: {
    select: {
      userId: true,
      deliveredAt: true,
      readAt: true,
      user: { select: { id: true, displayName: true } },
    },
  },
  reactions: {
    select: {
      emoji: true,
      userId: true,
      createdAt: true,
      user: { select: { id: true, displayName: true } },
    },
    orderBy: { createdAt: "asc" },
  },
  pin: {
    select: {
      pinnedAt: true,
      pinnedBy: { select: { id: true, displayName: true } },
    },
  },
};

function extractHttpLinks(content = "") {
  const matches = content.match(/https?:\/\/[^\s<>"']+/gi) || [];
  return [
    ...new Set(
      matches
        .map((value) => value.replace(/[),.;!?]+$/g, ""))
        .filter(Boolean),
    ),
  ];
}

async function requireMembership(app, conversationId, userId) {
  const membership = await app.prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
  });
  if (!membership || membership.leftAt)
    throw new HttpError(
      403,
      "CONVERSATION_MEMBER_REQUIRED",
      "Conversation membership is required",
    );
  return membership;
}

async function unreadMessageState(app, userId) {
  const receipts = await app.prisma.messageReceipt.findMany({
    where: {
      userId,
      readAt: null,
      message: { deletedAt: null, type: { not: "SYSTEM" } },
    },
    select: { message: { select: { conversationId: true } } },
  });
  const counts = new Map();
  for (const receipt of receipts) {
    const conversationId = receipt.message.conversationId;
    counts.set(conversationId, (counts.get(conversationId) || 0) + 1);
  }
  return counts;
}

async function unreadReactionState(app, userId) {
  const notifications = await app.prisma.notification.findMany({
    where: {
      userId,
      isRead: false,
      type: "MESSAGE_REACTION",
      relatedEntityType: "MESSAGE",
      relatedEntityId: { not: null },
    },
    select: { relatedEntityId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  const relatedIds = [
    ...new Set(notifications.map((item) => item.relatedEntityId).filter(Boolean)),
  ];
  if (!relatedIds.length)
    return { counts: new Map(), targets: new Map() };

  const messages = await app.prisma.message.findMany({
    where: { id: { in: relatedIds }, deletedAt: null },
    select: {
      id: true,
      conversationId: true,
      type: true,
      replyToMessageId: true,
    },
  });
  const byId = new Map(messages.map((message) => [message.id, message]));
  const counts = new Map();
  const targets = new Map();

  for (const notification of notifications) {
    const related = byId.get(notification.relatedEntityId);
    if (!related) continue;
    const targetMessageId =
      related.type === "SYSTEM" && related.replyToMessageId
        ? related.replyToMessageId
        : related.id;
    counts.set(
      related.conversationId,
      (counts.get(related.conversationId) || 0) + 1,
    );
    if (!targets.has(related.conversationId))
      targets.set(related.conversationId, targetMessageId);
  }
  return { counts, targets };
}

async function reactionNotificationIdsForConversation(
  app,
  userId,
  conversationId,
  targetMessageId = null,
) {
  const notifications = await app.prisma.notification.findMany({
    where: {
      userId,
      isRead: false,
      type: "MESSAGE_REACTION",
      relatedEntityType: "MESSAGE",
      relatedEntityId: { not: null },
    },
    select: { id: true, relatedEntityId: true },
  });
  const relatedIds = [
    ...new Set(notifications.map((item) => item.relatedEntityId).filter(Boolean)),
  ];
  if (!relatedIds.length) return [];

  const messages = await app.prisma.message.findMany({
    where: { id: { in: relatedIds }, conversationId },
    select: { id: true, type: true, replyToMessageId: true },
  });
  const byId = new Map(messages.map((message) => [message.id, message]));

  return notifications
    .filter((notification) => {
      const related = byId.get(notification.relatedEntityId);
      if (!related) return false;
      const actualTarget =
        related.type === "SYSTEM" && related.replyToMessageId
          ? related.replyToMessageId
          : related.id;
      return !targetMessageId || actualTarget === targetMessageId;
    })
    .map((notification) => notification.id);
}

async function markConversationReactionNotificationsRead(
  app,
  userId,
  conversationId,
  readAt = new Date(),
  targetMessageId = null,
) {
  const notificationIds = await reactionNotificationIdsForConversation(
    app,
    userId,
    conversationId,
    targetMessageId,
  );
  if (!notificationIds.length) return 0;

  const result = await app.prisma.notification.updateMany({
    where: { id: { in: notificationIds }, userId, isRead: false },
    data: { isRead: true, readAt },
  });
  if (result.count)
    app.io?.to(`user:${userId}`).emit("notification:updated", {
      type: "MESSAGE_REACTION",
      conversationId,
      notificationIds,
      isRead: true,
    });
  return result.count;
}

async function messageReceiptsForUser(app, userId, messageIds, extraWhere = {}) {
  if (!messageIds.length) return [];
  return app.prisma.messageReceipt.findMany({
    where: {
      userId,
      messageId: { in: messageIds },
      ...extraWhere,
    },
    select: {
      messageId: true,
      deliveredAt: true,
      readAt: true,
      message: { select: { conversationId: true, senderId: true, createdAt: true } },
    },
  });
}

function emitReceiptUpdates(app, userId, receipts, changes) {
  const byConversation = new Map();
  for (const receipt of receipts) {
    const conversationId = receipt.message.conversationId;
    const ids = byConversation.get(conversationId) || [];
    ids.push(receipt.messageId);
    byConversation.set(conversationId, ids);
  }
  for (const [conversationId, messageIds] of byConversation) {
    app.io?.to(`conversation:${conversationId}`).emit("message:receipt-updated", {
      conversationId,
      userId,
      messageIds,
      ...changes,
    });
  }
}

async function markMessageNotificationsRead(app, userId, messageIds, readAt) {
  if (!messageIds.length) return 0;
  const result = await app.prisma.notification.updateMany({
    where: {
      userId,
      isRead: false,
      type: { in: ["MESSAGE", "MESSAGE_REACTION"] },
      relatedEntityType: "MESSAGE",
      relatedEntityId: { in: messageIds },
    },
    data: { isRead: true, readAt },
  });
  if (result.count)
    app.io?.to(`user:${userId}`).emit("notification:updated", {
      messageIds,
      isRead: true,
    });
  return result.count;
}

export default async function conversationRoutes(app) {
  app.addHook("preHandler", app.authenticate);

  app.get("/conversations", async (request) => {
    const data = await app.prisma.conversation.findMany({
      where: {
        members: { some: { userId: request.authUser.id, leftAt: null } },
        isArchived: false,
      },
      include: conversationInclude,
      orderBy: { updatedAt: "desc" },
    });
    const [messageCounts, reactionState] = await Promise.all([
      unreadMessageState(app, request.authUser.id),
      unreadReactionState(app, request.authUser.id),
    ]);
    const enriched = data.map((conversation) => {
      const unreadMessageCount = messageCounts.get(conversation.id) || 0;
      const unreadReactionCount =
        reactionState.counts.get(conversation.id) || 0;
      return {
        ...conversation,
        unreadMessageCount,
        unreadReactionCount,
        unreadCount: unreadMessageCount + unreadReactionCount,
        unreadReactionMessageId:
          reactionState.targets.get(conversation.id) || null,
      };
    });
    return { success: true, data: enriched };
  });

  app.post("/conversations", async (request, reply) => {
    if (!hasPermission(request.authUser, "conversations.create"))
      throw new HttpError(
        403,
        "PERMISSION_DENIED",
        "You cannot create conversations",
      );
    const input = parse(createSchema, request.body);
    let memberIds = [...new Set([request.authUser.id, ...input.memberIds])];
    const activeCount = await app.prisma.user.count({
      where: { id: { in: memberIds }, status: "ACTIVE" },
    });
    if (activeCount !== memberIds.length)
      throw new HttpError(
        400,
        "INVALID_MEMBERS",
        "Select active organization members",
      );
    if (
      input.type !== "DIRECT" &&
      !["GROUP", "PROJECT"].includes(input.type) &&
      !hasRole(request.authUser, "SYSTEM_ADMIN") &&
      !hasRole(request.authUser, "MANAGER")
    )
      throw new HttpError(
        403,
        "CHANNEL_CREATE_DENIED",
        "A manager must create department or announcement channels",
      );
    if (input.type === "DIRECT") {
      if (memberIds.length !== 2)
        throw new HttpError(
          400,
          "DIRECT_CONVERSATION_MEMBERS",
          "Direct conversation requires exactly two members",
        );
      const directKey = [...memberIds].sort().join(":");
      const existing = await app.prisma.conversation.findUnique({
        where: { directKey },
        include: conversationInclude,
      });
      if (existing) return { success: true, data: existing };
      const conversation = await app.prisma.conversation.create({
        data: {
          type: "DIRECT",
          directKey,
          ownerId: request.authUser.id,
          members: {
            create: memberIds.map((userId) => ({
              userId,
              role: userId === request.authUser.id ? "OWNER" : "MEMBER",
            })),
          },
        },
        include: conversationInclude,
      });
      memberIds.forEach((userId) =>
        app.io
          ?.in(`user:${userId}`)
          .socketsJoin(`conversation:${conversation.id}`),
      );
      app.io
        ?.to(memberIds.map((id) => `user:${id}`))
        .emit("conversation:updated", { id: conversation.id });
      await audit(app, request, {
        actionType: "CONVERSATION_CREATED",
        entityType: "CONVERSATION",
        entityId: conversation.id,
        afterData: { type: "DIRECT", memberCount: memberIds.length },
      });
      reply.status(201);
      return { success: true, data: conversation };
    }
    if (!input.name)
      throw new HttpError(
        400,
        "CONVERSATION_NAME_REQUIRED",
        "A name is required for this conversation type",
      );
    const conversation = await app.prisma.conversation.create({
      data: {
        type: input.type,
        name: input.name,
        description: input.description,
        departmentId: input.departmentId,
        ownerId: request.authUser.id,
        members: {
          create: memberIds.map((userId) => ({
            userId,
            role: userId === request.authUser.id ? "OWNER" : "MEMBER",
          })),
        },
      },
      include: conversationInclude,
    });
    memberIds.forEach((userId) =>
      app.io
        ?.in(`user:${userId}`)
        .socketsJoin(`conversation:${conversation.id}`),
    );
    app.io
      ?.to(memberIds.map((id) => `user:${id}`))
      .emit("conversation:updated", { id: conversation.id });
    await audit(app, request, {
      actionType: "GROUP_CREATED",
      entityType: "CONVERSATION",
      entityId: conversation.id,
      afterData: { name: conversation.name, type: conversation.type, memberCount: memberIds.length },
    });
    await notifyAddedGroupMembers(app, conversation, conversation.members, request.authUser);
    reply.status(201);
    return { success: true, data: conversation };
  });

  // A group member can change a GROUP name; direct messages and system channels stay untouched.
  app.patch("/conversations/:id", async (request) => {
    await requireMembership(app, request.params.id, request.authUser.id);
    const input = parse(renameGroupSchema, request.body);
    const conversation = await app.prisma.conversation.findUnique({
      where: { id: request.params.id },
      select: { id: true, type: true, name: true },
    });
    if (!conversation || conversation.type !== "GROUP")
      throw new HttpError(
        400,
        "GROUP_RENAME_NOT_ALLOWED",
        "Only group conversations can be renamed",
      );

    if (conversation.name === input.name)
      return { success: true, data: conversation };

    const updated = await app.prisma.conversation.update({
      where: { id: conversation.id },
      data: { name: input.name },
      select: { id: true, type: true, name: true },
    });
    await audit(app, request, {
      actionType: "GROUP_RENAMED",
      entityType: "CONVERSATION",
      entityId: conversation.id,
      beforeData: { name: conversation.name },
      afterData: { name: updated.name },
    });
    app.io
      ?.to(`conversation:${conversation.id}`)
      .emit("conversation:updated", { id: conversation.id });
    return { success: true, data: updated };
  });

  app.get("/conversations/:id/messages", async (request) => {
    await requireMembership(app, request.params.id, request.authUser.id);
    const query = parse(
      z.object({
        cursor: z.uuid().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
      }),
      request.query,
    );
    const data = await app.prisma.message.findMany({
      where: {
        conversationId: request.params.id,
        type: { not: "SYSTEM" },
      },
      include: messageInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const nextCursor = data.length === query.limit ? data.at(-1)?.id : null;
    return { success: true, data: data.reverse(), meta: { nextCursor } };
  });

  // A ZIP contains only the images attached to this ONE existing message.
  // Resolve attachments on the server; clients cannot pass arbitrary file IDs.
  app.get("/conversations/:id/messages/:messageId/images/archive", async (request, reply) => {
    const { id, messageId } = parse(z.object({
      id: z.uuid(),
      messageId: z.uuid(),
    }), request.params);
    await requireMembership(app, id, request.authUser.id);
    const message = await app.prisma.message.findFirst({
      where: {
        id: messageId,
        conversationId: id,
        deletedAt: null,
        type: { not: "SYSTEM" },
      },
      include: { attachments: { include: { file: true } } },
    });
    if (!message)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    const safeImageTypes = new Set([
      "image/jpeg", "image/png", "image/gif", "image/webp", "image/avif",
    ]);
    const images = message.attachments
      .map(({ file }) => file)
      .filter((file) =>
        !file.deletedAt &&
        file.scanStatus !== "INFECTED" &&
        safeImageTypes.has(file.mimeType?.split(";")[0].trim().toLowerCase()),
      );
    if (!images.length)
      throw new HttpError(404, "MESSAGE_IMAGES_NOT_FOUND", "This message has no downloadable images");

    const archive = createImageZipStream(images.map((file) => ({
      originalName: file.originalName,
      sizeBytes: file.sizeBytes,
      open: () => app.minio.getObject(file.bucket, file.objectKey),
    })));
    return reply
      .header("cache-control", "private, no-store")
      .header("x-content-type-options", "nosniff")
      .header("content-disposition", `attachment; filename="message-images-${messageId}.zip"`)
      .type("application/zip")
      .send(archive);
  });

  app.post("/conversations/:id/messages", async (request, reply) => {
    const membership = await requireMembership(
      app,
      request.params.id,
      request.authUser.id,
    );
    const conversation = await app.prisma.conversation.findUnique({
      where: { id: request.params.id },
    });
    if (
      conversation.isArchived ||
      (conversation.type === "ANNOUNCEMENT" && membership.role === "MEMBER")
    )
      throw new HttpError(
        403,
        "POST_DENIED",
        "You cannot post to this conversation",
      );
    if (!hasPermission(request.authUser, "messages.send"))
      throw new HttpError(403, "PERMISSION_DENIED", "You cannot send messages");
    const input = parse(messageSchema, request.body);
    await requireOwnUploads(app, request.authUser, input.attachmentIds);
    if (input.replyToMessageId) {
      const replyTarget = await app.prisma.message.findUnique({
        where: { id: input.replyToMessageId },
      });
      if (!replyTarget || replyTarget.conversationId !== request.params.id)
        throw new HttpError(
          400,
          "MESSAGE_REPLY_INVALID",
          "Reply target is not in this conversation",
        );
    }
    const message = await app.prisma.message.create({
      data: {
        conversationId: request.params.id,
        senderId: request.authUser.id,
        content: input.content,
        replyToMessageId: input.replyToMessageId,
        attachments: {
          create: input.attachmentIds.map((fileId) => ({ fileId })),
        },
      },
      include: messageInclude,
    });
    await app.prisma.conversation.update({
      where: { id: request.params.id },
      data: { updatedAt: new Date() },
    });
    if (input.attachmentIds.length) {
      await audit(app, request, {
        actionType: "MESSAGE_FILES_SENT",
        entityType: "MESSAGE",
        entityId: message.id,
        metadata: { conversationId: request.params.id, attachmentCount: input.attachmentIds.length },
      });
    }

    const members = await app.prisma.conversationMember.findMany({
      where: {
        conversationId: request.params.id,
        leftAt: null,
        userId: { not: request.authUser.id },
      },
      select: { userId: true },
    });
    if (members.length)
      await app.prisma.messageReceipt.createMany({
        data: members.map(({ userId }) => ({ messageId: message.id, userId })),
        skipDuplicates: true,
      });
    await Promise.all(
      members.map(({ userId }) =>
        createNotification(app, {
          userId,
          type: "MESSAGE",
          title: `New message from ${request.authUser.displayName}`,
          body: input.content.slice(0, 180),
          relatedEntityType: "MESSAGE",
          relatedEntityId: message.id,
        }),
      ),
    );
    const enrichedMessage = await app.prisma.message.findUnique({
      where: { id: message.id },
      include: messageInclude,
    });
    app.io
      ?.to(`conversation:${request.params.id}`)
      .emit("message:created", enrichedMessage);
    reply.status(201);
    return { success: true, data: enrichedMessage };
  });

  // Forwarding deliberately grants access only to attachments already linked to
  // an accessible, live message. Never accept arbitrary file IDs from clients.
  app.post("/conversations/:id/messages/:messageId/forward", async (request, reply) => {
    const { id, messageId } = parse(z.object({ id: z.uuid(), messageId: z.uuid() }), request.params);
    const input = parse(forwardSchema, request.body);
    const actor = request.authUser;
    if (!hasPermission(actor, "messages.send"))
      throw new HttpError(403, "PERMISSION_DENIED", "You cannot send messages");

    // All destinations, snapshots, receipts, audit and notification rows commit
    // together. A denied destination must never leave a partially forwarded batch.
    const result = await app.prisma.$transaction(async (tx) => {
      await requireMembership({ prisma: tx }, id, actor.id);
      const source = await tx.message.findFirst({
        where: { id: messageId, conversationId: id, deletedAt: null, type: { not: "SYSTEM" } },
        include: { attachments: { include: { file: { include: { driveItem: true } } } } },
      });
      if (!source)
        throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
      if (!source.content.trim() && !source.attachments.length)
        throw new HttpError(400, "MESSAGE_EMPTY", "There is nothing to forward");
      if (source.attachments.some(({ file }) =>
        !file || file.deletedAt || file.scanStatus === "INFECTED" || file.driveItem))
        throw new HttpError(403, "ATTACHMENT_ACCESS_DENIED", "An attachment cannot be forwarded");

      const destinationIds = new Set(input.conversationIds);
      const createdConversations = [];
      for (const userId of [...new Set(input.userIds)].sort()) {
        if (userId === actor.id)
          throw new HttpError(400, "INVALID_MEMBERS", "Select another active colleague");
        const person = await tx.user.findFirst({ where: { id: userId, status: "ACTIVE" }, select: { id: true } });
        if (!person)
          throw new HttpError(400, "INVALID_MEMBERS", "Select active organization members");
        const directKey = [actor.id, userId].sort().join(":");
        let direct = await tx.conversation.findUnique({ where: { directKey } });
        if (!direct) {
          if (!hasPermission(actor, "conversations.create"))
            throw new HttpError(403, "PERMISSION_DENIED", "You cannot create conversations");
          direct = await tx.conversation.create({
            data: {
              type: "DIRECT", directKey, ownerId: actor.id,
              members: { create: [
                { userId: actor.id, role: "OWNER" }, { userId, role: "MEMBER" },
              ] },
            },
          });
          createdConversations.push({ id: direct.id, userIds: [actor.id, userId] });
          await audit(app, request, {
            actionType: "CONVERSATION_CREATED", entityType: "CONVERSATION",
            entityId: direct.id, afterData: { type: "DIRECT", memberCount: 2 },
          }, tx);
        }
        await requireMembership({ prisma: tx }, direct.id, userId);
        destinationIds.add(direct.id);
      }

      const destinations = [];
      for (const conversationId of [...destinationIds].sort()) {
        const membership = await requireMembership({ prisma: tx }, conversationId, actor.id);
        const conversation = await tx.conversation.findUnique({ where: { id: conversationId } });
        if (!conversation || conversation.isArchived ||
          (conversation.type === "ANNOUNCEMENT" && membership.role === "MEMBER"))
          throw new HttpError(403, "POST_DENIED", "You cannot post to this conversation");
        const members = await tx.conversationMember.findMany({
          where: { conversationId, leftAt: null, userId: { not: actor.id } },
          select: { userId: true },
        });
        destinations.push({ conversationId, members });
      }

      const messages = [];
      const notificationRows = [];
      for (const { conversationId, members } of destinations) {
        const message = await tx.message.create({
          data: {
            conversationId, senderId: actor.id, content: source.content,
            type: source.type, isForwarded: true,
            attachments: { create: source.attachments.map(({ fileId }) => ({ fileId })) },
            receipts: { create: members.map(({ userId }) => ({ userId })) },
          },
          include: messageInclude,
        });
        messages.push(message);
        await tx.conversation.update({
          where: { id: conversationId }, data: { updatedAt: new Date() },
        });
        await audit(app, request, {
          actionType: "MESSAGE_FORWARDED", entityType: "MESSAGE", entityId: message.id,
          metadata: { conversationId, sourceMessageId: source.id, attachmentCount: source.attachments.length },
        }, tx);
        notificationRows.push(...members.map(({ userId }) => ({
          userId, type: "MESSAGE", title: `New message from ${actor.displayName}`,
          body: source.content.slice(0, 180) || "Attachment",
          relatedEntityType: "MESSAGE", relatedEntityId: message.id,
        })));
      }
      const notifications = notificationRows.length
        ? await tx.notification.createManyAndReturn({ data: notificationRows })
        : [];
      return { messages, notifications, createdConversations };
    }, { isolationLevel: "Serializable", timeout: 15000 });

    // Existing and newly created conversations receive the same realtime events
    // as normal sends. No event is emitted for a rolled-back transaction.
    for (const conversation of result.createdConversations) {
      for (const userId of conversation.userIds)
        app.io?.in(`user:${userId}`).socketsJoin(`conversation:${conversation.id}`);
      app.io?.to(conversation.userIds.map((userId) => `user:${userId}`))
        .emit("conversation:updated", { id: conversation.id });
    }
    for (const message of result.messages)
      app.io?.to(`conversation:${message.conversationId}`).emit("message:created", message);
    // Notification records are already durable. A push transport failure must
    // not turn a committed forward into a failed request that users retry.
    const publications = await Promise.allSettled(result.notifications.map((notification) =>
      publishNotification(app, notification)));
    for (const publication of publications)
      if (publication.status === "rejected")
        request.log.warn({ err: publication.reason }, "Forward notification delivery failed");
    reply.status(201);
    return { success: true, data: result.messages };
  });

  app.get("/conversations/:id/pins", async (request) => {
    await requireMembership(app, request.params.id, request.authUser.id);
    const data = await app.prisma.messagePin.findMany({
      where: {
        message: {
          conversationId: request.params.id,
          deletedAt: null,
        },
      },
      select: {
        messageId: true,
        pinnedAt: true,
        pinnedBy: { select: { id: true, displayName: true } },
        message: {
          select: {
            id: true,
            content: true,
            createdAt: true,
            sender: { select: { id: true, displayName: true } },
            attachments: {
              select: {
                file: {
                  select: { id: true, originalName: true, mimeType: true },
                },
              },
            },
          },
        },
      },
      orderBy: { pinnedAt: "desc" },
    });
    return { success: true, data };
  });

  app.post("/messages/:id/reactions", async (request) => {
    const input = parse(reactionSchema, request.body);
    const message = await app.prisma.message.findUnique({
      where: { id: request.params.id },
      select: {
        id: true,
        conversationId: true,
        senderId: true,
        sender: { select: { displayName: true } },
        type: true,
        content: true,
        deletedAt: true,
        attachments: { select: { fileId: true }, take: 1 },
      },
    });
    if (!message || message.deletedAt)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    if (message.type === "SYSTEM")
      throw new HttpError(
        400,
        "SYSTEM_MESSAGE_REACTION_DENIED",
        "System activity messages cannot be reacted to",
      );
    await requireMembership(app, message.conversationId, request.authUser.id);

    const key = {
      messageId: message.id,
      userId: request.authUser.id,
      emoji: input.emoji,
    };
    const existing = await app.prisma.messageReaction.findUnique({
      where: { messageId_userId_emoji: key },
    });
    if (existing) {
      await app.prisma.messageReaction.delete({
        where: { messageId_userId_emoji: key },
      });
    } else {
      await app.prisma.messageReaction.create({ data: key });
      if (message.senderId !== request.authUser.id) {
        const reactionText = reactionNotificationLabel(input.emoji);
        await createOrReactivateReactionNotification(app, {
          userId: message.senderId,
          type: "MESSAGE_REACTION",
          title: `${request.authUser.displayName} reacted ${reactionText} to your message`,
          body: message.content.slice(0, 180) || "Attachment",
          relatedEntityType: "MESSAGE",
          relatedEntityId: message.id,
          deduplicationKey: `message-reaction:${message.id}:${request.authUser.id}:${input.emoji}`,
        });
      }
    }

    app.io
      ?.to(`conversation:${message.conversationId}`)
      .emit("message:reaction-updated", {
        conversationId: message.conversationId,
        messageId: message.id,
        emoji: input.emoji,
        userId: request.authUser.id,
        added: !existing,
      });
    return {
      success: true,
      data: { added: !existing, emoji: input.emoji },
    };
  });

  app.post("/messages/:id/pin", async (request) => {
    const message = await app.prisma.message.findUnique({
      where: { id: request.params.id },
      select: { id: true, conversationId: true, deletedAt: true },
    });
    if (!message || message.deletedAt)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    await requireMembership(app, message.conversationId, request.authUser.id);

    const pin = await app.prisma.messagePin.upsert({
      where: { messageId: message.id },
      create: { messageId: message.id, pinnedById: request.authUser.id },
      update: { pinnedById: request.authUser.id, pinnedAt: new Date() },
      select: {
        messageId: true,
        pinnedAt: true,
        pinnedBy: { select: { id: true, displayName: true } },
      },
    });
    app.io
      ?.to(`conversation:${message.conversationId}`)
      .emit("message:pin-updated", {
        conversationId: message.conversationId,
        messageId: message.id,
        pinned: true,
      });
    return { success: true, data: pin };
  });

  app.delete("/messages/:id/pin", async (request) => {
    const message = await app.prisma.message.findUnique({
      where: { id: request.params.id },
      select: { id: true, conversationId: true },
    });
    if (!message)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    await requireMembership(app, message.conversationId, request.authUser.id);
    await app.prisma.messagePin.deleteMany({ where: { messageId: message.id } });
    app.io
      ?.to(`conversation:${message.conversationId}`)
      .emit("message:pin-updated", {
        conversationId: message.conversationId,
        messageId: message.id,
        pinned: false,
      });
    return { success: true, data: null };
  });

  app.post("/messages/receipts/delivered", async (request) => {
    const input = parse(
      z
        .object({
          messageIds: z.array(z.uuid()).max(500).default([]),
          allPending: z.boolean().default(false),
        })
        .refine((value) => value.allPending || value.messageIds.length > 0, {
          message: "Provide messageIds or allPending",
        }),
      request.body,
    );
    const pending = await app.prisma.messageReceipt.findMany({
      where: {
        userId: request.authUser.id,
        deliveredAt: null,
        ...(input.allPending ? {} : { messageId: { in: input.messageIds } }),
      },
      select: {
        messageId: true,
        deliveredAt: true,
        readAt: true,
        message: { select: { conversationId: true, senderId: true, createdAt: true } },
      },
      take: 500,
    });
    if (!pending.length) return { success: true, data: { count: 0 } };
    const deliveredAt = new Date();
    const messageIds = pending.map((item) => item.messageId);
    const result = await app.prisma.messageReceipt.updateMany({
      where: {
        userId: request.authUser.id,
        messageId: { in: messageIds },
        deliveredAt: null,
      },
      data: { deliveredAt },
    });
    emitReceiptUpdates(app, request.authUser.id, pending, { deliveredAt });
    return { success: true, data: { count: result.count } };
  });

  app.post("/messages/receipts/read", async (request) => {
    const { messageIds } = parse(
      z.object({ messageIds: z.array(z.uuid()).min(1).max(200) }),
      request.body,
    );
    const receipts = await messageReceiptsForUser(
      app,
      request.authUser.id,
      messageIds,
      { readAt: null },
    );
    if (!receipts.length) return { success: true, data: { count: 0 } };
    const ids = receipts.map((item) => item.messageId);
    const readAt = new Date();
    await app.prisma.messageReceipt.updateMany({
      where: {
        userId: request.authUser.id,
        messageId: { in: ids },
        deliveredAt: null,
      },
      data: { deliveredAt: readAt },
    });
    const result = await app.prisma.messageReceipt.updateMany({
      where: {
        userId: request.authUser.id,
        messageId: { in: ids },
        readAt: null,
      },
      data: { readAt },
    });
    await markMessageNotificationsRead(app, request.authUser.id, ids, readAt);
    emitReceiptUpdates(app, request.authUser.id, receipts, {
      deliveredAt: readAt,
      readAt,
    });
    return { success: true, data: { count: result.count } };
  });

  app.patch("/messages/:id", async (request) => {
    const input = parse(editSchema, request.body);
    const message = await app.prisma.message.findUnique({
      where: { id: request.params.id },
    });
    if (!message || message.deletedAt)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    if (message.type === "SYSTEM")
      throw new HttpError(
        403,
        "SYSTEM_MESSAGE_IMMUTABLE",
        "System activity messages cannot be edited",
      );
    await requireMembership(app, message.conversationId, request.authUser.id);
    if (message.senderId !== request.authUser.id) {
      throw new HttpError(
        403,
        "MESSAGE_EDIT_DENIED",
        "You cannot edit this message",
      );
    }
    if (Date.now() - message.createdAt.getTime() > 15 * 60 * 1000) {
      throw new HttpError(
        409,
        "MESSAGE_EDIT_WINDOW_EXPIRED",
        "The 15-minute edit window has expired",
      );
    }
    const updated = await app.prisma.message.update({
      where: { id: message.id },
      data: { content: input.content, editedAt: new Date() },
      include: messageInclude,
    });
    await audit(app, request, {
      actionType: "MESSAGE_EDITED",
      entityType: "MESSAGE",
      entityId: message.id,
      metadata: { conversationId: message.conversationId },
    });
    app.io
      ?.to(`conversation:${message.conversationId}`)
      .emit("message:updated", updated);
    return { success: true, data: updated };
  });

  app.delete("/messages/:id", async (request) => {
    const message = await app.prisma.message.findUnique({
      where: { id: request.params.id },
    });
    if (!message || message.deletedAt)
      throw new HttpError(404, "MESSAGE_NOT_FOUND", "Message was not found");
    if (message.type === "SYSTEM")
      throw new HttpError(
        403,
        "SYSTEM_MESSAGE_IMMUTABLE",
        "System activity messages cannot be deleted",
      );
    await requireMembership(app, message.conversationId, request.authUser.id);
    if (message.senderId !== request.authUser.id) {
      throw new HttpError(
        403,
        "MESSAGE_DELETE_DENIED",
        "You cannot delete this message",
      );
    }
    const [, , updated] = await app.prisma.$transaction([
      app.prisma.messageReaction.deleteMany({ where: { messageId: message.id } }),
      app.prisma.messagePin.deleteMany({ where: { messageId: message.id } }),
      app.prisma.message.update({
        where: { id: message.id },
        data: { content: "", deletedAt: new Date() },
        include: messageInclude,
      }),
    ]);
    await audit(app, request, {
      actionType: "MESSAGE_DELETED",
      entityType: "MESSAGE",
      entityId: message.id,
      metadata: { conversationId: message.conversationId },
    });
    app.io
      ?.to(`conversation:${message.conversationId}`)
      .emit("message:deleted", {
        id: message.id,
        conversationId: message.conversationId,
      });
    return { success: true, data: updated };
  });

  app.post("/conversations/:id/read", async (request) => {
    const input = parse(
      z
        .object({
          messageId: z.uuid().optional(),
          all: z.boolean().default(false),
        })
        .refine((value) => value.all || value.messageId, {
          message: "Provide messageId or mark the whole conversation as read",
        }),
      request.body,
    );
    await requireMembership(app, request.params.id, request.authUser.id);

    const message = input.all
      ? await app.prisma.message.findFirst({
          where: {
            conversationId: request.params.id,
            deletedAt: null,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: { id: true, conversationId: true, createdAt: true },
        })
      : await app.prisma.message.findUnique({
          where: { id: input.messageId },
          select: { id: true, conversationId: true, createdAt: true },
        });

    if (!message) return { success: true, data: { count: 0 } };
    if (message.conversationId !== request.params.id)
      throw new HttpError(
        400,
        "MESSAGE_NOT_IN_CONVERSATION",
        "Message is not in this conversation",
      );

    const receipts = await app.prisma.messageReceipt.findMany({
      where: {
        userId: request.authUser.id,
        readAt: null,
        message: {
          conversationId: request.params.id,
          deletedAt: null,
          ...(input.all ? {} : { createdAt: { lte: message.createdAt } }),
        },
      },
      select: {
        messageId: true,
        deliveredAt: true,
        readAt: true,
        message: {
          select: { conversationId: true, senderId: true, createdAt: true },
        },
      },
    });
    const readAt = new Date();
    const ids = receipts.map((item) => item.messageId);
    let reactionCount = 0;
    if (ids.length) {
      await app.prisma.messageReceipt.updateMany({
        where: {
          userId: request.authUser.id,
          messageId: { in: ids },
          deliveredAt: null,
        },
        data: { deliveredAt: readAt },
      });
      await app.prisma.messageReceipt.updateMany({
        where: {
          userId: request.authUser.id,
          messageId: { in: ids },
          readAt: null,
        },
        data: { readAt },
      });
      await markMessageNotificationsRead(
        app,
        request.authUser.id,
        ids,
        readAt,
      );
      emitReceiptUpdates(app, request.authUser.id, receipts, {
        deliveredAt: readAt,
        readAt,
      });
    }
    reactionCount = await markConversationReactionNotificationsRead(
      app,
      request.authUser.id,
      request.params.id,
      readAt,
      input.all ? null : message.id,
    );
    await app.prisma.conversationMember.update({
      where: {
        conversationId_userId: {
          conversationId: request.params.id,
          userId: request.authUser.id,
        },
      },
      data: { lastReadMessageId: message.id },
    });
    app.io
      ?.to(`conversation:${request.params.id}`)
      .emit("conversation:read-updated", {
        conversationId: request.params.id,
        userId: request.authUser.id,
        messageId: message.id,
      });
    return {
      success: true,
      data: { count: ids.length + reactionCount },
    };
  });

  app.post("/conversations/:id/reactions/read", async (request) => {
    await requireMembership(app, request.params.id, request.authUser.id);
    const count = await markConversationReactionNotificationsRead(
      app,
      request.authUser.id,
      request.params.id,
    );
    if (count)
      app.io
        ?.to(`conversation:${request.params.id}`)
        .emit("conversation:read-updated", {
          conversationId: request.params.id,
          userId: request.authUser.id,
          reactionNotifications: true,
        });
    return { success: true, data: { count } };
  });

  // Group membership administration belongs to the conversation creator, not
  // to an organization-wide administrator or a member with a stale OWNER role.
  app.post("/conversations/:id/members", async (request) => {
    const membership = await requireMembership(
      app,
      request.params.id,
      request.authUser.id,
    );
    const input = parse(z.object({ userId: z.uuid() }), request.body);
    const conversation = await app.prisma.conversation.findUnique({
      where: { id: request.params.id },
    });
    // GROUP creators must match ownerId; legacy non-DIRECT conversation
    // types keep their existing OWNER membership policy.
    const mayAdd = conversation?.type === "GROUP"
      ? conversation.ownerId === request.authUser.id && membership.role === "OWNER"
      : conversation?.type !== "DIRECT" && membership.role === "OWNER";
    if (!mayAdd)
      throw new HttpError(
        403,
        "GROUP_OWNER_REQUIRED",
        "Only an authorized conversation owner can add members",
      );

    const activeUser = await app.prisma.user.findFirst({
      where: { id: input.userId, status: "ACTIVE" },
      select: { id: true },
    });
    if (!activeUser)
      throw new HttpError(400, "INVALID_MEMBER", "Choose an active user");

    const existing = await app.prisma.conversationMember.findUnique({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: input.userId,
        },
      },
    });
    if (existing && !existing.leftAt)
      throw new HttpError(409, "MEMBER_ALREADY_JOINED", "User is already a group member");

    await app.prisma.conversationMember.upsert({
      where: {
        conversationId_userId: {
          conversationId: conversation.id,
          userId: input.userId,
        },
      },
      create: { conversationId: conversation.id, userId: input.userId },
      update: { leftAt: null, role: "MEMBER", joinedAt: new Date() },
    });

    app.io
      ?.in(`user:${input.userId}`)
      .socketsJoin(`conversation:${conversation.id}`);
    app.io
      ?.to(`conversation:${conversation.id}`)
      .emit("conversation:updated", { id: conversation.id });
    await audit(app, request, {
      actionType: "GROUP_MEMBER_ADDED",
      entityType: "CONVERSATION",
      entityId: conversation.id,
      metadata: { memberId: input.userId },
      afterData: { memberId: input.userId, name: conversation.name },
    });
    await notifyAddedGroupMembers(app, conversation, [{ userId: input.userId }], request.authUser);
    return { success: true, data: null };
  });

  app.delete("/conversations/:id/members/:userId", async (request) => {
    const member = await requireMembership(
      app,
      request.params.id,
      request.authUser.id,
    );
    const conversation = await app.prisma.conversation.findUnique({
      where: { id: request.params.id },
    });
    const removingSelf = request.params.userId === request.authUser.id;
    const isCreator = conversation?.ownerId === request.authUser.id &&
      member.role === "OWNER";
    const mayRemoveOthers = conversation?.type === "GROUP"
      ? isCreator
      : member.role === "OWNER";
    // Keep the regular member Leave Group action, and preserve ownership
    // management for existing non-GROUP conversation types.
    if (
      conversation?.type === "DIRECT" ||
      request.params.userId === conversation?.ownerId ||
      (!removingSelf && !mayRemoveOthers)
    )
      throw new HttpError(
        403,
        "MEMBER_REMOVE_DENIED",
        "Only the group creator can remove other members; creators cannot leave their group",
      );

    const removed = await app.prisma.conversationMember.updateMany({
      where: {
        conversationId: conversation.id,
        userId: request.params.userId,
        leftAt: null,
      },
      data: { leftAt: new Date() },
    });
    if (!removed.count)
      throw new HttpError(404, "MEMBER_NOT_FOUND", "User is not a current group member");

    app.io
      ?.in(`user:${request.params.userId}`)
      .socketsLeave(`conversation:${conversation.id}`);
    await audit(app, request, {
      actionType: "GROUP_MEMBER_REMOVED",
      entityType: "CONVERSATION",
      entityId: conversation.id,
      metadata: { memberId: request.params.userId, selfLeave: removingSelf },
      beforeData: { memberId: request.params.userId, name: conversation.name },
    });
    app.io
      ?.to(`user:${request.params.userId}`)
      .emit("conversation:removed", { id: conversation.id });
    app.io
      ?.to(`conversation:${conversation.id}`)
      .emit("conversation:updated", { id: conversation.id });
    return { success: true, data: null };
  });

  app.get("/messages/search", async (request) => {
    const query = parse(
      z
        .object({
          q: z.string().trim().max(500).default(""),
          conversationId: z.uuid().optional(),
          type: z.enum(["messages", "files", "links"]).default("messages"),
        })
        .superRefine((value, ctx) => {
          if (value.type === "messages" && value.q.length < 2) {
            ctx.addIssue({
              code: "custom",
              path: ["q"],
              message: "Type at least 2 characters to search messages",
            });
          }
        }),
      request.query,
    );

    const membershipFilter = {
      members: { some: { userId: request.authUser.id, leftAt: null } },
    };

    if (query.type === "files") {
      const messages = await app.prisma.message.findMany({
        where: {
          deletedAt: null,
          type: { not: "SYSTEM" },
          conversationId: query.conversationId,
          conversation: membershipFilter,
          attachments: {
            some: {
              file: {
                deletedAt: null,
                ...(query.q
                  ? {
                      originalName: {
                        contains: query.q,
                        mode: "insensitive",
                      },
                    }
                  : {}),
              },
            },
          },
        },
        include: {
          sender: { select: { id: true, displayName: true } },
          attachments: { include: { file: true } },
          conversation: { select: { id: true, name: true, type: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      const needle = query.q.toLowerCase();
      const data = messages
        .flatMap((message) =>
          message.attachments
            .filter(
              ({ file }) =>
                !file.deletedAt &&
                (!needle || file.originalName.toLowerCase().includes(needle)),
            )
            .map(({ file }) => ({
              id: `${message.id}:${file.id}`,
              messageId: message.id,
              conversationId: message.conversationId,
              createdAt: message.createdAt,
              sender: message.sender,
              messagePreview: message.content,
              file,
              conversation: message.conversation,
            })),
        )
        .slice(0, 100);
      return { success: true, data };
    }

    if (query.type === "links") {
      const messages = await app.prisma.message.findMany({
        where: {
          deletedAt: null,
          type: { not: "SYSTEM" },
          conversationId: query.conversationId,
          conversation: membershipFilter,
          content: query.q
            ? { contains: query.q, mode: "insensitive" }
            : { contains: "http", mode: "insensitive" },
        },
        include: {
          sender: { select: { id: true, displayName: true } },
          conversation: { select: { id: true, name: true, type: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 300,
      });
      const needle = query.q.toLowerCase();
      const data = messages
        .flatMap((message) =>
          extractHttpLinks(message.content)
            .filter(
              (url) =>
                !needle ||
                url.toLowerCase().includes(needle) ||
                message.content.toLowerCase().includes(needle),
            )
            .map((url, index) => ({
              id: `${message.id}:link:${index}`,
              messageId: message.id,
              conversationId: message.conversationId,
              createdAt: message.createdAt,
              sender: message.sender,
              messagePreview: message.content,
              url,
              conversation: message.conversation,
            })),
        )
        .slice(0, 100);
      return { success: true, data };
    }

    const data = await app.prisma.message.findMany({
      where: {
        deletedAt: null,
        type: { not: "SYSTEM" },
        content: { contains: query.q, mode: "insensitive" },
        conversationId: query.conversationId,
        conversation: membershipFilter,
      },
      include: {
        ...messageInclude,
        conversation: { select: { id: true, name: true, type: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return { success: true, data };
  });
}

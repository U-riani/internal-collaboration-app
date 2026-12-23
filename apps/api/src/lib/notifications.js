import { queuePushNotification } from "./push-notifications.js";
import { queueNativePushNotification } from "./native-push.js";

// Publish only after the notification row has committed.
export async function publishNotification(app, notification) {
  app.io?.to(`user:${notification.userId}`).emit("notification:created", notification);
  await queuePushNotification(app, notification);
  await queueNativePushNotification(app, notification);
}

export async function createNotification(app, input) {
  let data = input;
  if (
    input.type === "MESSAGE" &&
    input.relatedEntityType === "CONVERSATION" &&
    input.relatedEntityId
  ) {
    const message = await app.prisma.message.findFirst({
      where: { conversationId: input.relatedEntityId },
      select: { id: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (message) {
      data = {
        ...input,
        relatedEntityType: "MESSAGE",
        relatedEntityId: message.id,
      };
    }
  }

  if (data.deduplicationKey) {
    const inserted = await app.prisma.notification.createMany({
      data: [data],
      skipDuplicates: true,
    });
    const notification = await app.prisma.notification.findUnique({
      where: { deduplicationKey: data.deduplicationKey },
    });
    if (inserted.count && notification) {
      await publishNotification(app, notification);
    }
    return notification;
  }

  const notification = await app.prisma.notification.create({ data });
  await publishNotification(app, notification);
  return notification;
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { harness } from "./support/harness.js";

test("forward snapshots text and attachments into authorized conversations atomically", async () => {
  const h = await harness();
  try {
    const { employee, manager, admin } = h.users;
    const open = async (actor, input) => {
      const response = await h.call(actor, "POST", "/conversations", input);
      assert.ok([200, 201].includes(response.statusCode), response.body);
      return response.json().data;
    };
    const sourceChat = await open(employee, { type: "DIRECT", memberIds: [manager.user.id] });
    const target = await open(admin, { type: "GROUP", name: "Forward destination", memberIds: [manager.user.id] });
    const denied = await open(admin, { type: "GROUP", name: "Private destination", memberIds: [employee.user.id] });
    const uploaded = await h.upload(employee, "report.txt", "Forwarded document");
    assert.equal(uploaded.statusCode, 201, uploaded.body);
    const fileId = uploaded.json().data.id;
    const sent = await h.call(employee, "POST", `/conversations/${sourceChat.id}/messages`, {
      content: "Original text", attachmentIds: [fileId],
    });
    assert.equal(sent.statusCode, 201, sent.body);
    const source = sent.json().data;
    assert.equal(source.isForwarded, false);
    const url = `/conversations/${sourceChat.id}/messages/${source.id}/forward`;
    assert.equal((await h.call(admin, "GET", `/files/${fileId}/download`)).statusCode, 403);
    assert.equal((await h.call(admin, "POST", url, { conversationIds: [target.id] })).statusCode, 403);
    assert.equal((await h.call(manager, "POST", url, { conversationIds: [] })).statusCode, 400);
    assert.equal((await h.call(manager, "POST", url, { conversationIds: [target.id], attachmentIds: [randomUUID()] })).statusCode, 400);
    const before = await h.prisma.message.count({ where: { conversationId: target.id } });
    const bad = await h.call(manager, "POST", url, { conversationIds: [target.id, denied.id], userIds: [admin.user.id] });
    assert.equal(bad.statusCode, 403, bad.body);
    assert.equal(await h.prisma.message.count({ where: { conversationId: target.id } }), before);
    assert.equal(await h.prisma.conversation.count({ where: { directKey: [manager.user.id, admin.user.id].sort().join(":") } }), 0);
    const forwarded = await h.call(manager, "POST", url, {
      conversationIds: [target.id, target.id], userIds: [admin.user.id],
    });
    assert.equal(forwarded.statusCode, 201, forwarded.body);
    const copies = forwarded.json().data;
    assert.equal(copies.length, 2);
    const groupCopy = copies.find((message) => message.conversationId === target.id);
    const directCopy = copies.find((message) => message.conversationId !== target.id);
    for (const copy of copies) {
      assert.notEqual(copy.id, source.id);
      assert.equal(copy.senderId, manager.user.id);
      assert.equal(copy.isForwarded, true);
      assert.equal(copy.content, "Original text");
      assert.equal(copy.replyToMessageId, null);
      assert.equal(copy.attachments[0].fileId, fileId);
      assert.equal(copy.reactions.length, 0);
      assert.equal(copy.pin, null);
      assert.ok(copy.receipts.some((receipt) => receipt.userId === admin.user.id && !receipt.readAt));
      assert.equal(await h.prisma.notification.count({ where: {
        userId: admin.user.id, relatedEntityId: copy.id, type: "MESSAGE",
      } }), 1);
    }
    assert.equal(await h.prisma.fileObject.count({ where: { id: fileId } }), 1);
    const downloaded = await h.call(admin, "GET", `/files/${fileId}/download`);
    assert.equal(downloaded.statusCode, 200, downloaded.body);
    assert.equal(downloaded.body, "Forwarded document");
    const edited = await h.call(employee, "PATCH", `/messages/${source.id}`, { content: "Changed original" });
    assert.equal(edited.statusCode, 200, edited.body);
    const removed = await h.call(employee, "DELETE", `/messages/${source.id}`);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.equal((await h.call(manager, "POST", url, { conversationIds: [target.id] })).statusCode, 404);
    const listed = await h.call(admin, "GET", `/conversations/${target.id}/messages`);
    assert.equal(listed.statusCode, 200, listed.body);
    assert.equal(listed.json().data.find((m) => m.id === groupCopy.id).content, "Original text");
    assert.equal((await h.call(admin, "GET", `/files/${fileId}/download`)).statusCode, 200);
    // Forward again and deduplicate an existing direct chat selected twice via
    // the conversation ID and the colleague ID.
    const repeated = await h.call(manager, "POST", `/conversations/${target.id}/messages/${groupCopy.id}/forward`, {
      conversationIds: [directCopy.conversationId], userIds: [admin.user.id],
    });
    assert.equal(repeated.statusCode, 201, repeated.body);
    assert.equal(repeated.json().data.length, 1);
    assert.equal(repeated.json().data[0].attachments[0].fileId, fileId);
    assert.equal(repeated.json().data[0].isForwarded, true);
  } finally { await h.close(); }
});

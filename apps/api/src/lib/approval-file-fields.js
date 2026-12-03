import { HttpError } from "./http-error.js";
import { requireOwnUploads } from "./file-access.js";
export const MAX_FILES_PER_FIELD = 10;
export const MAX_REQUEST_FILES = 50;
export function fileFieldIds(schema, data) {
  return [...new Set(Object.entries(schema || {}).flatMap(([key, field]) =>
    field.type === "file" && Array.isArray(data?.[key]) ? data[key] : []
  ))];
}
export function historicalFileIds(item, schema) {
  return [...new Set([
    ...fileFieldIds(schema, item.workflowSnapshot?.roundData),
    ...(item.rounds || []).flatMap((round) => fileFieldIds(schema, round.data)),
  ])];
}
export function planFileLinks(item, schema, nextData) {
  const current = fileFieldIds(schema, item.data);
  const history = historicalFileIds(item, schema);
  const linked = (item.attachments || []).map((link) => link.fileId ?? link.file?.id);
  const knownFieldIds = new Set([...current, ...history]);
  const general = linked.filter((id) => !knownFieldIds.has(id));
  const next = fileFieldIds(schema, nextData);
  if (next.some((id) => general.includes(id))) throw new HttpError(400, "APPROVAL_FILE_CONFLICT", "A general attachment cannot also be a file field value");
  const nextSet = new Set([...next, ...history, ...general]);
  if (new Set([...next, ...general]).size > MAX_REQUEST_FILES) throw new HttpError(400, "APPROVAL_FILE_LIMIT", "Use at most 50 files per request");
  return { add: next.filter((id) => !linked.includes(id)), remove: linked.filter((id) => !nextSet.has(id)), next };
}
export async function validateLinkedFiles(prisma, actor, ids, linkedIds) {
  if (ids.some((id) => !linkedIds.includes(id))) throw new HttpError(400, "APPROVAL_FILE_UNLINKED", "Attach each file to the request before submitting");
  await requireOwnUploads({ prisma }, actor, ids);
}
export async function updateFileLinks(tx, actor, item, schema, nextData) {
  const plan = planFileLinks(item, schema, nextData);
  await requireOwnUploads({ prisma: tx }, actor, plan.next);
  if (plan.remove.length) await tx.approvalAttachment.deleteMany({
    where: { approvalRequestId: item.id, fileId: { in: plan.remove } },
  });
  if (plan.add.length) await tx.approvalAttachment.createMany({
    data: plan.add.map((fileId) => ({ approvalRequestId: item.id, fileId })),
  });
}

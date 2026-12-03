// Move the original field object, including its key and all conditional rules.
export function moveField(fields, editorId, targetIndex) {
  const from = fields.findIndex((field) => field.editorId === editorId);
  if (from < 0 || targetIndex < 0 || targetIndex >= fields.length || from === targetIndex) return fields;
  const next = [...fields];
  const [field] = next.splice(from, 1);
  next.splice(targetIndex, 0, field);
  return next;
}

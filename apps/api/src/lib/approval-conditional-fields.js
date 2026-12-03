// Shared behavior mirrored in API and web because each app builds independently.
// Rules use technical field keys, not display labels, and never depend on field order.
export function conditionalRuleError(schema, key) {
  const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
  const rule = field?.visibleWhen;
  if (!rule) return null;
  const source = Object.hasOwn(schema, rule.fieldKey) ? schema[rule.fieldKey] : undefined;
  if (!source || rule.fieldKey === key) return "Choose another existing trigger field.";
  if (!["select", "multi_select"].includes(source.type)) return "The trigger must be Select or Multi Select.";
  if (rule.operator !== (source.type === "select" ? "equals" : "contains")) return "Choose the correct operator for the trigger field.";
  if (typeof rule.value !== "string" || !rule.value || !source.options?.includes(rule.value)) return "Choose an existing option from the trigger field.";
  const seen = new Set([key]);
  let next = rule.fieldKey;
  while (next && Object.hasOwn(schema, next)) {
    if (seen.has(next)) return "Conditional fields cannot depend on each other in a cycle.";
    seen.add(next);
    next = schema[next]?.visibleWhen?.fieldKey;
  }
  return null;
}

export function visibleFieldEntries(schema, values = {}) {
  const fields = schema || {};
  const memo = new Map();
  const visiting = new Set();
  function visible(key) {
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(key) || !Object.hasOwn(fields, key)) return false;
    visiting.add(key);
    const rule = fields[key]?.visibleWhen;
    let result = true;
    if (rule) {
      result = false;
      if (!conditionalRuleError(fields, key) && visible(rule.fieldKey)) {
        const value = Object.hasOwn(values, rule.fieldKey) ? values[rule.fieldKey] : undefined;
        result = rule.operator === "equals" ? value === rule.value : Array.isArray(value) && value.includes(rule.value);
      }
    }
    visiting.delete(key);
    memo.set(key, result);
    return result;
  }
  return Object.entries(fields).filter(([key]) => visible(key));
}

export function stripHiddenFields(schema, values = {}) {
  if (!schema) return { ...values };
  const visible = new Set(visibleFieldEntries(schema, values).map(([key]) => key));
  // Preserve unknown keys so the API can still reject them.
  return Object.fromEntries(Object.entries(values).filter(([key]) => !Object.hasOwn(schema, key) || visible.has(key)));
}

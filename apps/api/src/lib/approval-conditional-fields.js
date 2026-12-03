// Shared behavior mirrored in API and web because each app builds independently.
// Rules use technical field keys, not display labels, and never depend on field order.
export function conditionalRuleError(schema, key) {
  const field = Object.hasOwn(schema, key) ? schema[key] : undefined;
  const rule = field?.visibleWhen;
  if (!rule) return null;
  const source = Object.hasOwn(schema, rule.fieldKey) ? schema[rule.fieldKey] : undefined;
  if (!source || rule.fieldKey === key) return "Choose another existing trigger field.";
  if (!["select", "multi_select", "checkbox"].includes(source.type)) return "The trigger must be Select, Multi Select or Checkbox.";
  if (rule.operator !== (source.type === "multi_select" ? "contains" : "equals")) return "Choose the correct operator for the trigger field.";
  if (source.type === "checkbox") {
    if (typeof rule.value !== "boolean") return "Choose Checked or Unchecked.";
  } else if (typeof rule.value !== "string" || !rule.value || !source.options?.includes(rule.value)) {
    return "Choose an existing option from the trigger field.";
  }
  const seen = new Set([key]);
  let next = rule.fieldKey;
  while (next && Object.hasOwn(schema, next)) {
    if (seen.has(next)) return "Conditional fields cannot depend on each other in a cycle.";
    seen.add(next);
    next = schema[next]?.visibleWhen?.fieldKey;
  }
  return null;
}

// JSONB does not preserve object insertion order. Legacy schemas have no positions.
// Retain their existing enumeration order until they are configured again.
export function orderedFieldEntries(schema) {
  return Object.entries(schema || {}).sort(([, a], [, b]) =>
    (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER)
  );
}

export function withFieldPositions(schema) {
  return Object.fromEntries(orderedFieldEntries(schema).map(([key, field], position) => [key, { ...field, position }]));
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
        const raw = Object.hasOwn(values, rule.fieldKey) ? values[rule.fieldKey] : undefined;
        // An untouched visible checkbox renders unchecked. Do not coerce strings or numbers.
        const value = fields[rule.fieldKey].type === "checkbox" ? raw ?? false : raw;
        result = rule.operator === "equals" ? value === rule.value : Array.isArray(value) && value.includes(rule.value);
      }
    }
    visiting.delete(key);
    memo.set(key, result);
    return result;
  }
  return orderedFieldEntries(fields).filter(([key]) => visible(key));
}

export function stripHiddenFields(schema, values = {}) {
  if (!schema) return { ...values };
  const visible = new Set(visibleFieldEntries(schema, values).map(([key]) => key));
  // Preserve unknown keys so the API can still reject them.
  return Object.fromEntries(Object.entries(values).filter(([key]) => !Object.hasOwn(schema, key) || visible.has(key)));
}

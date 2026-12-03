import test from "node:test";
import assert from "node:assert/strict";
import { formSchema, validateForm, validateAssignedPeople } from "../src/lib/approval-form.js";
import { visibleFieldEntries, stripHiddenFields, orderedFieldEntries, withFieldPositions } from "../src/lib/approval-conditional-fields.js";

const schema = formSchema.parse({
  category: { type: "select", label: "Category", options: ["IT", "Other"], required: true },
  equipment: { type: "multi_select", label: "Equipment", options: ["Laptop", "Monitor"], required: true, visibleWhen: { fieldKey: "category", operator: "equals", value: "IT" } },
  model: { type: "text", label: "Model", required: true, validationRegex: "^M[0-9]+$", visibleWhen: { fieldKey: "equipment", operator: "contains", value: "Laptop" } },
  person: { type: "assigned_persons", label: "Person", required: true, visibleWhen: { fieldKey: "equipment", operator: "contains", value: "Monitor" } },
  reason: { type: "text", label: "Reason", required: true, visibleWhen: { fieldKey: "category", operator: "equals", value: "Other" } },
});

test("conditional required fields and regex apply only when visible", () => {
  assert.doesNotThrow(() => validateForm(schema, { category: "Other", reason: "New request" }));
  assert.throws(() => validateForm(schema, { category: "Other" }), /Reason is required/);
  assert.throws(() => validateForm(schema, { category: "IT" }), /Equipment is required/);
  assert.throws(() => validateForm(schema, { category: "IT", equipment: ["Laptop"] }), /Model is required/);
  assert.throws(() => validateForm(schema, { category: "IT", equipment: ["Laptop"], model: "bad" }), /required format/);
  assert.doesNotThrow(() => validateForm(schema, { category: "IT", equipment: ["Laptop"], model: "M1" }));
  assert.throws(() => validateForm(schema, { category: "IT", equipment: ["Laptop", "Monitor"], model: "M1" }), /Person is required/);
});
test("drafts allow missing visible required fields but reject hidden values and unknown keys", () => {
  assert.doesNotThrow(() => validateForm(schema, { category: "IT" }, { draft: true }));
  assert.throws(() => validateForm(schema, { category: "Other", reason: "OK", model: "M1" }), /hidden/);
  assert.throws(() => validateForm(schema, { category: "Other", equipment: ["Laptop"], model: "M1" }, { draft: true }), /hidden/);
  assert.throws(() => validateForm(schema, { category: "Other", reason: "OK", unknown: true }), /Unknown field/);
});
test("chained conditions work independently of JSON key order and strip stale descendants", () => {
  const reversed = Object.fromEntries(Object.entries(schema).reverse());
  assert.deepEqual(visibleFieldEntries(reversed, { category: "IT", equipment: ["Laptop"] }).map(([key]) => key).sort(), ["category", "equipment", "model"]);
  assert.deepEqual(stripHiddenFields(schema, { category: "Other", equipment: ["Laptop"], model: "M1", reason: "OK" }), { category: "Other", reason: "OK" });
  assert.deepEqual(stripHiddenFields(schema, { category: "IT", equipment: ["Monitor"], model: "M1" }), { category: "IT", equipment: ["Monitor"] });
});
test("invalid sources, options, operators, self-references and dependency cycles are rejected", () => {
  for (const visibleWhen of [
    { fieldKey: "missing", operator: "equals", value: "IT" },
    { fieldKey: "category", operator: "contains", value: "IT" },
    { fieldKey: "category", operator: "equals", value: "Unknown" },
    { fieldKey: "model", operator: "equals", value: "M1" },
    { fieldKey: "reason", operator: "equals", value: "Other" },
  ]) assert.equal(formSchema.safeParse({ ...schema, model: { ...schema.model, visibleWhen } }).success, false);
  assert.equal(formSchema.safeParse({ ...schema, category: { ...schema.category, visibleWhen: { fieldKey: "equipment", operator: "contains", value: "Laptop" } } }).success, false);
});
test("hidden person fields do not trigger directory lookups", async () => {
  await validateAssignedPeople({ user: { findMany: async () => { throw Error("unexpected lookup"); } } }, schema, { category: "Other", person: "stale" });
});
test("old request schemas remain valid", () => {
  const legacy = formSchema.parse({ note: { type: "text", label: "Note", required: true } });
  assert.doesNotThrow(() => validateForm(legacy, { note: "Original" }));
});

const checkboxSchema = formSchema.parse({
  flag: { type: "checkbox", label: "Include evidence", required: true },
  evidence: { type: "file", label: "Evidence", required: true, visibleWhen: { fieldKey: "flag", operator: "equals", value: true } },
  reason: { type: "text", label: "Reason", required: true, visibleWhen: { fieldKey: "flag", operator: "equals", value: false } },
});
test("checkbox rules use boolean states, including untouched unchecked values", () => {
  assert.doesNotThrow(() => validateForm(checkboxSchema, { reason: "No evidence" }));
  assert.doesNotThrow(() => validateForm(checkboxSchema, { flag: false, reason: "No evidence" }));
  assert.throws(() => validateForm(checkboxSchema, {}), /Reason is required/);
  assert.throws(() => validateForm(checkboxSchema, { flag: true }), /Evidence is required/);
  assert.doesNotThrow(() => validateForm(checkboxSchema, { flag: true, evidence: ["11111111-1111-4111-8111-111111111111"] }));
  assert.throws(() => validateForm(checkboxSchema, { flag: "false", reason: "No evidence" }), /invalid value/);
  assert.throws(() => validateForm(checkboxSchema, { flag: false, reason: "No evidence", evidence: ["11111111-1111-4111-8111-111111111111"] }), /hidden/);
});
test("checkbox condition definitions reject strings, wrong operators and cycles", () => {
  for (const rule of [
    { fieldKey: "flag", operator: "equals", value: "true" },
    { fieldKey: "flag", operator: "contains", value: true },
  ]) assert.equal(formSchema.safeParse({ ...checkboxSchema, evidence: { ...checkboxSchema.evidence, visibleWhen: rule } }).success, false);
  assert.equal(formSchema.safeParse({
    ...checkboxSchema,
    a: { type: "checkbox", label: "A", visibleWhen: { fieldKey: "b", operator: "equals", value: false } },
    b: { type: "checkbox", label: "B", visibleWhen: { fieldKey: "a", operator: "equals", value: true } },
  }).success, false);
  assert.equal(formSchema.safeParse({ ...schema, model: { ...schema.model, visibleWhen: { fieldKey: "equipment", operator: "contains", value: true } } }).success, false);
});
test("hidden checkbox triggers cannot activate unchecked descendants", () => {
  const nested = { ...checkboxSchema, category: schema.category,
    flag: { ...checkboxSchema.flag, visibleWhen: { fieldKey: "category", operator: "equals", value: "IT" } } };
  assert.deepEqual(visibleFieldEntries(nested, { category: "Other" }).map(([key]) => key), ["category"]);
  assert.deepEqual(stripHiddenFields(nested, { category: "Other", flag: false, reason: "old" }), { category: "Other" });
});

test("explicit field positions survive unordered JSON and conditional visibility", () => {
  const input = { child: { type: "text", label: "Child", position: 1, visibleWhen: { fieldKey: "flag", operator: "equals", value: true } },
    flag: { type: "checkbox", label: "Flag", position: 0 },
    other: { type: "file", label: "Other", position: 2 } };
  const parsed = formSchema.parse(input);
  assert.deepEqual(orderedFieldEntries(parsed).map(([key]) => key), ["flag", "child", "other"]);
  assert.deepEqual(visibleFieldEntries(parsed, { flag: true }).map(([key]) => key), ["flag", "child", "other"]);
  assert.deepEqual(visibleFieldEntries(parsed, {}).map(([key]) => key), ["flag", "other"]);
  assert.deepEqual(withFieldPositions({ b: { type: "text" }, a: { type: "date" } }), { b: { type: "text", position: 0 }, a: { type: "date", position: 1 } });
  assert.equal(formSchema.safeParse({ ...input, other: { ...input.other, position: 1 } }).success, false);
  assert.equal(formSchema.safeParse({ ...input, other: { ...input.other, position: undefined } }).success, false);
});

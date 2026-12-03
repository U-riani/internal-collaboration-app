import { describe, expect, it } from "vitest";
import { visibleFieldEntries, stripHiddenFields, conditionalRuleError, orderedFieldEntries } from "../src/lib/approval-conditional-fields.js";

import { moveField } from "../src/lib/approval-field-order.js";

const schema = {
  category: { type: "select", options: ["IT", "Other"] },
  devices: { type: "multi_select", options: ["Laptop", "Monitor"], visibleWhen: { fieldKey: "category", operator: "equals", value: "IT" } },
  model: { type: "text", visibleWhen: { fieldKey: "devices", operator: "contains", value: "Laptop" } },
  size: { type: "number", visibleWhen: { fieldKey: "devices", operator: "contains", value: "Monitor" } },
  note: { type: "text", visibleWhen: { fieldKey: "category", operator: "equals", value: "Other" } },
};
const keys = (values) => visibleFieldEntries(schema, values).map(([key]) => key);
describe("conditional approval fields", () => {
  it("reveals all matching multi-select dependents", () => {
    expect(keys({})).toEqual(["category"]);
    expect(keys({ category: "IT", devices: ["Laptop", "Monitor"] })).toEqual(["category", "devices", "model", "size"]);
  });
  it("clears hidden values recursively when changing a selection", () => {
    expect(stripHiddenFields(schema, { category: "Other", devices: ["Laptop", "Monitor"], model: "M1", size: 24 })).toEqual({ category: "Other" });
    expect(stripHiddenFields(schema, { category: "IT", devices: ["Monitor"], model: "M1", size: 24 })).toEqual({ category: "IT", devices: ["Monitor"], size: 24 });
  });
  it("does not treat a stale hidden trigger as active", () => {
    expect(keys({ category: "Other", devices: ["Laptop"] })).toEqual(["category", "note"]);
  });
  it("reports rules referencing removed options and cycles", () => {
    expect(conditionalRuleError({ ...schema, devices: { ...schema.devices, options: ["Monitor"] } }, "model")).toMatch(/existing option/);
    expect(conditionalRuleError({ ...schema, category: { ...schema.category, visibleWhen: { fieldKey: "devices", operator: "contains", value: "Laptop" } } }, "category")).toMatch(/cycle/);
  });
  it("preserves old forms without conditions", () => {
    expect(stripHiddenFields({ note: { type: "text" } }, { note: "old" })).toEqual({ note: "old" });
  });
});

describe("checkbox conditional fields", () => {
  const rules = {
    flag: { type: "checkbox" },
    evidence: { type: "file", visibleWhen: { fieldKey: "flag", operator: "equals", value: true } },
    reason: { type: "text", visibleWhen: { fieldKey: "flag", operator: "equals", value: false } },
  };
  const shown = (data) => visibleFieldEntries(rules, data).map(([key]) => key);
  it("shows unchecked fields initially and toggles checked fields", () => {
    expect(shown({})).toEqual(["flag", "reason"]);
    expect(shown({flag: false})).toEqual(["flag", "reason"]);
    expect(shown({flag: true})).toEqual(["flag", "evidence"]);
    expect(shown({flag: "false"})).toEqual(["flag"]);
  });
  it("clears files and values when the checkbox changes", () => {
    expect(stripHiddenFields(rules, {flag: false, evidence: ["file-id"], reason: "ok"})).toEqual({flag: false, reason: "ok"});
    expect(stripHiddenFields(rules, {flag: true, reason: "old"})).toEqual({flag: true});
  });
  it("does not activate unchecked conditions on a hidden trigger", () => {
    const nested = { ...rules, category: schema.category,
      flag: { ...rules.flag, visibleWhen: {fieldKey:"category",operator:"equals",value:"IT"} } };
    expect(visibleFieldEntries(nested, {category:"Other"}).map(([key]) => key)).toEqual(["category"]);
  });
  it("rejects string checkbox rules and boolean select rules", () => {
    expect(conditionalRuleError({...rules, evidence:{...rules.evidence,visibleWhen:{fieldKey:"flag",operator:"equals",value:"true"}}}, "evidence")).toMatch(/Checked or Unchecked/);
    expect(conditionalRuleError({...schema, note:{...schema.note,visibleWhen:{fieldKey:"category",operator:"equals",value:false}}}, "note")).toMatch(/existing option/);
  });
});

describe("request field ordering", () => {
  it("moves intact field objects without modifying keys, conditions or options", () => {
    const first = { editorId: "1", key: "category", options: ["IT", "Other"] };
    const second = { editorId: "2", key: "note", visibleWhen: { fieldKey: "category", operator: "equals", value: "Other" } };
    const added = { editorId: "3", key: "evidence", type: "file" };
    const original = [first, second, added];
    const moved = moveField(original, "3", 1);
    expect(moved).toEqual([first, added, second]);
    expect(moved[2]).toBe(second);
    expect(original).toEqual([first, second, added]);
    expect(moveField(moved, "1", -1)).toBe(moved);
    expect(moveField(moved, "missing", 0)).toBe(moved);
  });
  it("renders sorted JSON fields and filters them without changing order", () => {
    const positioned = { note: { ...schema.note, position: 2 }, devices: { ...schema.devices, position: 1 }, category: { ...schema.category, position: 0 } };
    expect(orderedFieldEntries(positioned).map(([key]) => key)).toEqual(["category", "devices", "note"]);
    expect(visibleFieldEntries(positioned, { category: "Other" }).map(([key]) => key)).toEqual(["category", "note"]);
    expect(orderedFieldEntries({ z: { type: "text" }, a: { type: "text" } }).map(([key]) => key)).toEqual(["z","a"]);
  });
});

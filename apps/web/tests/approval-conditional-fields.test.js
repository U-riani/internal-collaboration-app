import { describe, expect, it } from "vitest";
import { visibleFieldEntries, stripHiddenFields, conditionalRuleError } from "../src/lib/approval-conditional-fields.js";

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

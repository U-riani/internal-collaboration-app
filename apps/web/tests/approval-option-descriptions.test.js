import { describe, expect, it } from "vitest";
import { alignedOptionDescriptions, optionDescriptionMap, hasOptionDescriptions, matchesOptionSearch } from "../src/lib/approval-option-descriptions.js";
describe("approval option description helpers", () => {
  it("preserves empty descriptions and aligns with names", () => {
    expect(alignedOptionDescriptions(["A","B"],["first"])).toEqual(["first",""]);
    expect(optionDescriptionMap(["__proto__","B"],["safe","second"]).get("__proto__")).toBe("safe");
    expect(hasOptionDescriptions({optionDescriptions:[""," "]})).toBe(false);
    expect(hasOptionDescriptions({optionDescriptions:["","info"]})).toBe(true);
  });
  it("matches both option names and descriptions without altering values", () => {
    expect(matchesOptionSearch("A","Portable computer"," COMPUTER ")).toBe(true);
    expect(matchesOptionSearch("Laptop","","lap")).toBe(true);
    expect(matchesOptionSearch("A","B","unknown")).toBe(false);
  });
});

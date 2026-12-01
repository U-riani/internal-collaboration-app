import { describe, expect, it } from "vitest";
import { applyNotificationTabBadge, notificationTabLabel } from "../src/lib/notificationTabBadge.js";

describe("unread notification browser tab title", () => {
  it("formats the count and caps the visible label at 99+", () => {
    for (const count of [0, -1, NaN, undefined, 1.5, "3"])
      expect(notificationTabLabel(count)).toBe("");
    expect(notificationTabLabel(1)).toBe("1");
    expect(notificationTabLabel(99)).toBe("99");
    expect(notificationTabLabel(100)).toBe("99+");
  });

  it("keeps the original title when there are no unread notifications", () => {
    const doc = { title: "GTEX Collab" };
    expect(applyNotificationTabBadge(0, doc)).toBeUndefined();
    expect(doc.title).toBe("GTEX Collab");
  });

  it("adds the count to the title and restores it on cleanup", () => {
    const doc = { title: "GTEX Collab" };
    const cleanup = applyNotificationTabBadge(5, doc);
    expect(doc.title).toBe("(5) GTEX Collab");
    cleanup();
    expect(doc.title).toBe("GTEX Collab");
  });

  it("updates the count without stacking prefixes and clears at zero", () => {
    const doc = { title: "GTEX Collab" };
    const first = applyNotificationTabBadge(5, doc);
    first();
    const next = applyNotificationTabBadge(4, doc);
    expect(doc.title).toBe("(4) GTEX Collab");
    next();
    const capped = applyNotificationTabBadge(100, doc);
    expect(doc.title).toBe("(99+) GTEX Collab");
    capped();
    applyNotificationTabBadge(0, doc);
    expect(doc.title).toBe("GTEX Collab");
  });

  it("never accesses or changes the favicon while updating the title", () => {
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.setAttribute("href", "/favicon.png");
    const doc = {
      title: "GTEX Collab",
      querySelector() { throw new Error("Favicon must not be accessed"); },
      createElement() { throw new Error("No dynamic favicon elements"); },
    };
    const cleanup = applyNotificationTabBadge(3, doc);
    expect(doc.title).toBe("(3) GTEX Collab");
    expect(icon.getAttribute("href")).toBe("/favicon.png");
    cleanup();
    expect(icon.getAttribute("href")).toBe("/favicon.png");
  });
});

import { describe, expect, it, vi } from "vitest";
import { applyNotificationTabBadge, notificationTabLabel } from "../src/lib/notificationTabBadge.js";

function fixture({ hasIcon = true, hasCanvas = true } = {}) {
  let href = "/favicon.png";
  const icon = {
    getAttribute: () => href,
    setAttribute: (_name, value) => { href = value; },
  };
  const image = {};
  const ctx = {
    drawImage: vi.fn(), beginPath: vi.fn(), arc: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn(),
  };
  const canvas = {
    getContext: () => hasCanvas ? ctx : null,
    toDataURL: () => "data:image/png;base64,badge",
  };
  const doc = {
    title: "GTEX Collab",
    querySelector: () => hasIcon ? icon : null,
    createElement: (tag) => tag === "img" ? image : canvas,
  };
  return { doc, icon, image, ctx };
}

describe("unread notification browser tab", () => {
  it("formats the count and caps the visible label at 99+", () => {
    for (const count of [0, -1, NaN, undefined, 1.5, "3"])
      expect(notificationTabLabel(count)).toBe("");
    expect(notificationTabLabel(1)).toBe("1");
    expect(notificationTabLabel(99)).toBe("99");
    expect(notificationTabLabel(100)).toBe("99+");
  });

  it("keeps the original title and favicon when there are no unread notifications", () => {
    const { doc, icon } = fixture();
    expect(applyNotificationTabBadge(0, doc)).toBeUndefined();
    expect(doc.title).toBe("GTEX Collab");
    expect(icon.getAttribute("href")).toBe("/favicon.png");
  });

  it("draws the original icon plus the count and restores both on cleanup", () => {
    const { doc, image, icon, ctx } = fixture();
    const cleanup = applyNotificationTabBadge(5, doc);
    expect(doc.title).toBe("(5) GTEX Collab");
    expect(image.src).toBe("/favicon.png");
    image.onload();
    expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 64, 64);
    expect(ctx.fillText).toHaveBeenCalledWith("5", 40, 25, 39);
    expect(icon.getAttribute("href")).toBe("data:image/png;base64,badge");
    cleanup();
    expect(doc.title).toBe("GTEX Collab");
    expect(icon.getAttribute("href")).toBe("/favicon.png");
  });

  it("ignores late image callbacks and updates the count without stacking titles", () => {
    const { doc, image, icon, ctx } = fixture();
    const first = applyNotificationTabBadge(1, doc);
    const staleLoad = image.onload;
    first();
    const next = applyNotificationTabBadge(101, doc);
    staleLoad();
    expect(ctx.fillText).not.toHaveBeenCalled();
    expect(icon.getAttribute("href")).toBe("/favicon.png");
    image.onload();
    expect(doc.title).toBe("(99+) GTEX Collab");
    expect(ctx.fillText).toHaveBeenCalledWith("99+", 40, 25, 39);
    next();
    expect(doc.title).toBe("GTEX Collab");
  });

  it("keeps the title working when the favicon or canvas is unavailable", () => {
    const missing = fixture({ hasIcon: false });
    const cleanupMissing = applyNotificationTabBadge(2, missing.doc);
    expect(missing.doc.title).toBe("(2) GTEX Collab");
    cleanupMissing();
    const blocked = fixture({ hasCanvas: false });
    const cleanupBlocked = applyNotificationTabBadge(3, blocked.doc);
    blocked.image.onload();
    expect(blocked.doc.title).toBe("(3) GTEX Collab");
    expect(blocked.icon.getAttribute("href")).toBe("/favicon.png");
    cleanupBlocked();
  });
});

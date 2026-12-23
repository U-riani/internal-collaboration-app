// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const { getImage, download, archive } = vi.hoisted(() => ({
  getImage: vi.fn(), download: vi.fn(), archive: vi.fn(),
}));
vi.mock("../src/lib/api.js", () => ({
  fetchImagePreview: getImage, downloadFile: download, downloadMessageImages: archive,
  api: vi.fn(), fetchAvatarImage: vi.fn(),
}));
import MessageAttachments from "../src/components/MessageAttachments.jsx";

const items = ["first", "second"].map((id) => ({
  file: { id, originalName: id + ".png", mimeType: "image/png" },
}));

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal("URL", class extends URL {});
  let index = 0;
  URL.createObjectURL = vi.fn(() => "blob:message-" + ++index);
  URL.revokeObjectURL = vi.fn();
  getImage.mockResolvedValue(new Blob(["image"], { type: "image/png" }));
  download.mockResolvedValue(undefined);
  archive.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function openGallery(attachments = items) {
  render(<MessageAttachments items={attachments} conversationId="chat-1" messageId="message-1" />);
  await waitFor(() => expect(screen.getByRole("button", { name: /Open image/ }).disabled).toBe(false));
  await waitFor(() => expect(screen.getByRole("img", { name: "first.png" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: /Open image/ }));
  const dialog = screen.getByRole("dialog");
  const image = within(dialog).getByRole("img", { name: "first.png" });
  const viewport = dialog.querySelector(".drive-gallery-viewport");
  viewport.getBoundingClientRect = () => ({ left: 0, top: 0, width: 600, height: 400 });
  Object.defineProperty(image, "clientWidth", { configurable: true, value: 600 });
  Object.defineProperty(image, "clientHeight", { configurable: true, value: 300 });
  fireEvent.load(image);
  return { dialog, image, viewport, controls: within(dialog) };
}

describe("Messages image preview zoom", () => {
  it("reuses the first image, supports zoom buttons, wheel and double-click, and resets", async () => {
    const { controls, viewport } = await openGallery([items[0]]);
    expect(getImage).toHaveBeenCalledTimes(1);
    expect(controls.getByText("100%")).toBeTruthy();
    expect(controls.getByRole("button", { name: "Zoom out" }).disabled).toBe(true);
    for (let i = 0; i < 12; i++) fireEvent.click(controls.getByRole("button", { name: "Zoom in" }));
    expect(controls.getByText("400%")).toBeTruthy();
    expect(controls.getByRole("button", { name: "Zoom in" }).disabled).toBe(true);
    fireEvent.click(controls.getByRole("button", { name: "Zoom out" }));
    expect(controls.getByText("375%")).toBeTruthy();
    fireEvent.click(controls.getByRole("button", { name: "Reset zoom" }));
    expect(controls.getByText("100%")).toBeTruthy();
    fireEvent.wheel(viewport, { deltaY: -100, clientX: 300, clientY: 200 });
    expect(controls.queryByText("100%")).toBeNull();
    fireEvent.doubleClick(viewport);
    expect(controls.getByText("100%")).toBeTruthy();
    fireEvent.doubleClick(viewport, { clientX: 300, clientY: 200 });
    expect(controls.getByText("200%")).toBeTruthy();
  });

  it("pans repeatedly without native image dragging and recovers after lost pointer capture", async () => {
    const { controls, viewport, image } = await openGallery();
    fireEvent.doubleClick(viewport, { clientX: 300, clientY: 200 });
    const down = (x) => fireEvent.pointerDown(viewport, { pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, clientX: x, clientY: 200 });
    const move = (x) => fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: "mouse", buttons: 1, clientX: x, clientY: 200 });
    const up = (x) => fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: "mouse", buttons: 0, clientX: x, clientY: 200 });
    down(300); move(330); up(330);
    expect(image.style.transform).toContain("translate3d(30px, 0px, 0)");
    down(330); move(360); up(360);
    expect(image.style.transform).toContain("translate3d(60px, 0px, 0)");
    down(360);
    fireEvent.lostPointerCapture(viewport, { pointerId: 1, pointerType: "mouse" });
    down(360); move(390); up(390);
    expect(image.style.transform).toContain("translate3d(90px, 0px, 0)");
    expect(image.draggable).toBe(false);
    const drag = new Event("dragstart", { bubbles: true, cancelable: true });
    image.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    fireEvent.click(controls.getByRole("button", { name: "Reset zoom" }));
    expect(image.style.transform).toBe("translate3d(0px, 0px, 0) scale(1)");
  });

  it("resets when navigating and preserves single-image and ZIP downloads", async () => {
    const { controls } = await openGallery();
    fireEvent.click(controls.getByRole("button", { name: "Zoom in" }));
    expect(controls.getByText("125%")).toBeTruthy();
    fireEvent.keyDown(document, { key: "ArrowRight" });
    const next = await controls.findByRole("img", { name: "second.png" });
    fireEvent.load(next);
    expect(controls.getByText("100%")).toBeTruthy();
    expect(getImage.mock.calls.map(([id]) => id)).toEqual(["first", "second"]);
    fireEvent.click(controls.getByRole("button", { name: "Download image" }));
    await waitFor(() => expect(download).toHaveBeenCalledWith("second", "second.png"));
    await waitFor(() => expect(controls.getByRole("button", { name: "Download All" }).disabled).toBe(false));
    fireEvent.click(controls.getByRole("button", { name: "Download All" }));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("chat-1", "message-1"));
    fireEvent.click(controls.getByRole("button", { name: "Close dialog" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:message-2");
  });
});

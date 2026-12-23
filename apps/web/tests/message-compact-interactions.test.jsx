// @vitest-environment jsdom
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import { readFileSync } from "node:fs";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ChatPage from "../src/pages/ChatPage.jsx";
import { api, fetchAvatarImage, fetchImagePreview, downloadFile } from "../src/lib/api.js";

vi.mock("../src/lib/api.js", () => ({
  api: vi.fn(),
  uploadFiles: vi.fn(),
  downloadFile: vi.fn(),
  fetchAvatarImage: vi.fn(),
  fetchImagePreview: vi.fn(async () => { throw new Error("Preview fixture"); }),
  downloadMessageImages: vi.fn(),
}));
vi.mock("../src/hooks/useSocket.js", () => ({ useSocket: () => ({ current: null }) }));
vi.mock("../src/context/AuthContext.jsx", () => ({
  useAuth: () => ({ user: { id: "me", displayName: "Me" }, hasPermission: (permission) => permission === "messages.send" }),
}));

const sender = { id: "me", displayName: "Me" };
const colleague = { id: "other", displayName: "Colleague" };
const makeMessage = (id, owner, minute) => ({
  id,
  senderId: owner.id,
  sender: owner,
  content: `Message ${id}`,
  attachments: [],
  reactions: [],
  receipts: [],
  createdAt: `2026-11-06T10:${String(minute).padStart(2, "0")}:00Z`,
});

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  fetchAvatarImage.mockRejectedValue(new Error("No avatar"));
  fetchImagePreview.mockRejectedValue(new Error("Preview fixture"));
  api.mockImplementation(async (path) => {
    if (path === "/conversations") return { data: [{
      id: "team", type: "GROUP", name: "Project team", ownerId: "me",
      members: [{ userId: "me", user: sender }, { userId: "other", user: colleague }],
      messages: [], updatedAt: "2026-11-06T10:03:00Z",
      unreadCount: 0, unreadMessageCount: 0, unreadReactionCount: 0,
    }] };
    if (path === "/conversations/team/messages") return {
      data: [
        makeMessage("1", sender, 0),
        makeMessage("2", sender, 1),
        makeMessage("3", sender, 2),
        makeMessage("4", colleague, 3),
      ],
      meta: { nextCursor: null },
    };
    return { data: [] };
  });
});

describe("compact chat UI", () => {
  it("shows grouped bubbles and opens only the clicked message toolbar", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter><ChatPage /></MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Project team/ }));
    const first = await screen.findByRole("button", { name: /Message 1\. Press Enter/ });
    const second = screen.getByRole("button", { name: /Message 2\. Press Enter/ });
    expect(container.querySelectorAll(".chat-message-group-continuation")).toHaveLength(2);
    expect(container.querySelectorAll(".chat-message-meta")).toHaveLength(2);
    expect(container.querySelectorAll(".chat-message-actions")).toHaveLength(0);
    expect(container.querySelectorAll(".chat-message-avatar-slot .avatar")).toHaveLength(1);

    await user.click(first);
    expect(within(screen.getByRole("toolbar", { name: "Message actions" })).getByRole("button", { name: "Reply to message" })).toBeTruthy();
    expect(first.getAttribute("aria-expanded")).toBe("true");

    await user.click(second);
    expect(screen.getAllByRole("toolbar", { name: "Message actions" })).toHaveLength(1);
    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");

    await user.click(second);
    expect(screen.queryByRole("toolbar", { name: "Message actions" })).toBeNull();
    await user.click(first);
    await user.click(container.querySelector(".chat-messages-scroll"));
    expect(screen.queryByRole("toolbar", { name: "Message actions" })).toBeNull();
  });

  it("combines attachments and bottom captions in one bubble, and leaves ordinary text bubbles intact", async () => {
    const existingApi = api.getMockImplementation();
    const file = { file: { id: "doc", originalName: "report.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", sizeBytes: 100 } };
    const image = { file: { id: "photo", originalName: "photo.png", mimeType: "image/png", sizeBytes: 100 } };
    const secondFile = { file: { id: "pdf", originalName: "second.pdf", mimeType: "application/pdf", sizeBytes: 200 } };
    api.mockImplementation((path, ...args) => path === "/conversations/team/messages" ? Promise.resolve({
      data: [
        { ...makeMessage("text", sender, 0), content: "A long outgoing message" },
        { ...makeMessage("file", sender, 1), content: "", attachments: [file] },
        { ...makeMessage("mixed", sender, 2), content: "Report caption", attachments: [file, image] },
        { ...makeMessage("photo", colleague, 3), content: "", attachments: [image] },
        { ...makeMessage("reply", colleague, 4), content: "", attachments: [file], replyToMessage: { sender, content: "Quoted text" } },
        { ...makeMessage("deleted", sender, 5), content: "", attachments: [file], deletedAt: "2026-11-06T10:05:01Z" },
        { ...makeMessage("file-caption", sender, 6), content: "Two files", attachments: [file, secondFile] },
        { ...makeMessage("image-caption", colleague, 7), content: "Photo caption", attachments: [image] },
      ],
      meta: { nextCursor: null },
    }) : existingApi(path, ...args));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}><MemoryRouter><ChatPage /></MemoryRouter></QueryClientProvider>,
    );
    await userEvent.setup().click(await screen.findByRole("button", { name: /Project team/ }));
    const shell = (id) => container.querySelector('[data-chat-message-id="' + id + '"]');
    await waitFor(() => expect(shell("image-caption")).toBeTruthy());
    const bubble = (id) => shell(id).querySelector(".chat-message-bubble");
    expect(bubble("text").classList.contains("chat-attachment-message")).toBe(false);
    expect(bubble("text").querySelector("p").textContent).toBe("A long outgoing message");
    for (const id of ["file", "photo"]) {
      expect(bubble(id).classList.contains("chat-attachment-message")).toBe(true);
      expect(bubble(id).classList.contains("chat-attachment-with-body")).toBe(false);
      expect(bubble(id).querySelector("p")).toBeNull();
      expect(bubble(id).querySelector(".chat-message-caption")).toBeNull();
    }
    const mixed = bubble("mixed");
    expect(mixed.classList.contains("chat-attachment-message")).toBe(true);
    expect(mixed.querySelector(".chat-message-caption p").textContent).toBe("Report caption");
    expect(mixed.querySelector(".chat-message-caption .message-attachments")).toBeNull();
    expect(mixed.querySelector(":scope > .message-attachments .attachment")).toBeTruthy();
    expect(mixed.querySelector(":scope > .message-attachments .message-image-attachment")).toBeTruthy();
    for (const id of ["mixed", "file-caption", "image-caption"]) {
      const card = bubble(id);
      expect(card.classList.contains("chat-attachment-with-body")).toBe(true);
      expect(card.firstElementChild.classList.contains("message-attachments")).toBe(true);
      expect(card.lastElementChild.className).toBe("chat-message-caption");
      expect(card.querySelectorAll(".chat-message-bubble")).toHaveLength(0);
    }
    expect(bubble("file-caption").querySelectorAll(".attachments > .attachment")).toHaveLength(2);
    expect(bubble("image-caption").querySelector(".message-image-attachment")).toBeTruthy();
    expect(bubble("reply").firstElementChild.classList.contains("chat-message-reply")).toBe(true);
    expect(bubble("reply").querySelector(".chat-message-reply").textContent).toContain("Quoted text");
    expect(bubble("reply").querySelector(".chat-message-caption")).toBeNull();
    expect(bubble("deleted").textContent).toContain("Message deleted");
    expect(bubble("deleted").querySelector(".message-attachments")).toBeNull();
  });

  it("keeps outgoing bubble positioning but aligns text left and uses compact theme-aware outlines", () => {
    const messages = readFileSync(new URL("../src/pages/messages-theme.css", import.meta.url), "utf8");
    const media = readFileSync(new URL("../src/components/message-image-preview.css", import.meta.url), "utf8");
    expect(messages).toContain(".messages-page .chat-message-own .chat-message-content { text-align: right; }");
    expect(messages).toMatch(/\.messages-page \.chat-message-bubble\s*\{[^}]*border-radius: 7px;[^}]*text-align: left;/);
    expect(media).toMatch(/\.chat-message-bubble\.chat-attachment-message\s*\{[^}]*padding: 0;[^}]*background: transparent;/);
    expect(media).toContain("--chat-attachment-outline: var(--app-ui-accent-outline, var(--app-border-strong));");
    expect(media).toMatch(/\.chat-attachment-message\.chat-attachment-with-body\s*\{[^}]*align-items: stretch;[^}]*border: 1px solid var\(--chat-attachment-outline\);/);
    expect(media).toMatch(/\.message-attachments > \.attachments\s*\{[^}]*flex-direction: column;[^}]*flex-wrap: nowrap;/);
    expect(media).toMatch(/\.message-attachments \.attachment\s*\{[^}]*border: 1px solid var\(--chat-attachment-outline\);[^}]*border-radius: 7px;/);
    expect(media).toMatch(/\.message-image-attachment\s*\{[^}]*border: 1px solid var\(--chat-attachment-outline\);[^}]*border-radius: 7px;/);
  });

  it("opens Forward from a received message and displays the Forwarded label", async () => {
    const original = api.getMockImplementation();
    api.mockImplementation(async (path, ...args) => {
      if (path === "/conversations/team/messages") return {
        data: [{ ...makeMessage("forwarded", colleague, 0), isForwarded: true }],
        meta: { nextCursor: null },
      };
      if (path === "/conversations/team/messages/forwarded/forward")
        return { data: [{ id: "new", conversationId: "team" }] };
      return original(path, ...args);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter><ChatPage /></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Project team/ }));
    expect(await screen.findByText("Forwarded")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Message forwarded\. Press Enter/ }));
    await user.click(within(screen.getByRole("toolbar", { name: "Message actions" })).getByRole("button", { name: "Forward message" }));
    const dialog = screen.getByRole("dialog", { name: "Forward message" });
    await user.click(within(dialog).getByRole("checkbox", { name: "Recipients: Project team" }));
    await user.click(within(dialog).getByRole("button", { name: "Forward" }));
    expect(await screen.findByText("Message forwarded")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Forward message" })).toBeNull();
  });

  describe("shared new conversation recipient picker", () => {
    const alice = { id: "alice", displayName: "Alice", status: "ACTIVE", jobTitle: "Accountant", department: { name: "Finance" }, email: "alice@example.test" };
    const bob = { id: "bob", displayName: "Bob", status: "ACTIVE", jobTitle: "Developer", department: { name: "Technology" }, email: "bob@example.test" };

    async function openNewChat() {
      const original = api.getMockImplementation();
      api.mockImplementation(async (path, ...args) => {
        if (path === "/users") return { data: [alice, bob,
          { ...sender, status: "ACTIVE" }, { id: "inactive", displayName: "Inactive", status: "DISABLED" }] };
        if (path === "/conversations" && args[0]?.method === "POST") {
          const input = JSON.parse(args[0].body);
          return { data: { id: "created", type: input.type, name: input.name,
            members: [{ userId: sender.id, user: sender }, ...input.memberIds.map((id) => ({
              userId: id, user: [alice, bob].find((person) => person.id === id),
            }))], messages: [], updatedAt: "2026-11-06T10:03:00Z" } };
        }
        return original(path, ...args);
      });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(<QueryClientProvider client={client}><MemoryRouter><ChatPage /></MemoryRouter></QueryClientProvider>);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "New conversation" }));
      const dialog = screen.getByRole("dialog", { name: "New conversation" });
      await within(dialog).findByRole("radio", { name: "Person / Colleague: Alice" });
      return { user, dialog, controls: within(dialog) };
    }

    it("keeps Direct single-select semantics, shared styling and the original POST payload", async () => {
      const { user, dialog, controls } = await openNewChat();
      const first = controls.getByRole("radio", { name: "Person / Colleague: Alice" });
      const second = controls.getByRole("radio", { name: "Person / Colleague: Bob" });
      expect(dialog.querySelector(".filter-multiselect-panel")).toBeTruthy();
      expect(controls.getAllByRole("radio")).toHaveLength(2);
      expect(controls.getByRole("button", { name: "Start conversation" }).disabled).toBe(true);
      await user.click(first);
      await user.click(second);
      expect(first.checked).toBe(false);
      expect(second.checked).toBe(true);
      await user.click(second);
      expect(second.checked).toBe(true);
      expect(controls.getByText("1 member selected")).toBeTruthy();
      await user.click(controls.getByRole("button", { name: "Start conversation" }));
      await waitFor(() => {
        const request = api.mock.calls.find(([path, init]) => path === "/conversations" && init?.method === "POST");
        expect(JSON.parse(request[1].body)).toEqual({ type: "DIRECT", memberIds: ["bob"] });
      });
    });

    it("keeps Group multi-select, search fields, selection reset and the original POST payload", async () => {
      const { user, controls } = await openNewChat();
      await user.click(controls.getByRole("radio", { name: "Person / Colleague: Alice" }));
      const search = controls.getByRole("searchbox", { name: "Search colleagues" });
      await user.type(search, "Technology");
      expect(controls.getAllByRole("radio")).toHaveLength(1);
      expect(controls.getByRole("radio", { name: "Person / Colleague: Bob" })).toBeTruthy();
      await user.click(controls.getByRole("button", { name: "Group" }));
      expect(search.value).toBe("Technology");
      expect(controls.getByText("0 members selected")).toBeTruthy();
      await user.click(controls.getByRole("checkbox", { name: "Members: Bob" }));
      await user.clear(search);
      await user.type(search, "Accountant");
      expect(controls.getAllByRole("checkbox")).toHaveLength(1);
      await user.click(controls.getByRole("checkbox", { name: "Members: Alice" }));
      await user.clear(search);
      await user.type(search, "alice@example.test");
      expect(controls.getAllByRole("checkbox")).toHaveLength(1);
      expect(controls.getByRole("checkbox", { name: "Members: Alice" }).checked).toBe(true);
      await user.clear(search);
      expect(controls.getByRole("checkbox", { name: "Members: Bob" }).checked).toBe(true);
      expect(controls.getByText("2 members selected")).toBeTruthy();
      expect(controls.getByRole("button", { name: "Start conversation" }).disabled).toBe(true);
      await user.type(controls.getByPlaceholderText("Enter a group name"), "New team");
      await user.click(controls.getByRole("button", { name: "Start conversation" }));
      await waitFor(() => {
        const request = api.mock.calls.find(([path, init]) => path === "/conversations" && init?.method === "POST");
        expect(JSON.parse(request[1].body)).toEqual({ type: "GROUP", name: "New team", memberIds: ["bob", "alice"] });
      });
    });
  });

  it("opens safe message links in a new tab without opening the message toolbar, while downloads still work", async () => {
    const original = api.getMockImplementation();
    const content = "See https://example.com/report and www.gtex.ge.";
    api.mockImplementation(async (path, ...args) => {
      if (path === "/conversations/team/messages") return {
        data: [
          { ...makeMessage("links", colleague, 0), content, isForwarded: true },
          { ...makeMessage("caption", sender, 1), content: "https://example.com/file",
            attachments: [{ file: { id: "doc", originalName: "report.pdf", mimeType: "application/pdf", sizeBytes: 100 } }] },
          { ...makeMessage("deleted-link", colleague, 2), content: "https://hidden.test", deletedAt: "2026-11-06T10:05:00Z" },
        ], meta: { nextCursor: null },
      };
      return original(path, ...args);
    });
    downloadFile.mockResolvedValue(undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={client}><MemoryRouter><ChatPage /></MemoryRouter></QueryClientProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Project team/ }));
    const shell = (id) => container.querySelector('[data-chat-message-id="' + id + '"]');
    await waitFor(() => expect(shell("links")).toBeTruthy());
    const link = shell("links").querySelector("a.chat-message-link");
    expect(link.getAttribute("href")).toBe("https://example.com/report");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(shell("links").querySelector("p").textContent).toBe(content);
    // Prevent jsdom navigation without changing the component's click propagation.
    link.addEventListener("click", (event) => event.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(screen.queryByRole("toolbar", { name: "Message actions" })).toBeNull();
    fireEvent.keyDown(link, { key: "Enter" });
    expect(screen.queryByRole("toolbar", { name: "Message actions" })).toBeNull();
    expect(shell("caption").querySelector(".chat-message-caption a").getAttribute("href")).toBe("https://example.com/file");
    expect(shell("deleted-link").querySelector("a")).toBeNull();
    await user.click(shell("caption").querySelector(".attachment"));
    await waitFor(() => expect(downloadFile).toHaveBeenCalledWith("doc", "report.pdf"));
    expect(screen.queryByRole("toolbar", { name: "Message actions" })).toBeNull();
    await user.click(shell("links").querySelector("p"));
    expect(screen.getByRole("toolbar", { name: "Message actions" })).toBeTruthy();
  });
});

// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ForwardMessageModal, { forwardRecipientOptions } from "../src/components/ForwardMessageModal.jsx";
import { api } from "../src/lib/api.js";

vi.mock("../src/lib/api.js", () => ({
  api: vi.fn(), downloadFile: vi.fn(), fetchAvatarImage: vi.fn(),
}));
const me = { id: "me", displayName: "Me", status: "ACTIVE" };
const alice = { id: "alice", displayName: "Alice", status: "ACTIVE", avatarUrl: null };
const bob = { id: "bob", displayName: "ბობი", status: "ACTIVE", avatarUrl: null };
const member = (user, role = "MEMBER") => ({ userId: user.id, user, role });
const conversations = [
  { id: "direct", type: "DIRECT", members: [member(me), member(alice)] },
  { id: "group", type: "GROUP", name: "IT Team", members: [member(me), member(alice)] },
  { id: "archive", type: "GROUP", name: "Archived", isArchived: true, members: [member(me)] },
  { id: "announcement", type: "ANNOUNCEMENT", name: "Read only", members: [member(me)] },
  { id: "foreign", type: "GROUP", name: "Foreign", members: [member(alice)] },
];
const people = [me, alice, bob, { id: "inactive", displayName: "Inactive", status: "DISABLED" }];
const source = { id: "original", conversationId: "source", content: "See this report",
  attachments: [{ file: { originalName: "report.pdf" } }] };
beforeEach(() => {
  vi.resetAllMocks();
  api.mockImplementation(async (path) => path === "/users" ? { data: people }
    : path === "/users/avatars" ? { data: {} } : { data: [{ id: "copy", conversationId: "group" }] });
});
function show(props = {}) {
  const onClose = vi.fn(), onForwarded = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ForwardMessageModal message={source}
    conversations={conversations} userId="me" canFindPeople onClose={onClose}
    onForwarded={onForwarded} {...props} /></QueryClientProvider>);
  return { onClose, onForwarded };
}
describe("message forwarding picker", () => {
  it("filters unusable conversations and deduplicates people with existing DMs", () => {
    const result = forwardRecipientOptions(conversations, people, "me");
    expect(result.map((item) => item.value).sort()).toEqual(["conversation:direct", "conversation:group", "user:bob"]);
  });
  it("reuses searchable checkboxes, keeps selections across search and sends IDs only", async () => {
    const { onForwarded } = show();
    const user = userEvent.setup();
    expect(screen.getByText("report.pdf")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Forward" }).disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Recipients: IT Team" }));
    const search = screen.getByRole("searchbox", { name: "Search recipients" });
    await screen.findByRole("checkbox", { name: "Recipients: ბობი" });
    await user.type(search, "ბობ");
    await user.click(screen.getByRole("checkbox", { name: "Recipients: ბობი" }));
    expect(screen.getByText("2 selected · max 20")).toBeTruthy();
    await user.clear(search);
    expect(screen.getByRole("checkbox", { name: "Recipients: IT Team" }).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Forward" }));
    await waitFor(() => expect(onForwarded).toHaveBeenCalledWith([{ id: "copy", conversationId: "group" }]));
    const call = api.mock.calls.find(([path]) => path.endsWith("/forward"));
    expect(call[0]).toBe("/conversations/source/messages/original/forward");
    expect(JSON.parse(call[1].body)).toEqual({ conversationIds: ["group"], userIds: ["bob"] });
  });
  it("shows a failure and preserves selections so the user can retry", async () => {
    const { onForwarded } = show({ canFindPeople: false });
    const original = api.getMockImplementation();
    api.mockImplementation((path, ...args) => path.endsWith("/forward")
      ? Promise.reject(new Error("You cannot post to this conversation")) : original(path, ...args));
    const user = userEvent.setup();
    await user.click(screen.getByRole("checkbox", { name: "Recipients: IT Team" }));
    await user.click(screen.getByRole("button", { name: "Forward" }));
    expect(await screen.findByText("You cannot post to this conversation")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Recipients: IT Team" }).checked).toBe(true);
    expect(onForwarded).not.toHaveBeenCalled();
    expect(api.mock.calls.some(([path]) => path === "/users")).toBe(false);
  });
});

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Forward, Paperclip } from "lucide-react";
import { api } from "../lib/api.js";
import { ErrorBox, Modal } from "./UI.jsx";
import FilterMultiSelect from "./FilterMultiSelect.jsx";
import "../pages/tasks-page.css";
import "./forward-message.css";

const MAX_RECIPIENTS = 20;

export function forwardRecipientOptions(conversations, people, userId) {
  const existingDirectUsers = new Set();
  const options = [];
  for (const conversation of conversations) {
    const members = conversation.members || [];
    const membership = members.find((member) => member.userId === userId && !member.leftAt);
    if (!membership || conversation.isArchived ||
        (conversation.type === "ANNOUNCEMENT" && membership.role === "MEMBER")) continue;
    const partner = conversation.type === "DIRECT"
      ? members.find((member) => member.userId !== userId && !member.leftAt)
      : null;
    if (conversation.type === "DIRECT" && !partner) continue;
    if (partner) existingDirectUsers.add(partner.userId);
    options.push({
      value: "conversation:" + conversation.id,
      label: partner ? partner.user?.displayName || "Direct message" : conversation.name || "Group",
      kind: partner ? "person" : "conversation",
      userId: partner?.userId,
      photoUrl: partner?.user?.avatarUrl,
    });
  }
  for (const person of people) {
    if (person.id === userId || person.status !== "ACTIVE" || existingDirectUsers.has(person.id)) continue;
    options.push({
      value: "user:" + person.id,
      label: person.displayName,
      userId: person.id,
      photoUrl: person.avatarUrl,
      kind: "person",
    });
  }
  return options.sort((a, b) => a.label.localeCompare(b.label));
}

export default function ForwardMessageModal({ message, conversations, userId, canFindPeople, onClose, onForwarded }) {
  const [values, setValues] = useState([]);
  const people = useQuery({
    queryKey: ["users"],
    queryFn: () => api("/users").then((response) => response.data),
    enabled: canFindPeople,
  });
  const options = useMemo(() =>
    forwardRecipientOptions(conversations, canFindPeople ? people.data || [] : [], userId),
    [conversations, canFindPeople, people.data, userId]);
  const selected = values.filter((value) => options.some((option) => option.value === value));
  const forward = useMutation({
    mutationFn: () => api(`/conversations/${message.conversationId}/messages/${message.id}/forward`, {
      method: "POST",
      body: JSON.stringify({
        conversationIds: selected.filter((v) => v.startsWith("conversation:")).map((v) => v.slice(13)),
        userIds: selected.filter((v) => v.startsWith("user:")).map((v) => v.slice(5)),
      }),
    }),
    onSuccess: ({ data }) => onForwarded(data),
  });
  const close = (event) => {
    if (forward.isPending) { event?.preventDefault?.(); return; }
    onClose();
  };
  const toggle = (value) => setValues((previous) => {
    const valid = previous.filter((v) => options.some((option) => option.value === v));
    return valid.includes(value) ? valid.filter((v) => v !== value)
      : valid.length < MAX_RECIPIENTS ? [...valid, value] : valid;
  });
  const attachments = message.attachments || [];
  return (
    <Modal title="Forward message" className="forward-message-dialog" onClose={close}>
      <form className="forward-message-form" onSubmit={(event) => {
        event.preventDefault();
        if (selected.length && !forward.isPending) forward.mutate();
      }}>
        <div className="forward-message-preview">
          <div className="forward-message-preview-label"><Forward size={14} aria-hidden="true" /> Message preview</div>
          {!!attachments.length && <div className="forward-message-files"><Paperclip size={14} aria-hidden="true" />
            <span>{attachments.length === 1 ? attachments[0].file?.originalName || "Attachment" : attachments.length + " attachments"}</span>
          </div>}
          {message.content && <p>{message.content}</p>}
        </div>
        <FilterMultiSelect label="Recipients" options={options} values={selected} onToggle={toggle}
          disabled={forward.isPending} maxSelections={MAX_RECIPIENTS} />
        {canFindPeople && people.isError && <p className="forward-message-hint">Could not load colleagues. You can still select existing chats.</p>}
        <ErrorBox error={forward.error} />
        <div className="forward-message-footer">
          <span className="forward-message-hint">{selected.length} selected · max {MAX_RECIPIENTS}</span>
          <div className="forward-message-buttons">
            <button type="button" className="btn-secondary" disabled={forward.isPending} onClick={close}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={!selected.length || forward.isPending}>
              <Forward size={15} aria-hidden="true" /> {forward.isPending ? "Forwarding…" : "Forward"}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}

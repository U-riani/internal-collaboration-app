import { messageLinkParts } from "../lib/message-links.js";

export default function MessageText({ content }) {
  return messageLinkParts(content).map((part, index) => part.href ? (
    <a
      key={index}
      className="chat-message-link"
      href={part.href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.stopPropagation();
      }}
    >
      {part.text}
    </a>
  ) : part.text);
}

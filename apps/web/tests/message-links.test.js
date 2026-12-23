import { describe, expect, it } from "vitest";
import { messageLinkParts } from "../src/lib/message-links.js";

describe("message URL recognition", () => {
  const links = (value) => messageLinkParts(value).filter((part) => part.href);
  it("recognizes HTTP, HTTPS and www links in multilingual multiline messages", () => {
    const original = "ნახე https://example.com/report?q=1&x=2\nHTTP://EXAMPLE.COM/a and www.gtex.ge.";
    expect(links(original)).toEqual([
      { text: "https://example.com/report?q=1&x=2", href: "https://example.com/report?q=1&x=2" },
      { text: "HTTP://EXAMPLE.COM/a", href: "http://example.com/a" },
      { text: "www.gtex.ge", href: "https://www.gtex.ge/" },
    ]);
    expect(messageLinkParts(original).map((part) => part.text).join("")).toBe(original);
  });
  it("keeps surrounding punctuation and balances parentheses, brackets and braces", () => {
    const original = "(https://example.com/wiki/Topic_(example)). [https://example.com/a?q=[1]]!";
    expect(links(original).map((part) => part.text)).toEqual([
      "https://example.com/wiki/Topic_(example)", "https://example.com/a?q=[1]",
    ]);
    expect(messageLinkParts(original).map((part) => part.text).join("")).toBe(original);
  });
  it("does not link unsupported schemes, email addresses, malformed URLs or disguised hosts", () => {
    for (const value of [
      "javascript:alert(1)", "data:text/html,<script>", "ftp://www.example.com",
      "javascript:https://example.com", "xhttps://example.com", "name@www.example.com",
      "https://", "www.", "www.local", "https://example.com@evil.test",
      "https://example.com\\@evil.test", "https://[invalid]",
    ]) {
      expect(links(value)).toEqual([]);
      expect(messageLinkParts(value).map((part) => part.text).join("")).toBe(value);
    }
  });
  it("preserves ordinary text and permits explicit local HTTP addresses", () => {
    expect(messageLinkParts("ordinary\n text")).toEqual([{ text: "ordinary\n text" }]);
    expect(messageLinkParts("")).toEqual([]);
    expect(links("http://localhost:3000/path")).toEqual([
      { text: "http://localhost:3000/path", href: "http://localhost:3000/path" },
    ]);
  });
});

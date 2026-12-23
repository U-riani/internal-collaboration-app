// Preserve the original message exactly; only validated HTTP(S) spans become links.
const urlCandidate = /(?<![\p{L}\p{N}_@./:\\%+-])(?:https?:\/\/|www\.)[^\s<>"'`]+/giu;

function trimUrlEnd(value) {
  const balance = { ")": 0, "]": 0, "}": 0 };
  const closing = { "(": ")", "[": "]", "{": "}" };
  for (const char of value) {
    if (closing[char]) balance[closing[char]]++;
    else if (Object.hasOwn(balance, char)) balance[char]--;
  }
  let end = value.length;
  while (end) {
    const char = value[end - 1];
    if (/[.,!?;:]/.test(char)) end--;
    else if (Object.hasOwn(balance, char) && balance[char] < 0) {
      balance[char]++;
      end--;
    } else break;
  }
  return value.slice(0, end);
}

function safeHref(text) {
  // A backslash can be interpreted as a slash by the URL parser. Credentials
  // can disguise the actual host; neither should be turned into chat links.
  if (/[\\\u0000-\u001f\u007f]/.test(text)) return null;
  const bare = /^www\./i.test(text);
  try {
    const url = new URL(bare ? "https://" + text : text);
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname ||
        url.username || url.password ||
        (bare && !/^www\..+\..+$/i.test(url.hostname))) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function messageLinkParts(content) {
  const text = content ?? "";
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(urlCandidate)) {
    const label = trimUrlEnd(match[0]);
    const href = safeHref(label);
    if (!href) continue;
    const start = match.index;
    if (start > cursor) parts.push({ text: text.slice(cursor, start) });
    parts.push({ text: label, href });
    cursor = start + label.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

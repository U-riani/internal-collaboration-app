import { parseOptionSpreadsheet, zipEntries, xmlDocument } from "./approval-option-import.js";

const types = {
  jpg:["image","image/jpeg"], jpeg:["image","image/jpeg"], png:["image","image/png"],
  gif:["image","image/gif"], webp:["image","image/webp"], avif:["image","image/avif"],
  pdf:["pdf","application/pdf"], xlsx:["sheet",""], csv:["sheet",""],
  docx:["word",""], txt:["text",""], mp4:["video","video/mp4"],
  webm:["video","video/webm"], mp3:["audio","audio/mpeg"], wav:["audio","audio/wav"],
};
export function approvalPreviewType(name = "") {
  const extension = name.split(".").pop().toLowerCase();
  const entry = name.includes(".") && Object.hasOwn(types, extension) ? types[extension] : null;
  if (!entry) return null;
  const [kind, mime] = entry;
  return { kind, mime, maxBytes: (["sheet","word","text"].includes(kind) ? 5 : 25) * 1024 * 1024 };
}
export function canPreviewApprovalFile(file) {
  const type = approvalPreviewType(file.name);
  return Boolean(type && Number(file.sizeBytes || 0) <= type.maxBytes);
}
export async function prepareApprovalPreview(blob, name) {
  const type = approvalPreviewType(name);
  if (!type) throw new Error("This file type cannot be previewed.");
  if (blob.size > type.maxBytes) throw new Error("This file is too large to preview.");
  if (type.kind === "sheet") {
    const rows = await parseOptionSpreadsheet({ name, size: blob.size, text: () => blob.text(), arrayBuffer: () => blob.arrayBuffer() });
    const columns = Math.min(30, Math.max(1, ...rows.map(row => row.length)));
    return { kind: "sheet", rows: rows.slice(0, 200).map(row => Array.from({length:columns}, (_,i)=>String(row[i] ?? "").slice(0, 2000))), limited: rows.length > 200 || rows.some(row => row.length > 30 || row.some(value=>String(value ?? "").length>2000)) };
  }
  if (type.kind === "word") {
    const archive = zipEntries(new Uint8Array(await blob.arrayBuffer()));
    const bytes = await archive.read("word/document.xml");
    if (!bytes) throw new Error("This Word document could not be read.");
    const doc = xmlDocument(bytes,"Word document");
    const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const strictNs = "http://purl.oclc.org/ooxml/wordprocessingml/main";
    const paragraphs = Array.from(doc.getElementsByTagNameNS("*","p")).filter(p=>[ns,strictNs].includes(p.namespaceURI));
    let length = 0;
    const text = [];
    let limited = false;
    for (const paragraph of paragraphs) {
      const value = Array.from(paragraph.getElementsByTagNameNS("*","t")).filter(t=>[ns,strictNs].includes(t.namespaceURI)).map(t=>t.textContent).join("");
      if (text.length >= 2000 || length + value.length > 200000) { limited = true; break; }
      text.push(value); length += value.length;
    }
    return {kind:"word", text: text.join("\n"), limited};
  }
  if (type.kind === "text") {
    const text = await blob.text();
    return {kind:"text",text:text.slice(0,200000),limited:text.length>200000};
  }
  if (type.kind === "pdf") {
    const signature = await blob.slice(0, 5).text();
    if (signature !== "%PDF-") throw new Error("This is not a valid PDF document.");
  }
  // Never use a user-provided MIME type for an executable document or media URL.
  return {kind:type.kind,blob:new Blob([blob],{type:type.mime})};
}

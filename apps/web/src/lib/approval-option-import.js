import { alignedOptionDescriptions } from "./approval-option-descriptions.js";

// Small browser-native CSV/XLSX importer. No dependency or server upload is needed.
// Excel files are ZIP containers with XML worksheets; only text-like cell values
// are extracted. This importer does not evaluate formulas, links, or macros.
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_XML_BYTES = 12 * 1024 * 1024;
const MAX_ROWS = 10000;
const decoder = new TextDecoder("utf-8");

function csvRows(source) {
  const text = source.replace(/^\uFEFF/, "");
  // Ignore punctuation and line breaks inside quoted descriptions when detecting CSV delimiters.
  const counts = [",", ";", "\t"].map((separator) => ({ separator, count: 0 }));
  let sampleQuoted = false, records = 0;
  for (let i = 0; i < text.length && records < 3; i++) {
    const char = text[i];
    if (char === '"') {
      if (sampleQuoted && text[i + 1] === '"') i++;
      else sampleQuoted = !sampleQuoted;
    } else if (!sampleQuoted) {
      if (char === "\n" || char === "\r") {
        records++;
        if (char === "\r" && text[i + 1] === "\n") i++;
      } else {
        const entry = counts.find((item) => item.separator === char);
        if (entry) entry.count++;
      }
    }
  }
  counts.sort((a, b) => b.count - a.count);
  const delimiter = counts[0].count ? counts[0].separator : ",";
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      row.push(cell); cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS) throw new Error("Too many rows (maximum 10,000).");
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("The CSV contains an unterminated quoted value.");
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

export function xmlDocument(bytes, label) {
  const source = decoder.decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error("XML declarations are not supported");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Invalid XML in " + label);
  return doc;
}

export function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) { eocd = pos; break; }
  }
  if (eocd < 0) throw new Error("Invalid Excel file (ZIP directory not found).");
  const entries = new Map();
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50)
      throw new Error("Invalid Excel file (ZIP entry).");
    const method = view.getUint16(cursor + 10, true);
    const flags = view.getUint16(cursor + 8, true);
    const size = view.getUint32(cursor + 20, true);
    const unpacked = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const offset = view.getUint32(cursor + 42, true);
    const end = cursor + 46 + nameLen + extraLen + commentLen;
    if (end > bytes.length) throw new Error("Invalid ZIP entry length.");
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen));
    if (!entries.has(name)) entries.set(name, { method, flags, size, unpacked, offset });
    cursor = end;
  }
  async function read(name) {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.unpacked > MAX_XML_BYTES || entry.size > MAX_FILE_BYTES || entry.flags & 1)
      throw new Error("Excel entry exceeds the safe size limit or is encrypted.");
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50)
      throw new Error("Invalid Excel file (ZIP local header).");
    const nameLen = view.getUint16(entry.offset + 26, true);
    const extraLen = view.getUint16(entry.offset + 28, true);
    const start = entry.offset + 30 + nameLen + extraLen;
    if (start + entry.size > bytes.length) throw new Error("Invalid Excel file (ZIP content).");
    const compressed = bytes.slice(start, start + entry.size);
    if (entry.method === 0) {
      if (compressed.length > MAX_XML_BYTES) throw new Error("Archive entry is too large");
      return compressed;
    }
    if (entry.method !== 8 || typeof DecompressionStream === "undefined")
      throw new Error("This browser cannot unpack this Excel file. Try a CSV export.");
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_XML_BYTES) throw new Error("Archive entry is too large.");
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const result = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  }
  return { entries, read };
}

function columnIndex(ref) {
  const letters = /^[A-Z]+/i.exec(ref || "")?.[0]?.toUpperCase() || "";
  let index = 0;
  for (const letter of letters) index = index * 26 + letter.charCodeAt(0) - 64;
  return index ? index - 1 : -1;
}
function xmlText(element, tagName) {
  return [...element.getElementsByTagName(tagName)].map((part) => part.textContent).join("");
}
async function xlsxRows(arrayBuffer) {
  const zip = zipEntries(new Uint8Array(arrayBuffer));
  const stringsBytes = await zip.read("xl/sharedStrings.xml");
  let strings = [];
  if (stringsBytes) {
    const shared = xmlDocument(stringsBytes, "shared strings");
    strings = [...shared.getElementsByTagName("si")].map((item) => xmlText(item, "t"));
  }
  let sheetPath = [...zip.entries.keys()]
    .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
    .sort()[0];
  const workbookBytes = await zip.read("xl/workbook.xml");
  const relBytes = await zip.read("xl/_rels/workbook.xml.rels");
  if (workbookBytes && relBytes) {
    const workbook = xmlDocument(workbookBytes, "workbook");
    const rels = xmlDocument(relBytes, "workbook relationships");
    const sheet = workbook.getElementsByTagName("sheet")[0];
    const rid = sheet?.getAttribute("r:id");
    const rel = [...rels.getElementsByTagName("Relationship")]
      .find((item) => item.getAttribute("Id") === rid);
    const target = rel?.getAttribute("Target");
    if (target) {
      const resolved = target.startsWith("/") ? target.slice(1) :
        "xl/" + target.replace(/^\.\//, "");
      // Spreadsheet relationships cannot read outside the actual archive.
      if (zip.entries.has(resolved)) sheetPath = resolved;
    }
  }
  if (!sheetPath) throw new Error("No worksheet found in this Excel file.");
  const sheetBytes = await zip.read(sheetPath);
  const doc = xmlDocument(sheetBytes, "worksheet");
  const rows = [];
  for (const rowElement of doc.getElementsByTagName("row")) {
    const row = [];
    let nextColumn = 0;
    for (const cell of rowElement.getElementsByTagName("c")) {
      const found = columnIndex(cell.getAttribute("r"));
      const column = found >= 0 ? found : nextColumn;
      if (column >= 100) throw new Error("Only the first 100 columns can be imported.");
      nextColumn = column + 1;
      const type = cell.getAttribute("t");
      const raw = cell.getElementsByTagName("v")[0]?.textContent ?? "";
      let value = "";
      if (type === "s") value = strings[Number(raw)] ?? "";
      else if (type === "inlineStr") value = xmlText(cell, "t");
      else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
      else value = raw;
      row[column] = value;
    }
    if (row.some((value) => String(value ?? "").trim())) rows.push(row);
    if (rows.length > MAX_ROWS) throw new Error("Too many rows (maximum 10,000).");
  }
  return rows;
}

export async function parseOptionSpreadsheet(file) {
  if (!file || file.size > MAX_FILE_BYTES)
    throw new Error("Choose a CSV or XLSX file no larger than 5 MB.");
  const name = file.name?.toLowerCase() || "";
  let rows;
  if (name.endsWith(".csv")) {
    rows = csvRows(await file.text());
  } else if (name.endsWith(".xlsx")) {
    rows = await xlsxRows(await file.arrayBuffer());
  } else {
    throw new Error("Please use an .xlsx or .csv file.");
  }
  if (!rows.length) throw new Error("This spreadsheet has no non-empty rows.");
  return rows;
}

// Recognize the documented template headers regardless of case, surrounding
// whitespace, column order or a UTF-8 BOM. Custom/headerless files stay configurable.
export function detectOptionColumns(rows) {
  const headers = Array.from(rows?.[0] || [], (value) => String(value ?? "").replace(/^\uFEFF/, "").trim().toLowerCase());
  const option = headers.findIndex((value) => ["option", "options", "option name"].includes(value));
  const description = headers.findIndex((value) => ["description", "descriptions", "option description"].includes(value));
  return { column: option >= 0 ? option : 0, descriptionColumn: description >= 0 && description !== (option >= 0 ? option : 0) ? description : null, recognizedHeader: option >= 0 };
}
export function optionImportRows(rows, { column = 0, descriptionColumn = null, hasHeader = true } = {}) {
  const { recognizedHeader } = detectOptionColumns(rows);
  return rows.slice(hasHeader || recognizedHeader ? 1 : 0).map((row) => ({
    option: String(row[column] ?? "").trim(),
    description: descriptionColumn === null ? "" : String(row[descriptionColumn] ?? "").trim(),
  })).filter((item) => item.option);
}
export function prepareOptionImport(rows, config = {}) {
  const detected = detectOptionColumns(rows);
  const { column = detected.column, descriptionColumn = detected.descriptionColumn === detected.column || detected.descriptionColumn === config.column ? null : detected.descriptionColumn,
    hasHeader = true, mode = "append", current = [], currentDescriptions } = config;
  if (descriptionColumn !== null && (!Number.isInteger(descriptionColumn) || descriptionColumn < 0 || descriptionColumn === column)) {
    throw new Error("Choose a different column for descriptions.");
  }
  const items = optionImportRows(rows, { column, descriptionColumn, hasHeader });
  if (!items.length) throw new Error("No values found in the selected column.");
  if (items.some((item) => item.option.length > 120)) throw new Error("An option exceeds 120 characters.");
  if (items.some((item) => item.description.length > 500)) throw new Error("An option description exceeds 500 characters.");
  const next = mode === "replace" ? [] : [...current];
  const descriptions = mode === "replace" ? [] : alignedOptionDescriptions(current, currentDescriptions);
  const indexByName = new Map(next.map((name, index) => [name, index]));
  const existingNames = new Set(next);
  const updated = new Set();
  let duplicates = 0;
  for (const item of items) {
    if (indexByName.has(item.option)) {
      const index = indexByName.get(item.option);
      // Re-importing a described spreadsheet can repair previously imported
      // name-only options, without overwriting manually entered descriptions.
      if (existingNames.has(item.option) && !descriptions[index]?.trim() && item.description) {
        descriptions[index] = item.description;
        updated.add(item.option);
      } else {
        duplicates++;
      }
      continue;
    }
    indexByName.set(item.option, next.length);
    next.push(item.option);
    descriptions.push(item.description);
  }
  if (next.length > 500) throw new Error("A field can contain at most 500 unique options.");
  const imported = next.length - (mode === "replace" ? 0 : current.length);
  return {
    options: next,
    imported,
    duplicates,
    ...(updated.size ? { updatedDescriptions: updated.size } : {}),
    ...(descriptionColumn !== null || currentDescriptions !== undefined ? { optionDescriptions: descriptions } : {}),
  };
}

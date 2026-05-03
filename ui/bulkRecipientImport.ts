import * as XLSX from "xlsx";

/** Minimal downloadable example: one value per row — full wa_id or digits only (country code + number). */
export const BULK_DEMO_CSV = `wa_id
54619166269638@lid
919059362699
5511999999999@c.us`;

export const MAX_BULK_RECIPIENTS = 400;

export interface BulkRecipient {
  /** Normalized WhatsApp chat id (e.g. …@c.us, …@lid, …@g.us) */
  wid: string;
  /** Original cell / line for debugging */
  raw: string;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') {
      inQ = !inQ;
      continue;
    }
    if (!inQ && c === ",") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Normalize any supported input into a WhatsApp wid string, or null if unusable. */
export function normalizeToWid(input: string): string | null {
  const s = input.trim();
  if (!s || s.startsWith("#")) return null;

  const at = s.indexOf("@");
  if (at !== -1) {
    const userRaw = s.slice(0, at).trim();
    const server = s.slice(at + 1).trim().toLowerCase();
    if (server === "lid") {
      const digits = userRaw.replace(/\D/g, "");
      if (digits.length >= 5) return `${digits}@lid`;
      return null;
    }
    if (server === "c.us" || server === "s.whatsapp.net") {
      const digits = userRaw.replace(/\D/g, "");
      if (digits.length >= 8) return `${digits}@c.us`;
      return null;
    }
    if (server === "g.us") {
      const digits = userRaw.replace(/\D/g, "");
      if (digits.length >= 5) return `${digits}@g.us`;
      return null;
    }
    return null;
  }

  const digits = s.replace(/\D/g, "");
  if (digits.length >= 8) return `${digits}@c.us`;
  return null;
}

function normKey(k: string): string {
  return k.trim().toLowerCase().replace(/\s+/g, "_");
}

function getCell(row: Record<string, unknown>, ...names: string[]): string {
  for (const [key, val] of Object.entries(row)) {
    const nk = normKey(key);
    for (const n of names) {
      if (nk === normKey(n)) {
        if (val == null) return "";
        if (typeof val === "number" && Number.isFinite(val)) {
          const asInt = Math.round(val);
          if (Math.abs(asInt - val) < 1e-9) return String(asInt);
        }
        return String(val).trim();
      }
    }
  }
  return "";
}

function rowObjectToWid(row: Record<string, unknown>): string | null {
  const waRaw = getCell(row, "wa_id", "wid", "jid", "id", "chat_id", "whatsapp_id");
  if (waRaw) {
    const w = normalizeToWid(waRaw);
    if (w) return w;
  }
  const phoneRaw = getCell(row, "phone_number", "phone", "mobile", "msisdn", "cell", "tel", "e164");
  if (phoneRaw) {
    const w = normalizeToWid(phoneRaw);
    if (w) return w;
  }
  return null;
}

function dedupeRecipients(list: BulkRecipient[]): BulkRecipient[] {
  const seen = new Set<string>();
  const out: BulkRecipient[] = [];
  for (const r of list) {
    if (seen.has(r.wid)) continue;
    seen.add(r.wid);
    out.push(r);
  }
  return out;
}

function parseCsvContent(text: string): BulkRecipient[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const header = parseCsvLine(lines[0]!).map(normKey);
  const hasHeader =
    header.some((h) => ["wa_id", "wid", "jid", "id", "phone_number", "phone", "mobile"].includes(h));
  const out: BulkRecipient[] = [];
  const dataLines = hasHeader ? lines.slice(1) : lines;
  for (const line of dataLines) {
    if (line.startsWith("#")) continue;
    const cells = parseCsvLine(line);
    if (hasHeader) {
      const row: Record<string, unknown> = {};
      header.forEach((h, i) => {
        row[h] = cells[i] ?? "";
      });
      const wid = rowObjectToWid(row);
      if (wid) out.push({ wid, raw: line });
    } else {
      for (const cell of cells) {
        const w = normalizeToWid(cell);
        if (w) out.push({ wid: w, raw: cell });
      }
    }
  }
  return dedupeRecipients(out);
}

function parseJsonContent(text: string): BulkRecipient[] {
  const data = JSON.parse(text) as unknown;
  const out: BulkRecipient[] = [];
  if (!Array.isArray(data)) return [];
  for (const item of data) {
    if (typeof item === "string") {
      const w = normalizeToWid(item);
      if (w) out.push({ wid: w, raw: item });
      continue;
    }
    if (item && typeof item === "object") {
      const wid = rowObjectToWid(item as Record<string, unknown>);
      if (wid) out.push({ wid, raw: JSON.stringify(item) });
    }
  }
  return dedupeRecipients(out);
}

function parseTxtContent(text: string): BulkRecipient[] {
  const out: BulkRecipient[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const w = normalizeToWid(t);
    if (w) out.push({ wid: w, raw: t });
  }
  return dedupeRecipients(out);
}

function parseXlsxArrayBuffer(buf: ArrayBuffer): BulkRecipient[] {
  const wb = XLSX.read(buf, { type: "array" });
  const name = wb.SheetNames[0];
  if (!name) return [];
  const sheet = wb.Sheets[name];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "", raw: false });
  const out: BulkRecipient[] = [];
  for (const row of rows) {
    const wid = rowObjectToWid(row);
    if (wid) out.push({ wid, raw: JSON.stringify(row) });
  }
  return dedupeRecipients(out);
}

export async function parseBulkRecipientFile(file: File): Promise<BulkRecipient[]> {
  const name = file.name.toLowerCase();
  const buf = await file.arrayBuffer();

  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    return parseXlsxArrayBuffer(buf);
  }

  const text = new TextDecoder("utf-8").decode(buf);
  if (name.endsWith(".json")) {
    return parseJsonContent(text);
  }
  if (name.endsWith(".csv")) {
    return parseCsvContent(text);
  }
  /* .txt or unknown: try CSV shape first, then line-by-line */
  const asCsv = parseCsvContent(text);
  if (asCsv.length > 0) return asCsv;
  return parseTxtContent(text);
}

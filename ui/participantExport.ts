import { parsePhoneNumberFromString } from "libphonenumber-js";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import * as XLSX from "xlsx";
import type { ParticipantExportRow } from "../src/participantRow";

export const EXPORT_COLUMNS = [
  "wa_id",
  "country_code",
  "country_name",
  "phone_number",
  "formatted_phone",
  "is_my_contact",
  "saved_name",
  "public_name",
  "is_business",
  "is_admin",
  "labels",
  "source_group_id",
  "source_group_name",
] as const;

export type ExportFormat = "csv" | "json" | "vcf" | "xlsx" | "pdf";

function normalizeLabels(r: ParticipantExportRow): string[] {
  const L = r.labels;
  if (Array.isArray(L)) return [...L];
  return [];
}

/** Same person in multiple selected groups: keep first row only. */
export function mergeParticipantRowsDedup(rows: ParticipantExportRow[]): ParticipantExportRow[] {
  const seen = new Set<string>();
  const out: ParticipantExportRow[] = [];
  for (const r of rows) {
    const id = (r.wa_id ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(r);
  }
  return out;
}

export function finalizeParticipantRows(rows: ParticipantExportRow[]): ParticipantExportRow[] {
  return rows.map((r) => {
    const copy: ParticipantExportRow = { ...r, labels: normalizeLabels(r) };
    if (!copy.phone_number || copy.phone_number.length < 8) {
      return copy;
    }
    try {
      const pn = parsePhoneNumberFromString("+" + copy.phone_number);
      if (!pn) return copy;
      return {
        ...copy,
        country_code: pn.countryCallingCode ? String(pn.countryCallingCode) : "",
        country_name: pn.country ?? "",
        formatted_phone: pn.formatInternational(),
      };
    } catch {
      return copy;
    }
  });
}

function csvEscape(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function slugBase(name: string): string {
  const t = name.trim().replace(/[^a-zA-Z0-9\-_]+/g, "_").replace(/_+/g, "_");
  return (t || "group").slice(0, 72);
}

export function exportFilename(groupName: string, ext: string): string {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `NovaFlow_${slugBase(groupName)}_${stamp}.${ext}`;
}

function rowToFlat(r: ParticipantExportRow): Record<(typeof EXPORT_COLUMNS)[number], string | boolean> {
  const lab = normalizeLabels(r);
  return {
    wa_id: r.wa_id,
    country_code: r.country_code,
    country_name: r.country_name,
    phone_number: r.phone_number,
    formatted_phone: r.formatted_phone,
    is_my_contact: r.is_my_contact,
    saved_name: r.saved_name,
    public_name: r.public_name,
    is_business: r.is_business,
    is_admin: r.is_admin,
    labels: lab.join("; "),
    source_group_id: r.source_group_id ?? "",
    source_group_name: r.source_group_name ?? "",
  };
}

function buildCsv(rows: ParticipantExportRow[]): string {
  const head = EXPORT_COLUMNS.join(",");
  const lines = rows.map((r) => {
    const f = rowToFlat(r);
    return EXPORT_COLUMNS.map((k) => csvEscape(String(f[k] ?? ""))).join(",");
  });
  return [head, ...lines].join("\n");
}

function vcardEscape(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/;/g, "\\;");
}

function buildVcard(rows: ParticipantExportRow[]): string {
  const chunks: string[] = [];
  for (const r of rows) {
    const fn = vcardEscape(r.saved_name || r.public_name || r.wa_id);
    const tel = r.phone_number ? `+${r.phone_number.replace(/\D/g, "")}` : "";
    let block = "BEGIN:VCARD\r\nVERSION:3.0\r\n";
    block += `FN:${fn}\r\n`;
    if (tel.length > 4) block += `TEL;TYPE=CELL:${vcardEscape(tel)}\r\n`;
    block += `NOTE:${vcardEscape(`wa_id:${r.wa_id}`)}\r\n`;
    block += "END:VCARD\r\n";
    chunks.push(block);
  }
  return chunks.join("");
}

function buildXlsxBlob(rows: ParticipantExportRow[]): Blob {
  const sheetData = rows.map((r) => rowToFlat(r));
  const ws = XLSX.utils.json_to_sheet(sheetData, { header: [...EXPORT_COLUMNS] });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Participants");
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" }) as Uint8Array;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return new Blob([copy], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

function buildPdfBlob(rows: ParticipantExportRow[], groupName: string): Blob {
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
  doc.setFontSize(11);
  doc.text(`NovaFlow — ${groupName}`, 40, 36);
  doc.setFontSize(8);
  doc.text(`Rows: ${rows.length}`, 40, 52);
  const head = [EXPORT_COLUMNS.map((c) => c.replace(/_/g, " "))];
  const body = rows.map((r) => {
    const f = rowToFlat(r);
    return EXPORT_COLUMNS.map((k) => String(f[k] ?? ""));
  });
  autoTable(doc, {
    startY: 62,
    head,
    body,
    styles: { fontSize: 7, cellPadding: 3 },
    headStyles: { fillColor: [14, 165, 233], textColor: 255 },
    margin: { left: 36, right: 36 },
    tableWidth: "auto",
  });
  return doc.output("blob");
}

export interface BuiltExport {
  blob: Blob;
  filename: string;
  mime: string;
  /** Present for csv, json, vcf — for preview / copy */
  textPreview?: string;
}

/** Text shown in the preview panel (does not build XLSX/PDF blobs — those are download-only). */
export function renderExportPreview(rows: ParticipantExportRow[], format: ExportFormat): string {
  if (rows.length === 0) return "";
  if (format === "csv" || format === "json" || format === "vcf") {
    const built = buildExport(rows, format, "preview");
    return built.textPreview ?? "";
  }
  return `${rows.length} row(s) ready for ${format.toUpperCase()}.\n\nUse “Download” to save the file (binary format — no text preview).`;
}

export function buildExport(rows: ParticipantExportRow[], format: ExportFormat, groupName: string): BuiltExport {
  const name = groupName || "export";
  switch (format) {
    case "csv": {
      const text = buildCsv(rows);
      return {
        blob: new Blob([text], { type: "text/csv;charset=utf-8" }),
        filename: exportFilename(name, "csv"),
        mime: "text/csv",
        textPreview: text,
      };
    }
    case "json": {
      const text = JSON.stringify(rows, null, 2);
      return {
        blob: new Blob([text], { type: "application/json;charset=utf-8" }),
        filename: exportFilename(name, "json"),
        mime: "application/json",
        textPreview: text,
      };
    }
    case "vcf": {
      const text = buildVcard(rows);
      return {
        blob: new Blob([text], { type: "text/vcard;charset=utf-8" }),
        filename: exportFilename(name, "vcf"),
        mime: "text/vcard",
        textPreview: text,
      };
    }
    case "xlsx":
      return {
        blob: buildXlsxBlob(rows),
        filename: exportFilename(name, "xlsx"),
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      };
    case "pdf":
      return {
        blob: buildPdfBlob(rows, name),
        filename: exportFilename(name, "pdf"),
        mime: "application/pdf",
      };
    default: {
      const _never: never = format;
      return _never;
    }
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

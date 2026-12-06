import { createHash } from "node:crypto";

export const hash = (value: string): string => createHash("sha256").update(value).digest("hex");
export interface ArchiveRecord {
  month: string;
  table: string;
  id: string;
  values: string[];
}
export interface ArchiveEvent extends ArchiveRecord {
  version: string;
  capturedAt: string;
}
export interface ArchiveQueue {
  latest: Record<string, { digest: string; version: string }>;
  pending: ArchiveEvent[];
}

// Stable column layouts are intentionally versioned in filenames, never silently changed.
export const archiveColumns: Record<string, string[]> = {
  rechnungen: ["Geschäftstag", "Abschlusszeit (Berlin)", "Rechnung", "Tisch", "Eröffnet", "Zahlungsart", "Brutto 19%", "Netto 19%", "MwSt 19%", "Brutto 7%", "Netto 7%", "MwSt 7%", "Steuerfrei/Gutschein", "Rechnungsbetrag"],
  bonpositionen: ["Geschäftstag", "Zeit (Berlin)", "Bon-ID", "Tisch", "Artikel", "Kategorie", "Menge", "MwSt-Gruppe", "Brutto", "Netto", "MwSt", "Storno"],
  kartenzahlungen: ["Geschäftstag", "Zeit (UTC)", "Transaktions-ID", "Transaktionscode", "Zahlungsart", "Status", "Währung", "Kartenbetrag"],
  zuordnungen: ["Geschäftstag", "Revision", "Transaktions-ID", "Entscheidung", "Rechnungsschlüssel"],
  kartenabgleich: ["Geschäftstag", "Abgleichrevision", "Transaktions-ID", "Rechnung", "Tisch", "Kartenbetrag", "Rechnungsbetrag", "Trinkgeld", "Fehlbetrag"],
  tageswerte: ["Geschäftstag", "Restaurant", "Brutto 19%", "Brutto 7%", "Netto 19%", "Netto 7%", "MwSt 19%", "MwSt 7%", "Steuerfrei/Gutschein", "Bar laut Kasse", "Offene Rechnungen", "Anzahl Rechnungen", "Gäste laut Kasse", "Aufenthalt (Minuten)"],
  gutscheine: ["Geschäftstag", "Verkauft Artikel 9002 (EUR)", "Eingelöst Artikel 9003 (EUR)", "Gutschein-Saldo (EUR)", "Prüfung", "Verrechnung"],
  offene_rechnungen: ["Geschäftstag", "Tisch", "Eröffnet", "Positionen", "Offener Betrag", "Datenart"],
  journal: ["Geschäftstag", "Zeilentyp", "Originalzeile"],
  gaeste: ["Geschäftstag", "Originaleintrag"],
  hinweise: ["Monat", "Thema", "Beschreibung"],
};

export function enqueueRecords(queue: ArchiveQueue, records: ArchiveRecord[], capturedAt: string): ArchiveQueue {
  const latest = { ...queue.latest };
  const pending = [...queue.pending];
  for (const record of records) {
    if (!/^\d{4}-\d{2}$/.test(record.month) || !archiveColumns[record.table]
      || record.values.length !== archiveColumns[record.table].length) {
      throw new Error("Invalid monthly archive record");
    }
    const key = `${record.table}:${record.id}`;
    const digest = hash(JSON.stringify(record.values));
    if (latest[key]?.digest === digest) continue;
    const version = hash(`${key}:${latest[key]?.version ?? "initial"}:${digest}`);
    latest[key] = { digest, version };
    pending.push({ ...record, version, capturedAt });
  }
  return { latest, pending };
}

// No formula execution when business text is opened in Excel. Numeric negatives stay numeric.
function excelCell(value: string): string {
  return /^\s*[=+@\-\t\r]/.test(value) && !/^-?\d+(?:[,.]\d+)?$/.test(value)
    ? `'${value}` : value;
}
const rowCsv = (cells: string[]) => cells.map(cell => `"${cell.replace(/"/g, '""')}"`).join(";");

/** Strict CSV reader: malformed/unfamiliar archives fail rather than being replaced. */
export function parseArchiveCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; closed = true; }
      else cell += char;
    } else if (char === '"' && cell === "" && !closed) quoted = true;
    else if (char === ";") { row.push(cell); cell = ""; closed = false; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = ""; closed = false;
    } else if (closed || char === '"') throw new Error("Malformed monthly archive CSV");
    else cell += char;
  }
  if (quoted) throw new Error("Truncated monthly archive CSV");
  if (row.length || cell || closed) { row.push(cell); rows.push(row); }
  return rows;
}

export function appendArchiveCsv(existing: string | null, table: string, events: ArchiveEvent[]): string | null {
  if (!archiveColumns[table]) throw new Error("Unknown monthly archive table");
  const header = ["Erfasst am (UTC)", "Datensatz-ID", "Versions-ID", ...archiveColumns[table]];
  const rows = existing === null ? [header] : parseArchiveCsv(existing);
  if (JSON.stringify(rows[0]) !== JSON.stringify(header) || rows.some(row => row.length !== header.length)) {
    throw new Error("Monthly archive CSV schema differs; existing file left untouched");
  }
  const seen = new Set(rows.slice(1).map(row => row[2]));
  const additions: string[] = [];
  for (const event of events) {
    if (seen.has(event.version)) continue;
    additions.push(rowCsv([event.capturedAt, event.id, event.version, ...event.values.map(excelCell)]));
    seen.add(event.version);
  }
  if (!additions.length) return null;
  const base = existing ?? `\uFEFF${rowCsv(header)}`;
  return `${base}${base.endsWith("\n") ? "" : "\r\n"}${additions.join("\r\n")}\r\n`;
}

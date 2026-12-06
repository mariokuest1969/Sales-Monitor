import fs from "fs";
import path from "path";
import { getDropboxCachePath, getDropboxSourcePath } from "./dropboxSync";
import { voucherTotals } from "./voucherTotals";

export interface UmsatzSummary {
  restaurant: string;
  brutto: number;
  netto: number;
  vat: number;
  brutto19: number;
  netto19: number;
  vat19: number;
  brutto7: number;
  netto7: number;
  vat7: number;
  cash: number;
  offene: number;
  umsatzfrei: number;
  voucherSales?: number | null;
  voucherRedemptions?: number | null;
  countOfBill: number;
  countOfGuests: number;
  averageStayMin: number;
  lastUpdated: string;
}

export interface Bonpos {
  bonId: string;
  timestamp: string;
  tableId: string;
  itemName: string;
  quantity: number;
  price: number;
  vatGroup: number;
  brutto: number;
  netto: number;
  ust: number;
  category: string;
  storno: boolean;
}

export interface Rechnung {
  bonNr: string;
  timestamp: string;
  tableId: string;
  openedAt: string;
  paymentType: string;
  brutto: number;
  brutto19: number;
  netto19: number;
  vat19: number;
  brutto7: number;
  netto7: number;
  vat7: number;
  bruttoSteuerFrei: number;
}

export interface OffeneRechnung {
  tableId: string;
  openedAt: string;
  brutto: number;
  itemCount: number;
}

export interface UmsatzStatus {
  fileFound: boolean;
  lastModified: string | null;
  filePath: string;
}

function getFilePath(): string {
  return getDropboxCachePath() ?? process.env["JOURNAL_FILE_PATH"] ?? "/home/runner/workspace/rocJournalTemp.txt";
}

function parseGermanNumber(value: string): number {
  if (!value) return 0;
  const cleaned = value.replace(/EUR$/i, "").trim().replace(/\./g, "").replace(",", ".");
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

function parseMinutes(value: string): number {
  if (!value) return 0;
  const cleaned = value.replace(/min$/i, "").trim().replace(",", ".");
  const num = parseFloat(cleaned);
  return isNaN(num) ? 0 : num;
}

// Converts "DD.MM.YY HH:mm:ss MESZ" → "YYYY-MM-DDTHH:mm:ss.000Z"
// NOTE: roc.Kasse stores local time with "Z" suffix (not true UTC), so we preserve
// the hour value as-is to stay consistent with existing Bonpos ISO timestamps.
function parseDanaToFakeISO(dateStr: string): string {
  const match = dateStr.trim().match(/^(\d{2})\.(\d{2})\.(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!match) return dateStr;
  const [, dd, mo, yy, hh, mm, ss] = match;
  return `20${yy}-${mo}-${dd}T${hh}:${mm}:${ss}.000Z`;
}

// Parse vatGroup from a percentage string (e.g. " 7,00" → 2, "19,00" → 1, "0,00" → 0)
function vatGroupFromPercent(pct: string): number {
  const v = parseGermanNumber(pct);
  if (v >= 19) return 1;
  if (v >= 7) return 2;
  return 0;
}

function readLines(): string[] {
  const filePath = getFilePath();
  if (!fs.existsSync(filePath)) return [];
  const content = fs.readFileSync(filePath, "utf-8");
  return content.split("\n").filter((l) => l.trim().length > 0);
}

export function getUmsatzStatus(): UmsatzStatus {
  const filePath = getFilePath();
  const displayPath = getDropboxSourcePath() ?? filePath;
  if (!fs.existsSync(filePath)) {
    return { fileFound: false, lastModified: null, filePath: displayPath };
  }
  const stat = fs.statSync(filePath);
  return {
    fileFound: true,
    lastModified: stat.mtime.toISOString(),
    filePath: displayPath,
  };
}

export function parseUmsatzSummary(): UmsatzSummary {
  const filePath = getFilePath();
  const lines = readLines();

  let lastModified = new Date().toISOString();
  if (fs.existsSync(filePath)) {
    lastModified = fs.statSync(filePath).mtime.toISOString();
  }

  const summary: Record<string, string> = {};
  let restaurant = "";

  for (const line of lines) {
    const parts = line.split("\t");
    if (parts[0] === "roc.Kasse") {
      if (parts[1] === "title1") {
        restaurant = (parts[2]?.trim() ?? "").replace(/\s+Restaurant\b/i, "").replace(/\s+UG\s*$/i, "");
      } else if (parts[1] === "summary") {
        const key = parts[2]?.trim();
        const val = parts[3]?.trim();
        if (key && val !== undefined) {
          summary[key] = val;
        }
      }
    }
  }

  return {
    restaurant,
    brutto: parseGermanNumber(summary["XAbschlagBrutto"] ?? "0"),
    netto: parseGermanNumber(summary["XAbschlagNetto"] ?? "0"),
    vat: parseGermanNumber(summary["XAbschlagVat"] ?? "0"),
    brutto19: parseGermanNumber(summary["XAbschlagBrutto1"] ?? "0"),
    netto19: parseGermanNumber(summary["XAbschlagNetto1"] ?? "0"),
    vat19: parseGermanNumber(summary["XAbschlagVat1"] ?? "0"),
    brutto7: parseGermanNumber(summary["XAbschlagBrutto2"] ?? "0"),
    netto7: parseGermanNumber(summary["XAbschlagNetto2"] ?? "0"),
    vat7: parseGermanNumber(summary["XAbschlagVat2"] ?? "0"),
    cash: parseGermanNumber(summary["XAbschlagCash"] ?? "0"),
    offene: parseGermanNumber(summary["XAbschlagOffene"] ?? "0"),
    umsatzfrei: parseGermanNumber(summary["Umsatzfrei"] ?? "0"),
    ...voucherTotals(lines, parseGermanNumber(summary["Umsatzfrei"] ?? "0")),
    countOfBill: parseInt(summary["CountOfBill"] ?? "0", 10) || 0,
    countOfGuests: parseInt(summary["CountOfGuests"] ?? "0", 10) || 0,
    averageStayMin: parseMinutes(summary["AverageStay"] ?? "0"),
    lastUpdated: lastModified,
  };
}

export function parseBonpos(limit = 50): Bonpos[] {
  const lines = readLines();

  const ustMap = new Map<string, { vatGroup: number; brutto: number; netto: number; ust: number }>();
  const bonposList: Array<{
    bonId: string;
    timestamp: string;
    tableId: string;
    itemId: string;
    itemName: string;
    quantity: number;
    price: number;
    vatGroup: number;
    category: string;
    storno: boolean;
  }> = [];

  for (const line of lines) {
    const parts = line.split("\t");
    const type = parts[2]?.trim();

    if (type === "Bonpos_USt") {
      const itemId = parts[7]?.trim() ?? "";
      const vatGroup = parseInt(parts[8]?.trim() ?? "0", 10) || 0;
      const brutto = parseGermanNumber(parts[9]?.trim() ?? "0");
      const netto = parseGermanNumber(parts[10]?.trim() ?? "0");
      const ust = parseGermanNumber(parts[11]?.trim() ?? "0");
      if (itemId) {
        ustMap.set(itemId, { vatGroup, brutto, netto, ust });
      }
    } else if (type === "Bonpos") {
      const bonId = parts[3]?.trim() ?? "";
      const timestamp = parts[4]?.trim() ?? "";
      const tableId = parts[6]?.trim() ?? "";
      const itemId = parts[7]?.trim() ?? "";
      const itemName = parts[9]?.trim() ?? "";
      const category = parts[19]?.trim() ?? "";
      const quantity = parseGermanNumber(parts[13]?.trim() ?? "1") || 1;
      const price = parseGermanNumber(parts[23]?.trim() ?? "0");
      const vatGroup = parseInt(parts[5]?.trim() ?? "0", 10) || 0;

      bonposList.push({ bonId, timestamp, tableId, itemId, itemName, quantity, price, vatGroup, category, storno: false });

    } else if (type === "Article" && parts[3]?.trim() === "Deleted item" && parts[10]?.trim() === "Storno") {
      // Storno: Article/Deleted item line
      // parts[1] = German date, parts[4] = "qty * ", parts[5] = itemName
      // parts[7] = price, parts[8] = VAT%, parts[9] = tableId, parts[13] = category
      const timestamp = parseDanaToFakeISO(parts[1]?.trim() ?? "");
      const itemName = parts[5]?.trim() ?? "";
      const articleId = parts[6]?.trim() ?? "";
      const price = parseGermanNumber(parts[7]?.trim() ?? "0");
      const vatGroup = vatGroupFromPercent(parts[8]?.trim() ?? "0");
      const tableId = parts[9]?.trim() ?? "";
      const qtyStr = parts[4]?.trim() ?? "1 * ";
      const quantity = parseGermanNumber(qtyStr.replace(/\*/g, "").trim()) || 1;
      const category = parts[13]?.trim() ?? "";

      bonposList.push({
        bonId: `storno-${timestamp}-${articleId}`,
        timestamp,
        tableId,
        itemId: articleId,
        itemName,
        quantity,
        price,
        vatGroup,
        category,
        storno: true,
      });
    }
  }

  const result: Bonpos[] = bonposList
    .slice(-limit)
    .reverse()
    .map((b) => {
      const ust = b.storno ? undefined : ustMap.get(b.itemId);
      const brutto = b.storno ? -Math.abs(b.price) : (ust?.brutto ?? b.price);
      return {
        bonId: b.bonId,
        timestamp: b.timestamp,
        tableId: b.tableId,
        itemName: b.itemName,
        quantity: b.quantity,
        price: b.price,
        vatGroup: ust?.vatGroup ?? b.vatGroup,
        brutto,
        netto: b.storno ? 0 : (ust?.netto ?? b.price),
        ust: b.storno ? 0 : (ust?.ust ?? 0),
        category: b.category,
        storno: b.storno,
      };
    });

  return result;
}

export function parseOffeneRechnungen(): OffeneRechnung[] {
  const lines = readLines();

  const ustMap = new Map<string, { brutto: number }>();
  const tableItems = new Map<string, Array<{ timestamp: string; itemId: string; price: number }>>();
  const tableOpenedAt = new Map<string, string>();
  const paidTables = new Set<string>();

  for (const line of lines) {
    const parts = line.split("\t");
    const type = parts[2]?.trim();

    if (type === "Table") {
      const event = parts[3]?.trim();
      const tableId = parts[4]?.trim() ?? "";
      const timestamp = parseDanaToFakeISO(parts[1]?.trim() ?? "");
      if (!tableId) continue;
      if ((event === "Neuer Tisch" || event === "Alter Tisch") && !tableOpenedAt.has(tableId)) {
        tableOpenedAt.set(tableId, timestamp);
      }
    } else if (type === "Payment") {
      const tableId = parts[5]?.trim() ?? "";
      if (tableId) paidTables.add(tableId);
    } else if (type === "Bonpos_USt") {
      const itemId = parts[7]?.trim() ?? "";
      const brutto = parseGermanNumber(parts[9]?.trim() ?? "0");
      if (itemId) ustMap.set(itemId, { brutto });
    } else if (type === "Bonpos") {
      const timestamp = parts[4]?.trim() ?? "";
      const tableId = parts[6]?.trim() ?? "";
      const itemId = parts[7]?.trim() ?? "";
      const price = parseGermanNumber(parts[23]?.trim() ?? "0");
      if (!tableId) continue;
      const existing = tableItems.get(tableId) ?? [];
      existing.push({ timestamp, itemId, price });
      tableItems.set(tableId, existing);
      if (!tableOpenedAt.has(tableId)) tableOpenedAt.set(tableId, timestamp);
    }
  }

  const result: OffeneRechnung[] = [];

  for (const [tableId, items] of tableItems.entries()) {
    if (paidTables.has(tableId)) continue;
    if (items.length === 0) continue;

    const brutto = items.reduce((sum, item) => sum + (ustMap.get(item.itemId)?.brutto ?? item.price), 0);
    if (brutto <= 0) continue;

    result.push({
      tableId,
      openedAt: tableOpenedAt.get(tableId) ?? items[0]!.timestamp,
      brutto,
      itemCount: items.length,
    });
  }

  result.sort((a, b) => a.openedAt.localeCompare(b.openedAt));

  return result;
}

export function parseRechnungen(): Rechnung[] {
  const lines = readLines();

  interface BonkopfRaw {
    bonNr: string;
    timestamp: string;
    tableId: string;
    openedAt: string;
  }

  interface UstRaw {
    vatGroup: number;
    brutto: number;
    netto: number;
    ust: number;
  }

  // key = ISO timestamp + "|" + tableId
  const bonkopfMap = new Map<string, BonkopfRaw>();
  const ustMap = new Map<string, UstRaw[]>();
  const paymentMap = new Map<string, string>(); // key → paymentType

  for (const line of lines) {
    const parts = line.split("\t");
    const type = parts[2]?.trim();

    if (type === "Bonkopf") {
      const isoTs = parts[4]?.trim() ?? "";
      const tableId = parts[6]?.trim() ?? "";
      const bonNr = parts[7]?.trim() ?? "";
      const openedAt = parts[13]?.trim() ?? "";
      const key = `${isoTs}|${tableId}`;
      bonkopfMap.set(key, { bonNr, timestamp: isoTs, tableId, openedAt });

    } else if (type === "Bonkopf_USt") {
      const isoTs = parts[4]?.trim() ?? "";
      const tableId = parts[6]?.trim() ?? "";
      const vatGroup = parseInt(parts[7]?.trim() ?? "0", 10) || 0;
      const brutto = parseGermanNumber(parts[8]?.trim() ?? "0");
      const netto = parseGermanNumber(parts[9]?.trim() ?? "0");
      const ust = parseGermanNumber(parts[10]?.trim() ?? "0");
      const key = `${isoTs}|${tableId}`;
      const existing = ustMap.get(key) ?? [];
      existing.push({ vatGroup, brutto, netto, ust });
      ustMap.set(key, existing);

    } else if (type === "Payment") {
      const germanDate = parts[1]?.trim() ?? "";
      const paymentType = parts[4]?.trim() ?? "";
      const tableId = parts[5]?.trim() ?? "";
      const fakeISO = parseDanaToFakeISO(germanDate);
      const key = `${fakeISO}|${tableId}`;
      paymentMap.set(key, paymentType);
    }
  }

  const rechnungen: Rechnung[] = [];

  for (const [key, bk] of bonkopfMap.entries()) {
    const ustEntries = ustMap.get(key) ?? [];
    const paymentType = paymentMap.get(key) ?? "bar";

    let brutto19 = 0, netto19 = 0, vat19 = 0;
    let brutto7 = 0, netto7 = 0, vat7 = 0;
    let bruttoSteuerFrei = 0;
    let totalBrutto = 0;

    for (const u of ustEntries) {
      totalBrutto += u.brutto;
      if (u.vatGroup === 1) {
        brutto19 += u.brutto; netto19 += u.netto; vat19 += u.ust;
      } else if (u.vatGroup === 2) {
        brutto7 += u.brutto; netto7 += u.netto; vat7 += u.ust;
      } else {
        bruttoSteuerFrei += u.brutto;
      }
    }

    rechnungen.push({
      bonNr: bk.bonNr,
      timestamp: bk.timestamp,
      tableId: bk.tableId,
      openedAt: bk.openedAt,
      paymentType,
      brutto: totalBrutto,
      brutto19,
      netto19,
      vat19,
      brutto7,
      netto7,
      vat7,
      bruttoSteuerFrei,
    });
  }

  // Sort newest first
  rechnungen.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  return rechnungen;
}

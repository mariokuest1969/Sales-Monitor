import fs from "fs";
import path from "path";
import { getDropboxCachePath, getDropboxSourcePath } from "./dropboxSync";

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

function readLines(): string[] {
  const filePath = getFilePath();
  if (!fs.existsSync(filePath)) return [];
  const content = fs.readFileSync(filePath, "utf-8");
  return content.split("\n").filter((l) => l.trim().length > 0);
}

export function getUmsatzStatus(): UmsatzStatus {
  const filePath = getFilePath();
  // Show the Dropbox source path in the UI when Dropbox sync is active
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
      } else if (parts[1] === "title2") {
        // title2 is the legal suffix (e.g. "UG (haftungsbeschränkt)") — omit from display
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

      bonposList.push({ bonId, timestamp, tableId, itemId, itemName, quantity, price, vatGroup, category });
    }
  }

  const result: Bonpos[] = bonposList
    .slice(-limit)
    .reverse()
    .map((b) => {
      const ust = ustMap.get(b.itemId);
      return {
        bonId: b.bonId,
        timestamp: b.timestamp,
        tableId: b.tableId,
        itemName: b.itemName,
        quantity: b.quantity,
        price: b.price,
        vatGroup: ust?.vatGroup ?? b.vatGroup,
        brutto: ust?.brutto ?? b.price,
        netto: ust?.netto ?? b.price,
        ust: ust?.ust ?? 0,
        category: b.category,
      };
    });

  return result;
}

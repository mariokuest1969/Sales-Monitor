import fs from "node:fs";
import { berlinBusinessDate, berlinDayBounds, invoiceKey, decisionInvoiceKeys, paymentDecimal } from "@workspace/umsatz-reporting";
import { like } from "drizzle-orm";
import { appSettingsTable, db } from "@workspace/db";
import { getDropboxCachePath } from "./dropboxSync";
import { getUmsatzStatus, parseBonpos, parseOffeneRechnungen, parseRechnungen, parseUmsatzSummary } from "./journalParser";
import { readCardReconciliation } from "./cardReconciliation";
import { fetchAllTodayTransactions } from "../routes/sumup";
import { hash, type ArchiveRecord } from "./monthlyArchiveCsv";
import { queueMonthlyRecords } from "./monthlyArchiveStore";

const decimal = (value: number) => {
  if (!Number.isFinite(value)) throw new Error("Non-finite monthly archive amount");
  return value.toFixed(2).replace(".", ",");
};
const dayFromJournal = (value: string): string => {
  const iso = value.match(/\b(\d{4}-\d{2}-\d{2})T/);
  if (iso) return iso[1];
  const local = value.match(/\b(\d{2})\.(\d{2})\.(\d{2})\s+\d{2}:/);
  return local ? `20${local[3]}-${local[2]}-${local[1]}` : "";
};
function record(table: string, day: string, id: string, values: string[]): ArchiveRecord {
  return { month: day.slice(0, 7), table, id: `${day}:${id}`, values: [day, ...values] };
}

/** No feed limit: the monthly ledger must also contain positions beyond the UI's last 500. */
export function collectMonthlyJournalRecords(now = new Date()): ArchiveRecord[] {
  const rows: ArchiveRecord[] = [];
  const filePath = getDropboxCachePath() ?? process.env["JOURNAL_FILE_PATH"] ?? "/home/runner/workspace/rocJournalTemp.txt";
  if (getUmsatzStatus().fileFound) {
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/).filter(line => line.trim());
    const day = lines.map(dayFromJournal).filter(Boolean).sort().at(-1);
    if (day) {
      const occurrences = new Map<string, number>();
      for (const line of lines) {
        const lineDay = dayFromJournal(line) || day;
        const digest = hash(line);
        const count = (occurrences.get(digest) ?? 0) + 1;
        occurrences.set(digest, count);
        rows.push(record("journal", lineDay, `${digest}:${count}`, [line.split("\t")[2]?.trim() ?? "", line]));
      }
      const summary = parseUmsatzSummary();
      rows.push(record("tageswerte", day, "summary", [
        summary.restaurant, ...[summary.brutto19, summary.brutto7, summary.netto19, summary.netto7,
          summary.vat19, summary.vat7, summary.umsatzfrei, summary.cash, summary.offene].map(decimal),
        String(summary.countOfBill), String(summary.countOfGuests), decimal(summary.averageStayMin),
      ]));
      rows.push(record("gutscheine", day, "summary", [
        paymentDecimal(summary.voucherSales), paymentDecimal(summary.voucherRedemptions),
        decimal(summary.umsatzfrei),
        summary.voucherSales == null || summary.voucherRedemptions == null
          ? "Aufteilung nicht verfügbar; Einzelbuchungen erklären Kassensaldo nicht vollständig"
          : "Mit Kassensaldo abgeglichen",
        "Nur zur Information; keine zusätzliche Gutscheinverrechnung in der Gesamtsumme. Momentaufnahme; neueste Version je Tag verwenden.",
      ]));
      const positionCounts = new Map<string, number>();
      for (const item of parseBonpos(Number.MAX_SAFE_INTEGER)) {
        const itemDay = dayFromJournal(item.timestamp) || day;
        const identity = hash(JSON.stringify([item.bonId, item.timestamp, item.tableId, item.itemName, item.storno]));
        const count = (positionCounts.get(identity) ?? 0) + 1;
        positionCounts.set(identity, count);
        rows.push(record("bonpositionen", itemDay, `${identity}:${count}`, [
          item.timestamp, item.bonId, item.tableId, item.itemName, item.category, String(item.quantity),
          String(item.vatGroup), decimal(item.brutto), decimal(item.netto), decimal(item.ust), item.storno ? "Ja" : "Nein",
        ]));
      }
      for (const receipt of parseRechnungen()) {
        const receiptDay = dayFromJournal(receipt.timestamp) || day;
        rows.push(record("rechnungen", receiptDay, invoiceKey(receipt), [
          receipt.timestamp, receipt.bonNr, receipt.tableId, receipt.openedAt, receipt.paymentType,
          ...[receipt.brutto19, receipt.netto19, receipt.vat19, receipt.brutto7, receipt.netto7, receipt.vat7,
            receipt.bruttoSteuerFrei, receipt.brutto].map(decimal),
        ]));
      }
      for (const open of parseOffeneRechnungen()) {
        rows.push(record("offene_rechnungen", day, `${open.tableId}:${open.openedAt}`, [
          open.tableId, open.openedAt, String(open.itemCount), decimal(open.brutto), "Momentaufnahme; kein gebuchter Umsatz",
        ]));
      }
    }
  }
  const guestFile = process.env["GUESTS_LOG_FILE"] ?? "/home/runner/workspace/guests_log.csv";
  if (fs.existsSync(guestFile)) {
    const counts = new Map<string, number>();
    for (const line of fs.readFileSync(guestFile, "utf8").split(/\r?\n/).slice(1).filter(Boolean)) {
      const day = line.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
      if (!day) continue;
      const digest = hash(line);
      const count = (counts.get(digest) ?? 0) + 1;
      counts.set(digest, count);
      rows.push(record("gaeste", day, `${digest}:${count}`, [line]));
    }
  }
  return rows;
}

export async function captureMonthlyJournal(now = new Date()): Promise<void> {
  await queueMonthlyRecords(collectMonthlyJournalRecords(now), now.toISOString());
}

let backfilledMonth = "";

export async function captureMonthlyPayments(now = new Date()): Promise<void> {
  const day = berlinBusinessDate(now);
  const month = day.slice(0, 7);
  const monthStart = berlinDayBounds(new Date(`${month}-01T12:00:00Z`)).start;
  const yesterday = berlinDayBounds(new Date(now.getTime() - 24 * 60 * 60_000)).start;
  const range = {
    start: backfilledMonth === month ? yesterday : new Date(monthStart.getTime() - 24 * 60 * 60_000),
    end: berlinDayBounds(now).end,
  };
  const paymentsPromise = fetchAllTodayTransactions(range);
  // The two sources are independent: failure to read decisions must not discard payment history.
  const outcomes = await Promise.allSettled([
    (async () => {
      const payments = await paymentsPromise;
      const rows = payments.map(tx => record("kartenzahlungen", berlinBusinessDate(tx.timestamp), tx.id, [
        tx.timestamp, tx.id, tx.transaction_code, tx.payment_type, tx.status, tx.currency, decimal(tx.amount),
      ]));
      await queueMonthlyRecords(rows, now.toISOString());
      backfilledMonth = month;
    })(),
    (async () => {
      const receipts = parseRechnungen();
      const payments = await paymentsPromise;
      // Read retained business days too, so a late-night decision is not lost at midnight.
      const settings = await db.select({ key: appSettingsTable.key }).from(appSettingsTable)
        .where(like(appSettingsTable.key, "card_reconciliation:%"));
      const days = [...new Set([day, ...settings.map(item => item.key.slice("card_reconciliation:".length))])];
      for (const businessDay of days) {
        const state = await readCardReconciliation(businessDay);
        // A full immutable snapshot per revision preserves exclusions and deleted assignments.
        const decisions = state.decisions.length ? state.decisions : [{ transactionId: "", invoiceKey: "" }];
        const rows: ArchiveRecord[] = [];
        for (const decision of decisions) {
          const id = `${state.revision}:${decision.transactionId || "empty"}`;
          const keys = decisionInvoiceKeys(decision);
          rows.push(record("zuordnungen", businessDay, id, [
            String(state.revision), decision.transactionId,
            !decision.transactionId ? "Leerer Abgleich" : !keys.length ? "Nicht zuordnen" : "Manuell zugeordnet",
            keys.length > 1 ? JSON.stringify(keys) : keys[0] ?? "",
          ]));
          const selected = keys.map(key => receipts.find(item => invoiceKey(item) === key));
          const complete = keys.length > 0 && selected.every(item => item !== undefined);
          const payment = payments.find(item => item.id === decision.transactionId);
          if (complete && payment) {
            const matched = selected.filter(item => item !== undefined);
            const invoiceAmount = matched.reduce((sum, receipt) => sum + Math.round(receipt.brutto * 100), 0);
            const difference = Math.round(payment.amount * 100) - invoiceAmount;
            rows.push(record("kartenabgleich", businessDay, id, [
              String(state.revision), decision.transactionId, matched.map(receipt => receipt.bonNr).join(" + "), matched.map(receipt => receipt.tableId).join(" + "),
              decimal(payment.amount), decimal(invoiceAmount / 100),
              difference >= 0 ? decimal(difference / 100) : "",
              difference < 0 ? decimal(-difference / 100) : "",
            ]));
          }
        }
        await queueMonthlyRecords(rows, now.toISOString());
      }
    })(),
  ]);
  const failed = outcomes.find(result => result.status === "rejected");
  if (failed?.status === "rejected") throw failed.reason;
}

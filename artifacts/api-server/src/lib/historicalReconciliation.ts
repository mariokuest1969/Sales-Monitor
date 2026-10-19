import path from "node:path";
import { berlinBusinessDate, berlinDayBounds, invoiceKey } from "@workspace/umsatz-reporting";
import type { CardReconciliation, CardReconciliationDay, HistoricalCardInvoice, HistoricalCardPayment } from "@workspace/api-zod";
import { readCardReconciliation, ReconciliationError } from "./cardReconciliation";
import { archiveColumns, parseArchiveCsv, type ArchiveQueue } from "./monthlyArchiveCsv";
import { readMonthlyArchiveQueue } from "./monthlyArchiveStore";
import { createMonthlyDropboxStorage } from "./monthlyArchiveDropbox";
import { getDropboxSourcePath } from "./dropboxSync";
import { fetchAllTodayTransactions } from "../routes/sumup";

export function validateHistoricalDay(day: string, today = berlinBusinessDate()): void {
  const date = new Date(`${day}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(date.getTime())
    || date.toISOString().slice(0, 10) !== day || day >= today) {
    throw new ReconciliationError(400, "Bitte einen gültigen vergangenen Berliner Geschäftstag wählen.");
  }
}

/** The archive is append-only. Select the latest version per identity, never sum versions. */
export function archivedDayInvoices(day: string, text: string | null, queue: ArchiveQueue): HistoricalCardInvoice[] {
  const latest = new Map<string, { values: string[]; version: string }>();
  if (text !== null) {
    const rows = parseArchiveCsv(text);
    const header = ["Erfasst am (UTC)", "Datensatz-ID", "Versions-ID", ...archiveColumns.rechnungen];
    if (JSON.stringify(rows[0]) !== JSON.stringify(header) || rows.some(row => row.length !== header.length)) {
      throw new Error("Historical invoice archive schema differs");
    }
    for (const row of rows.slice(1)) {
      if (row[3] === day) {
        // Only persisted CSV values are spreadsheet-escaped; pending values are raw.
        const values = row.slice(3).map(value => /^'\s*[=+@\-\t\r]/.test(value) ? value.slice(1) : value);
        latest.set(row[1], { values, version: row[2] });
      }
    }
  }
  // Pending events include newer revisions not yet uploaded. Only the queue's latest
  // version is usable; an unreadable queue must not silently fall back to older data.
  for (const event of queue.pending) {
    if (event.table === "rechnungen" && event.values[0] === day
      && queue.latest[`rechnungen:${event.id}`]?.version === event.version) {
      latest.set(event.id, { values: event.values, version: event.version });
    }
  }
  for (const [key, expected] of Object.entries(queue.latest)) {
    if (key.startsWith(`rechnungen:${day}:`) && latest.get(key.slice("rechnungen:".length))?.version !== expected.version) {
      throw new Error("Historical archive changed during read or a retained invoice version is missing; retry");
    }
  }
  return [...latest.entries()].map(([id, { values }]) => {
    if (values.length !== archiveColumns.rechnungen.length) throw new Error("Invalid archived invoice");
    const [businessDay, timestamp, bonNr, tableId, , paymentType] = values;
    const brutto = Number(values[13].replace(",", "."));
    const invoice = { timestamp, bonNr, tableId, paymentType, brutto };
    if (businessDay !== day || timestamp.slice(0, 10) !== day || !Number.isFinite(brutto)
      || values[13].trim() === "" || id !== `${day}:${invoiceKey(invoice)}`) {
      throw new Error("Historical invoice identity or amount differs");
    }
    return invoice;
  });
}

export interface HistoricalSources {
  decisions(day: string): Promise<CardReconciliation>;
  invoices(day: string): Promise<HistoricalCardInvoice[]>;
  payments(day: string): Promise<HistoricalCardPayment[]>;
}

const sources: HistoricalSources = {
  decisions: readCardReconciliation,
  async invoices(day) {
    const source = getDropboxSourcePath();
    if (!source) throw new Error("Dropbox archive path is not configured");
    const storage = await createMonthlyDropboxStorage();
    const file = path.posix.join(path.posix.dirname(source), "Monatsarchiv", day.slice(0, 7), "rechnungen_v1.csv");
    const archive = await storage.read(file);
    // Read the queue AFTER Dropbox: an older pending snapshot must never overwrite
    // a newer version that was uploaded while this request was running.
    const queue = await readMonthlyArchiveQueue(day.slice(0, 7));
    return archivedDayInvoices(day, archive?.text ?? null, queue);
  },
  async payments(day) {
    const range = berlinDayBounds(new Date(`${day}T12:00:00Z`));
    return (await fetchAllTodayTransactions(range, true)).map(tx => ({
      id: tx.id, timestamp: tx.timestamp, status: tx.status, currency: tx.currency,
      amount: tx.amount, paymentType: tx.payment_type,
    }));
  },
};

export async function readHistoricalReconciliation(
  businessDate: string, reads: HistoricalSources = sources,
): Promise<CardReconciliationDay> {
  validateHistoricalDay(businessDate);
  // Financial decisions fail closed; unlike an unavailable external source this is fatal.
  const reconciliation = await reads.decisions(businessDate);
  if (reconciliation.businessDate !== businessDate) throw new Error("Historical decision date mismatch");
  const [invoices, payments] = await Promise.allSettled([
    reads.invoices(businessDate).then(rows => {
      if (rows.some(row => row.timestamp.slice(0, 10) !== businessDate)) throw new Error("Invoice source day mismatch");
      return rows;
    }),
    reads.payments(businessDate).then(rows => {
      if (rows.some(row => berlinBusinessDate(row.timestamp) !== businessDate)) throw new Error("Payment source day mismatch");
      return rows;
    }),
  ]);
  return {
    businessDate, readOnly: true, reconciliation,
    invoices: invoices.status === "fulfilled" ? invoices.value : [],
    payments: payments.status === "fulfilled" ? payments.value : [],
    invoiceSource: invoices.status === "rejected"
      ? { status: "unavailable", message: "Rechnungsarchiv nicht lesbar oder nicht erreichbar. Keine aktuellen Rechnungen eingesetzt." }
      : invoices.value.length
        ? { status: "available", message: "Rechnungen aus Monatsarchiv und noch ausstehenden Archiv-Einträgen, jeweils letzte erfasste Version. Erfasst nur ab Aktivierung tatsächlich gelesene Rechnungen; Vollständigkeit nicht garantiert." }
        : { status: "missing", message: "Für diesen Tag sind keine Rechnungen im Monatsarchiv erfasst. Das ist kein Nachweis für einen umsatzfreien Tag." },
    paymentSource: payments.status === "rejected"
      ? { status: "unavailable", message: "SumUp-Zahlungen für diesen Tag nicht verfügbar. Verbindung prüfen und erneut laden." }
      : { status: "available", message: "Erfolgreiche SumUp-Zahlungen innerhalb des gewählten Berliner Kalendertags (00:00 bis 00:00)." },
  };
}

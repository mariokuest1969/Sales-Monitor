import { invoiceKey, berlinBusinessDate, isEligibleCardPayment } from "./cardIdentity";
export { invoiceKey } from "./cardIdentity";

export interface CardPayment {
  id: string;
  amount: number;
  currency: string;
  status: string;
  timestamp: string;
  paymentType?: string | null;
}

export interface CardInvoice {
  bonNr: string;
  tableId: string;
  timestamp: string;
  paymentType: string;
  brutto: number;
}

const cents = (amount: number): number => Math.round(amount * 100);
const berlinParts = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Berlin",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

// The journal's apparent ISO suffix is incorrect: its clock is Berlin local time.
function localClock(timestamp: string, source: "journal" | "sumup"): number {
  let value = timestamp;
  if (source === "sumup") {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return NaN;
    value = berlinParts.format(date).replace(" ", "T");
  }
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  if (!parts) return NaN;
  return Date.UTC(+parts[1], +parts[2] - 1, +parts[3], +parts[4], +parts[5], +parts[6]);
}

export function formatCardTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", timeStyle: "medium" }).format(date)
    : "--:--:--";
}

/** Suggestions are one-to-one and deliberately leave competing candidates unresolved. */
export function reconcileCards<T extends CardPayment, R extends CardInvoice>(
  payments: T[],
  invoices: R[],
  overrides: Record<string, string> = {},
) {
  const availableInvoices = invoices.filter(r => r.bonNr.trim() && Number.isFinite(r.brutto) && r.brutto > 0);
  const byKey = new Map(availableInvoices.map(r => [invoiceKey(r), r]));
  const assigned = new Map<string, R>();
  const used = new Set<string>();
  const eligible = isEligibleCardPayment;

  for (const tx of payments) {
    const key = overrides[tx.id];
    if (!key || !eligible(tx) || used.has(key)) continue;
    const invoice = byKey.get(key);
    if (invoice && invoice.timestamp.slice(0, 10) === berlinBusinessDate(tx.timestamp)) {
      assigned.set(tx.id, invoice);
      used.add(key);
    }
  }

  const candidates = new Map<string, R[]>();
  const claims = new Map<string, number>();
  for (const tx of payments) {
    if (!eligible(tx) || Object.hasOwn(overrides, tx.id)) continue;
    const txTime = localClock(tx.timestamp, "sumup");
    const options = availableInvoices.filter(invoice => {
      if (used.has(invoiceKey(invoice)) || !/karte|card|\bec\b|kredit|debit|sumup|visa|master|maestro/i.test(invoice.paymentType)) return false;
      const receiptTime = localClock(invoice.timestamp, "journal");
      return Number.isFinite(txTime) && Number.isFinite(receiptTime)
        && Math.floor(txTime / 86_400_000) === Math.floor(receiptTime / 86_400_000)
        && Math.abs(txTime - receiptTime) <= 10 * 60_000
        && cents(tx.amount) >= cents(invoice.brutto);
    });
    candidates.set(tx.id, options);
    for (const option of options) {
      const key = invoiceKey(option);
      claims.set(key, (claims.get(key) ?? 0) + 1);
    }
  }
  for (const tx of payments) {
    const options = candidates.get(tx.id) ?? [];
    if (options.length === 1 && claims.get(invoiceKey(options[0])) === 1) {
      assigned.set(tx.id, options[0]);
    }
  }

  const rows = [...payments]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .map(tx => {
      const invoice = assigned.get(tx.id) ?? null;
      const difference = invoice ? cents(tx.amount) - cents(invoice.brutto) : null;
      const hasDecision = Object.hasOwn(overrides, tx.id);
      const assignment = invoice
        ? hasDecision ? "Manuell" : "Automatischer Vorschlag"
        : hasDecision
          ? overrides[tx.id] === "" ? "Ausgeschlossen" : "Gespeicherte Rechnung nicht verfügbar"
          : "Nicht zugeordnet";
      return {
        tx, invoice, difference: difference === null ? null : difference / 100,
        tip: difference !== null && difference >= 0 ? difference / 100 : null,
        automatic: invoice !== null && !hasDecision,
        ambiguous: !invoice && (candidates.get(tx.id)?.length ?? 0) > 0,
        assignment,
      };
    });
  const matched = rows.filter(row => row.invoice !== null);
  return {
    rows,
    invoiceTotal: matched.reduce((sum, row) => sum + cents(row.invoice!.brutto), 0) / 100,
    matchedPaymentTotal: matched.reduce((sum, row) => sum + cents(row.tx.amount), 0) / 100,
    tipTotal: matched.reduce((sum, row) => sum + cents(row.tip ?? 0), 0) / 100,
    shortfallTotal: matched.reduce((sum, row) => sum + Math.min(0, cents(row.difference ?? 0)), 0) / 100,
    unmatchedCount: rows.length - matched.length,
    unmatchedTotal: rows.filter(row => !row.invoice).reduce((sum, row) => sum + cents(row.tx.amount), 0) / 100,
  };
}

/** Shared by the dashboard downloads and the unattended daily archive. */
export function cardReconciliationCsvRows(
  reconciliation: ReturnType<typeof reconcileCards>,
): string[][] {
  const euro = (value: number | null) => value === null ? "" : value.toFixed(2).replace(".", ",");
  const rows: string[][] = [["Zeit (Berlin)", "Zahlungsart", "Status", "Kartenbetrag (EUR)", "Rechnung", "Tisch", "Rechnungsbetrag (EUR)", "Trinkgeld (EUR)", "Zuordnung", "Fehlbetrag (EUR)"]];
  for (const { tx, invoice, tip, assignment, difference } of reconciliation.rows) {
    rows.push([formatCardTime(tx.timestamp), tx.paymentType ?? "Karte", tx.status, euro(tx.amount),
      invoice?.bonNr ?? "", invoice?.tableId ?? "", euro(invoice?.brutto ?? null), euro(tip),
      assignment, euro(difference !== null && difference < 0 ? difference : null)]);
  }
  const total = reconciliation.rows.reduce((sum, { tx }) => sum + cents(tx.amount), 0) / 100;
  rows.push(["", "", "Gesamt", euro(total), "", "", euro(reconciliation.invoiceTotal),
    euro(reconciliation.tipTotal), "Nur zugeordnete Rechnungen / Trinkgeld", euro(reconciliation.shortfallTotal)]);
  rows.push(["", "", "Nicht zugeordnet", euro(reconciliation.unmatchedTotal), "", "", "", "", `${reconciliation.unmatchedCount} Zahlungen`, ""]);
  return rows;
}

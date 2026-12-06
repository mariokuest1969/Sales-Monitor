import { invoiceKey, berlinBusinessDate, isEligibleCardPayment } from "./cardIdentity";
export { invoiceKey } from "./cardIdentity";
export const CARD_SUGGESTION_WINDOW_MINUTES = 5;

/** Reads new multi-invoice decisions and existing saved single-invoice decisions. */
export function decisionInvoiceKeys(decision: { invoiceKey?: string | null; invoiceKeys?: string[] | null }): string[] {
  return decision.invoiceKeys ?? (decision.invoiceKey ? [decision.invoiceKey] : []);
}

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
  overrides: Record<string, string | string[]> = {},
) {
  const availableInvoices = invoices.filter(r => r.bonNr.trim() && Number.isFinite(r.brutto) && r.brutto > 0);
  const byKey = new Map(availableInvoices.map(r => [invoiceKey(r), r]));
  const assigned = new Map<string, R[]>();
  const used = new Set<string>();
  const eligible = isEligibleCardPayment;

  for (const tx of payments) {
    const value = overrides[tx.id];
    const keys = Array.isArray(value) ? value : value ? [value] : [];
    if (!keys.length || !eligible(tx)) continue;
    const selected = keys.map(key => byKey.get(key));
    const complete = new Set(keys).size === keys.length && !keys.some(key => used.has(key))
      && selected.every(invoice => invoice && invoice.timestamp.slice(0, 10) === berlinBusinessDate(tx.timestamp));
    // Reserve even an incomplete saved group; never silently match its remaining invoices elsewhere.
    keys.forEach(key => used.add(key));
    if (complete) assigned.set(tx.id, selected as R[]);
  }

  const candidates = new Map<string, R[]>();
  const claims = new Map<string, number>();
  for (const tx of payments) {
    if (!eligible(tx) || Object.hasOwn(overrides, tx.id)) continue;
    const txTime = localClock(tx.timestamp, "sumup");
    const options = availableInvoices.filter(invoice => {
      // This POS also marks card-settled receipts as "bar". Its payment label
      // cannot reliably exclude a receipt from a time-based suggestion.
      if (used.has(invoiceKey(invoice))) return false;
      const receiptTime = localClock(invoice.timestamp, "journal");
      return Number.isFinite(txTime) && Number.isFinite(receiptTime)
        && Math.floor(txTime / 86_400_000) === Math.floor(receiptTime / 86_400_000)
        && Math.abs(txTime - receiptTime) <= CARD_SUGGESTION_WINDOW_MINUTES * 60_000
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
      assigned.set(tx.id, [options[0]]);
    }
  }

  const rows = [...payments]
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .map(tx => {
      const invoices = assigned.get(tx.id) ?? [];
      const invoice = invoices[0] ?? null;
      const invoiceAmount = invoices.length ? invoices.reduce((sum, item) => sum + cents(item.brutto), 0) / 100 : null;
      const difference = invoiceAmount !== null ? cents(tx.amount) - cents(invoiceAmount) : null;
      const hasDecision = Object.hasOwn(overrides, tx.id);
      const assignment = invoice
        ? hasDecision ? "Manuell" : "Automatischer Vorschlag"
        : hasDecision
          ? (Array.isArray(overrides[tx.id]) ? overrides[tx.id].length === 0 : overrides[tx.id] === "") ? "Ausgeschlossen" : "Gespeicherte Rechnung nicht verfügbar"
          : "Nicht zugeordnet";
      return {
        tx, invoice, invoices, invoiceAmount, difference: difference === null ? null : difference / 100,
        tip: difference !== null && difference >= 0 ? difference / 100 : null,
        automatic: invoice !== null && !hasDecision,
        ambiguous: !invoice && (candidates.get(tx.id)?.length ?? 0) > 0,
        candidateInvoices: [...(candidates.get(tx.id) ?? [])].sort((a, b) =>
          Math.abs(localClock(tx.timestamp, "sumup") - localClock(a.timestamp, "journal"))
          - Math.abs(localClock(tx.timestamp, "sumup") - localClock(b.timestamp, "journal"))),
        timeGapSeconds: invoice
          ? Math.round(Math.abs(localClock(tx.timestamp, "sumup") - localClock(invoice.timestamp, "journal")) / 1000)
          : null,
        assignment,
      };
    });
  const matched = rows.filter(row => row.invoice !== null);
  return {
    rows,
    invoiceTotal: matched.reduce((sum, row) => sum + cents(row.invoiceAmount!), 0) / 100,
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
  for (const { tx, invoices, invoiceAmount, tip, assignment, difference } of reconciliation.rows) {
    rows.push([formatCardTime(tx.timestamp), tx.paymentType ?? "Karte", tx.status, euro(tx.amount),
      invoices.map(invoice => invoice.bonNr).join(" + "), invoices.map(invoice => invoice.tableId).join(" + "), euro(invoiceAmount), euro(tip),
      assignment, euro(difference !== null && difference < 0 ? difference : null)]);
  }
  const total = reconciliation.rows.reduce((sum, { tx }) => sum + cents(tx.amount), 0) / 100;
  rows.push(["", "", "Gesamt", euro(total), "", "", euro(reconciliation.invoiceTotal),
    euro(reconciliation.tipTotal), "Nur zugeordnete Rechnungen / Trinkgeld", euro(reconciliation.shortfallTotal)]);
  rows.push(["", "", "Nicht zugeordnet", euro(reconciliation.unmatchedTotal), "", "", "", "", `${reconciliation.unmatchedCount} Zahlungen`, ""]);
  return rows;
}

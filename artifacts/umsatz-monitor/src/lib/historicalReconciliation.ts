import type { CardReconciliationDay } from "@workspace/api-client-react";
import { invoiceKey, isEligibleCardPayment, berlinBusinessDate, decisionInvoiceKeys } from "@workspace/umsatz-reporting";

/** Include decisions with missing payments too; absence must never erase a saved decision. */
export function historicalCardRows(day: CardReconciliationDay) {
  const decisions = new Map(day.reconciliation.decisions.map(decision => [decision.transactionId, decision]));
  const payments = new Map(day.payments.map(payment => [payment.id, payment]));
  const invoices = new Map(day.invoices.map(invoice => [invoiceKey(invoice), invoice]));
  const ids = new Set([...decisions.keys(), ...payments.keys()]);
  return [...ids].map(id => {
    const decision = decisions.get(id);
    const payment = payments.get(id);
    const keys = decision ? decisionInvoiceKeys(decision) : [];
    const selected = keys.map(key => invoices.get(key));
    const complete = keys.length > 0 && new Set(keys).size === keys.length
      && selected.every(invoice => invoice && invoice.timestamp.slice(0, 10) === day.businessDate && invoice.brutto > 0);
    const matchedInvoices = selected.filter(invoice => invoice !== undefined);
    const invoice = matchedInvoices[0];
    const invoiceAmount = complete ? matchedInvoices.reduce((sum, item) => sum + Math.round(item.brutto * 100), 0) / 100 : null;
    const eligible = payment && isEligibleCardPayment(payment)
      && berlinBusinessDate(payment.timestamp) === day.businessDate
      && invoiceAmount !== null;
    const difference = eligible ? (Math.round(payment.amount * 100) - Math.round(invoiceAmount * 100)) / 100 : null;
    return {
      id, decision, payment, invoice, invoices: matchedInvoices, invoiceAmount, difference,
      tip: difference !== null && difference >= 0 ? difference : null,
      assignment: !decision ? "Keine gespeicherte Entscheidung"
        : !keys.length ? "Nicht zuordnen (gespeichert)"
          : complete ? "Manuell zugeordnet (gespeichert)" : "Gespeicherte Rechnung nicht verfügbar",
    };
  });
}

export function historicalCardCsvRows(day: CardReconciliationDay): string[][] {
  const money = (amount: number | null | undefined) => amount == null ? "" : amount.toFixed(2).replace(".", ",");
  return [
    ["Geschäftstag (Europe/Berlin)", day.businessDate],
    ["Ansicht", "Schreibgeschützt; nur gespeicherte Entscheidungen, keine automatischen Vorschläge"],
    ["Abgleichrevision", String(day.reconciliation.revision)],
    ["Rechnungsquelle", day.invoiceSource.status, day.invoiceSource.message],
    ["Zahlungsquelle", day.paymentSource.status, day.paymentSource.message],
    ["Hinweis", "Fehlende Quellen/Beträge sind keine Nullwerte. Trinkgeld nur mit passender Zahlung und Rechnung; keine Aussage zur Vollständigkeit des Tages."],
    [],
    ["Geschäftstag", "Transaktions-ID", "Zeit (UTC)", "Zahlungsart", "Status", "Währung", "Kartenbetrag",
      "Entscheidung", "Rechnungsschlüssel", "Rechnung", "Tisch", "Abschlusszeit (Berlin)", "Rechnungsbetrag", "Trinkgeld", "Fehlbetrag", "Zahlungsdaten"],
    ...historicalCardRows(day).map(row => [
      day.businessDate, row.id, row.payment?.timestamp ?? "", row.payment?.paymentType ?? "",
      row.payment?.status ?? "", row.payment?.currency ?? "", money(row.payment?.amount),
      row.assignment, row.decision ? JSON.stringify(decisionInvoiceKeys(row.decision)) : "",
      row.invoices.map(invoice => invoice.bonNr).join(" + "), row.invoices.map(invoice => invoice.tableId).join(" + "),
      row.invoices.map(invoice => invoice.timestamp).join(" + "), money(row.invoiceAmount), money(row.tip),
      money(row.difference !== null && row.difference < 0 ? row.difference : null),
      row.payment ? "Verfügbar" : "Gespeicherte Zahlung nicht verfügbar",
    ]),
    [],
    ["Archivierte Rechnungen des Tages (auch ohne Zuordnung)"],
    ["Rechnung", "Tisch", "Abschlusszeit (Berlin)", "Zahlungsart", "Rechnungsbetrag", "Rechnungsschlüssel"],
    ...day.invoices.map(invoice => [invoice.bonNr, invoice.tableId, invoice.timestamp, invoice.paymentType,
      money(invoice.brutto), invoiceKey(invoice)]),
  ];
}

/** CSV text fields must not execute as spreadsheet formulas. */
export function historicalCardCsv(day: CardReconciliationDay): string {
  return "\uFEFF" + historicalCardCsvRows(day).map(row => row.map(cell => {
    const safe = /^\s*[=+@\-\t\r]/.test(cell) && !/^-?\d+(?:[,.]\d+)?$/.test(cell) ? `'${cell}` : cell;
    return `"${safe.replace(/"/g, '""')}"`;
  }).join(";")).join("\r\n");
}

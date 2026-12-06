export interface PaymentSummary {
  cash: number;
  offene: number;
  umsatzfrei: number;
  voucherSales?: number | null;
  voucherRedemptions?: number | null;
}

/** The control total uses the same components in the dashboard and all exports. */
export function paymentStatusTotal(summary: PaymentSummary | undefined, cardAmount: number | null): number | null {
  if (!summary || cardAmount === null
    || ![summary.cash, summary.offene, summary.voucherSales, summary.voucherRedemptions, cardAmount].every(Number.isFinite)) return null;
  const cash = Math.max(0, summary.cash - cardAmount);
  return [cash, cardAmount, summary.offene, summary.voucherSales!, -summary.voucherRedemptions!]
    .reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}

export const paymentDecimal = (value: number | null | undefined): string =>
  value != null && Number.isFinite(value) ? value.toFixed(2).replace(".", ",") : "Nicht verfügbar";

export function voucherCsvRows(summary: PaymentSummary | undefined): string[][] {
  return [
    ["Gutscheine verkauft (Artikel 9002)", paymentDecimal(summary?.voucherSales), "Wird addiert"],
    ["Gutscheine eingelöst (Artikel 9003)", paymentDecimal(summary?.voucherRedemptions), "Wird abgezogen"],
  ];
}

export function paymentStatusCsvRows(summary: PaymentSummary | undefined, cardAmount: number | null): string[][] {
  const cash = summary && cardAmount !== null ? Math.max(0, summary.cash - cardAmount) : null;
  return [
    ["Zahlungsstatus", "Betrag (EUR)", "Hinweis"],
    ["Barzahlungen (berechnet)", paymentDecimal(cash), "Kasse Bar/Karte abzüglich SumUp"],
    ["Kartenzahlungen (SumUp)", paymentDecimal(cardAmount)],
    ["Offene Rechnungen", paymentDecimal(summary?.offene)],
    ...voucherCsvRows(summary),
    ["Gesamtsumme Zahlungsstatus", paymentDecimal(paymentStatusTotal(summary, cardAmount)),
      "Bar + Karte + offene Rechnungen − eingelöste Gutscheine + verkaufte Gutscheine"],
    ["Kontrollwert Kasse Bar/Karte", paymentDecimal(summary?.cash), "Nicht zusätzlich zur Gesamtsumme addieren"],
  ];
}

interface PaymentSummary {
  cash: number;
  offene: number;
  umsatzfrei: number;
  voucherSales?: number | null;
  voucherRedemptions?: number | null;
}

/** Sum the displayed payment components, not the separate taxable revenue total. */
export function paymentStatusTotal(summary: PaymentSummary | undefined, cardAmount: number | null): number | null {
  if (!summary || cardAmount === null
    || ![summary.cash, summary.offene, summary.voucherSales, summary.voucherRedemptions, cardAmount].every(Number.isFinite)) return null;
  const cash = Math.max(0, summary.cash - cardAmount);
  // Use separate reconciled totals. Do not also add the signed cash-register balance.
  return [cash, cardAmount, summary.offene, summary.voucherSales!, -summary.voucherRedemptions!]
    .reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}

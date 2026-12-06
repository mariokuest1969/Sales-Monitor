interface PaymentSummary {
  cash: number;
  offene: number;
  umsatzfrei: number;
}

/** Sum the displayed payment components, not the separate taxable revenue total. */
export function paymentStatusTotal(summary: PaymentSummary | undefined, cardAmount: number | null): number | null {
  if (!summary || cardAmount === null
    || ![summary.cash, summary.offene, summary.umsatzfrei, cardAmount].every(Number.isFinite)) return null;
  const cash = Math.max(0, summary.cash - cardAmount);
  // The restaurant's voucher balance is signed: sales (article 9002) positive,
  // redemptions negative. Add it ONCE, including when both occur on the same day.
  const vouchers = summary.umsatzfrei;
  return [cash, cardAmount, summary.offene, vouchers]
    .reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}

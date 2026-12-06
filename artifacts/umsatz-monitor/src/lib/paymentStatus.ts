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
  // The restaurant confirmed: negative = redeemed, positive = sold vouchers.
  // Reverse the signed balance to add redemptions and remove voucher sales.
  const vouchers = -summary.umsatzfrei;
  return [cash, cardAmount, summary.offene, vouchers]
    .reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100;
}

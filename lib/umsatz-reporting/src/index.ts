export * from "./cardIdentity";
export * from "./cardReconciliation";
export * from "./paymentStatus";

export interface RevenueAmounts {
  brutto19: number;
  brutto7: number;
  bruttoSteuerFrei: number;
}

export interface RevenueReceipt extends RevenueAmounts {
  timestamp: string;
}

export function revenueShares(amounts: RevenueAmounts) {
  const total = amounts.brutto19 + amounts.brutto7;
  const percent = (amount: number) => total === 0 ? 0 : amount / total * 100;
  return {
    total,
    drinksPercent: percent(amounts.brutto19),
    kitchenPercent: percent(amounts.brutto7),
    voucherPercent: percent(amounts.bruttoSteuerFrei),
  };
}

const periods = [
  { label: "11:00–15:00", start: 11, end: 15 },
  { label: "15:00–17:00", start: 15, end: 17 },
  { label: "17:00–Tagesende", start: 17, end: 24 },
] as const;

export function periodRevenue(receipts: readonly RevenueReceipt[]) {
  const results = periods.map(period => ({
    ...period, brutto19: 0, brutto7: 0, bruttoSteuerFrei: 0,
  }));
  for (const receipt of receipts) {
    // The journal's ISO-like timestamps preserve local cash-register wall time,
    // even when they end in Z. Do not apply a timezone conversion here.
    const match = /T(\d{2}):([0-5]\d):([0-5]\d)/.exec(receipt.timestamp);
    const hour = match ? Number(match[1]) : NaN;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new Error(`Ungültige Rechnungsabschlusszeit: ${receipt.timestamp}`);
    }
    const period = results.find(candidate => hour >= candidate.start && hour < candidate.end);
    if (!period) continue;
    period.brutto19 += receipt.brutto19;
    period.brutto7 += receipt.brutto7;
    period.bruttoSteuerFrei += receipt.bruttoSteuerFrei;
  }
  return results;
}

export function revenueCsvRows(receipts: readonly RevenueReceipt[], daily: RevenueAmounts): string[][] {
  const decimal = (value: number) => value.toFixed(2).replace(".", ",");
  const headers = ["Zeitraum", "Gesamtumsatz Küche + Getränke (EUR)", "Getränke (EUR)", "Getränke (%)", "Küche (EUR)", "Küche (%)", "Gutschein / steuerfrei (EUR)", "Gutschein / steuerfrei (%)"];
  const row = (label: string, amounts: RevenueAmounts) => {
    const shares = revenueShares(amounts);
    return [label, decimal(shares.total), decimal(amounts.brutto19), decimal(shares.drinksPercent),
      decimal(amounts.brutto7), decimal(shares.kitchenPercent),
      decimal(amounts.bruttoSteuerFrei), decimal(shares.voucherPercent)];
  };
  return [
    [],
    ["Umsatzanteile Tagesgesamt"],
    headers,
    row("Tagesgesamt", daily),
    [],
    ["Umsatz nach Rechnungsabschlusszeit"],
    headers,
    ...periodRevenue(receipts).map(period => row(period.label, period)),
    ["Hinweis", "Alle Anteile beziehen sich auf Küche + Getränke. Gutscheine sind separat und nicht im Gesamtumsatz enthalten. Die steuerfreie Kassengruppe kann auch andere 0%-Positionen enthalten; Einlösungen bleiben negativ."],
    ["Zeitbasis", "Lokale Abschlusszeit der Kasse; 15:00 gehört zum zweiten, 17:00 zum dritten Zeitraum. Abschlüsse vor 11:00 sind nur im Tagesgesamt enthalten. Bei Umsatz 0 werden Anteile mit 0,00 ausgewiesen."],
  ];
}

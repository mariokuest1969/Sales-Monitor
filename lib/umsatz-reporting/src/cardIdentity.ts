/** Journal timestamps carry Berlin wall time even when suffixed with Z. */
export interface CardInvoiceIdentity {
  bonNr: string;
  tableId: string;
  timestamp: string;
}

export const invoiceKey = (invoice: CardInvoiceIdentity): string =>
  JSON.stringify([invoice.bonNr, invoice.tableId, invoice.timestamp]);

export function berlinBusinessDate(timestamp: string | Date = new Date()): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

export function isEligibleCardPayment(tx: {
  status: string; currency: string; amount: number; paymentType?: string | null;
}): boolean {
  return tx.status === "SUCCESSFUL" && tx.currency === "EUR"
    && Number.isFinite(tx.amount) && tx.amount > 0
    && !/cash|bar|refund/i.test(tx.paymentType ?? "");
}

/** UTC boundaries for a Berlin calendar day, including 23/25-hour DST days. */
export function berlinDayBounds(now = new Date()): { start: Date; end: Date } {
  const day = berlinBusinessDate(now);
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const boundary = (utc: number) => {
    const noon = new Date(utc + 12 * 3_600_000);
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Berlin", timeZoneName: "shortOffset",
    }).formatToParts(noon);
    const offset = parts.find(part => part.type === "timeZoneName")!.value;
    let result = utc - Number(offset.replace("GMT", "")) * 3_600_000;
    // The offset at noon may differ from midnight on a DST transition.
    const actual = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Berlin", timeZoneName: "shortOffset",
    }).formatToParts(new Date(result)).find(part => part.type === "timeZoneName")!.value;
    result = utc - Number(actual.replace("GMT", "")) * 3_600_000;
    return new Date(result);
  };
  return { start: boundary(midnight), end: boundary(midnight + 86_400_000) };
}

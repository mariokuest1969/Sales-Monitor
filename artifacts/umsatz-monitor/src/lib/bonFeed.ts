/** Filters whole tables using the invoices in the current journal. */
export function filterBonFeed<T extends { tableId: string | number | null | undefined }>(
  positions: T[],
  invoices: { tableId: string | number; bonNr: string }[],
  showWithoutInvoice: boolean,
): T[] {
  if (showWithoutInvoice) return positions;
  const invoicedTables = new Set(
    invoices.filter(invoice => invoice.bonNr.trim() !== "").map(invoice => String(invoice.tableId).trim()),
  );
  return positions.filter(position => invoicedTables.has(String(position.tableId ?? "").trim()));
}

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

function normalizeSearch(value: string): string {
  return value.toLocaleLowerCase("de-DE")
    .normalize("NFD").replace(/\p{M}/gu, "").replace(/ß/g, "ss")
    .replace(/\b(0|7|19)(?:[.,]0+)?\s*%/g, "$1%");
}

/** Search the displayed fields; multiple words must all match the same position. */
export function searchBonFeed<T extends {
  tableId?: string | number | null;
  itemName?: string | null;
  category?: string | null;
  vatGroup?: number | null;
}>(positions: T[], query: string): T[] {
  const words = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return positions;
  return positions.filter(position => {
    const tax = position.vatGroup === 1 ? "19%" : position.vatGroup === 2 ? "7%" : "0% steuerfrei stfr";
    const text = normalizeSearch(`Artikel ${position.itemName ?? ""} Tisch ${position.tableId ?? ""} Warengruppe ${position.category ?? ""} MwSt Steuersatz ${tax}`);
    return words.every(word => text.includes(word));
  });
}

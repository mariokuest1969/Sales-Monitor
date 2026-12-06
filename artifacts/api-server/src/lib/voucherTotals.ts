export interface VoucherTotals {
  voucherSales: number | null;
  voucherRedemptions: number | null;
}

function number(value: string | undefined): number {
  const text = value?.trim().replace(/EUR$/i, "").trim().replace(/\./g, "").replace(",", ".");
  return text && /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
}

/** Read the complete Article event stream once, not the limited live Bon feed. */
export function voucherTotals(lines: string[], balance: number): VoucherTotals {
  const unavailable = { voucherSales: null, voucherRedemptions: null };
  let sales = 0;
  let redemptions = 0;
  for (const line of lines) {
    const fields = line.split("\t").map(part => part.trim());
    if (fields[2] !== "Article" || !["9002", "9003"].includes(fields[6] ?? "")) continue;
    const event = fields[3];
    if (event !== "Neuer Artikel" && event !== "Deleted item") continue;
    if (event === "Deleted item" && fields[10] !== "Storno") return unavailable;
    const quantity = number(fields[4]?.replace(/\*\s*$/, ""));
    const price = number(fields[7]);
    if (!Number.isFinite(quantity) || !Number.isFinite(price)) return unavailable;
    const cents = Math.round(quantity * price * 100) * (event === "Deleted item" ? -1 : 1);
    if (fields[6] === "9002") sales += cents;
    else redemptions -= cents;
  }
  // Never invent a breakdown when individual events do not explain the cash
  // register's balance (e.g. incomplete/older journals or unknown formats).
  if (!Number.isFinite(balance) || sales - redemptions !== Math.round(balance * 100)) return unavailable;
  return { voucherSales: sales / 100, voucherRedemptions: redemptions / 100 };
}

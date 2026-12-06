// Synthetic data only; no file, database or integration access.
export const businessDate = "2026-10-19";
const timestamp = `${businessDate}T12:00:00Z`;
const tableId = `Layouttest${"1234567890".repeat(18)}`;

export const invoices = [6000, 6345.67].map((brutto, index) => ({
  bonNr: `LAYOUT-${index + 1}`, tableId: `${tableId}-${index}`,
  timestamp: `${businessDate}T${12 + index}:00:00Z`,
  openedAt: `${businessDate}T11:00:00Z`, paymentType: "card",
  brutto, brutto19: brutto, netto19: brutto / 1.19, vat19: brutto - brutto / 1.19,
  brutto7: 0, netto7: 0, vat7: 0, bruttoSteuerFrei: 0,
}));

export const responses = {
  "/api/umsatz/summary": {
    restaurant: "Layouttest Restaurant", brutto: 12345.67, netto: 10374.51, vat: 1971.16,
    brutto19: 12345.67, netto19: 10374.51, vat19: 1971.16,
    brutto7: 0, netto7: 0, vat7: 0, cash: 0, offene: 42.5, umsatzfrei: 0,
    countOfBill: 2, countOfGuests: 12, averageStayMin: 60, lastUpdated: timestamp,
  },
  "/api/umsatz/status": {
    fileFound: true, lastModified: timestamp,
    filePath: "/Layouttest/Restaurant/Sehr-langer-Ordnername-fuer-die-mobile-Layoutpruefung/rocJournalTemp.txt",
  },
  "/api/umsatz/rechnungen": invoices,
  "/api/umsatz/offene-rechnungen": [{
    tableId: "Layouttest-42", openedAt: timestamp, brutto: 42.5, itemCount: 3,
  }],
  "/api/umsatz/bonpos": invoices.map((invoice, index) => ({
    bonId: `LAYOUT-BON-${index}`, timestamp, tableId: invoice.tableId,
    itemName: "Layouttest Mineralwasser und Restaurantmenü mit ausführlicher Artikelbezeichnung",
    quantity: 1, price: invoice.brutto, vatGroup: 1, brutto: invoice.brutto,
    netto: invoice.netto19, ust: invoice.vat19, category: "Getränke", storno: false,
  })),
  "/api/auth/sumup/status": { connected: true, merchantName: "Layouttest" },
  "/api/sumup/transactions": {
    connected: true, totalAmount: 12355.67, count: 2, currency: "EUR",
    transactions: invoices.map((invoice, index) => ({
      id: `LAYOUT-TX-${index}`, timestamp: `${businessDate}T${10 + index}:00:00Z`, amount: invoice.brutto + 5,
      currency: "EUR", status: "SUCCESSFUL",
      paymentType: `POS-LAYOUT-${"1234567890".repeat(18)}`,
    })),
  },
  "/api/card-reconciliation": { businessDate, revision: 0, decisions: [] },
};

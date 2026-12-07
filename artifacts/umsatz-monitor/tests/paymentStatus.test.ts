import assert from "node:assert/strict";
import test from "node:test";
import { paymentStatusTotal } from "../src/lib/paymentStatus";
import { paymentStatusCsvRows } from "@workspace/umsatz-reporting";

const summary = (cash: number, offene: number, sales: number, redemptions: number) => ({
  cash, offene, umsatzfrei: sales - redemptions, voucherSales: sales, voucherRedemptions: redemptions,
});

test("payment total ignores redeemed vouchers", () => {
  // cash source includes both cash and card: displayed cash is 150 - 60 = 90.
  assert.equal(paymentStatusTotal(summary(150, 25, 0, 20), 60), 175);
  assert.equal(paymentStatusTotal(summary(1533.7, 0, 0, 265), 915.8), 1533.7);
});

test("sold and simultaneous vouchers do not alter the payment total", () => {
  assert.equal(paymentStatusTotal(summary(150, 25, 20, 0), 60), 175);
  assert.equal(paymentStatusTotal(summary(20, 0, 20, 0), 0), 20);
  assert.equal(paymentStatusTotal(summary(20, 0, 20, 0), 20), 20);
  assert.equal(paymentStatusTotal(summary(150, 0, 50, 20), 60), 150);
  assert.equal(paymentStatusTotal(summary(150, 0, 20, 50), 60), 150);
  assert.equal(paymentStatusTotal(summary(150, 0, 50, 50), 60), 150);
});

test("totals retain the cash row's zero floor and add amounts in cents", () => {
  assert.equal(paymentStatusTotal(summary(10, 2, 0, 1), 15), 17);
  assert.equal(paymentStatusTotal(summary(0.3, 0.1, 0, 0.2), 0.2), 0.4);
  assert.equal(paymentStatusTotal(summary(0, 0, 0, 0), 0), 0);
});

test("missing or failed sources are unknown, never zero totals", () => {
  assert.equal(paymentStatusTotal(undefined, 10), null);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, null), null);
  assert.equal(paymentStatusTotal({ cash: NaN, offene: 25, umsatzfrei: 0 }, 10), null);
  assert.equal(paymentStatusTotal({ ...summary(150, 25, 20, 0), voucherSales: null }, 10), 175);
  assert.equal(paymentStatusTotal({ ...summary(150, 25, 20, 0), voucherRedemptions: undefined }, 10), 175);
});

test("CSV exports show vouchers separately without including them in the total", () => {
  const rows = paymentStatusCsvRows(summary(150, 25, 50, 20), 60);
  assert.deepEqual(rows.find(row => row[0].startsWith("Gutscheine verkauft"))?.slice(1), ["50,00", "Nur zur Information; nicht in der Gesamtsumme verrechnet"]);
  assert.deepEqual(rows.find(row => row[0].startsWith("Gutscheine eingelöst"))?.slice(1), ["20,00", "Nur zur Information; nicht in der Gesamtsumme verrechnet"]);
  assert.equal(rows.find(row => row[0] === "Barzahlungen (berechnet)")?.[1], "90,00");
  assert.equal(rows.find(row => row[0] === "Gesamtsumme Zahlungsstatus")?.[1], "175,00");
});

test("CSV never turns unknown voucher or SumUp amounts into zero", () => {
  const rows = paymentStatusCsvRows({ cash: 150, offene: 25, umsatzfrei: -20 }, 60);
  assert.equal(rows.find(row => row[0].startsWith("Gutscheine eingelöst"))?.[1], "Nicht verfügbar");
  assert.equal(rows.find(row => row[0] === "Gesamtsumme Zahlungsstatus")?.[1], "175,00");
  const disconnected = paymentStatusCsvRows(summary(150, 25, 0, 20), null);
  assert.equal(disconnected.find(row => row[0] === "Kartenzahlungen (SumUp)")?.[1], "Nicht verfügbar");
  assert.equal(disconnected.find(row => row[0] === "Gesamtsumme Zahlungsstatus")?.[1], "Nicht verfügbar");
});

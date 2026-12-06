import assert from "node:assert/strict";
import test from "node:test";
import { paymentStatusTotal } from "../src/lib/paymentStatus";

const summary = (cash: number, offene: number, sales: number, redemptions: number) => ({
  cash, offene, umsatzfrei: sales - redemptions, voucherSales: sales, voucherRedemptions: redemptions,
});

test("payment total subtracts redeemed vouchers from cash, card and open invoices", () => {
  // cash source includes both cash and card: displayed cash is 150 - 60 = 90.
  assert.equal(paymentStatusTotal(summary(150, 25, 0, 20), 60), 155);
  assert.equal(paymentStatusTotal(summary(1533.7, 0, 0, 265), 915.8), 1268.7);
});

test("sold vouchers (article 9002) are added to cash, card and open invoices", () => {
  assert.equal(paymentStatusTotal(summary(150, 25, 20, 0), 60), 195);
  assert.equal(paymentStatusTotal(summary(20, 0, 20, 0), 0), 40);
  assert.equal(paymentStatusTotal(summary(20, 0, 20, 0), 20), 40);
  assert.equal(paymentStatusTotal(summary(150, 0, 50, 20), 60), 180);
  assert.equal(paymentStatusTotal(summary(150, 0, 20, 50), 60), 120);
  assert.equal(paymentStatusTotal(summary(150, 0, 50, 50), 60), 150);
});

test("totals retain the cash row's zero floor and add amounts in cents", () => {
  assert.equal(paymentStatusTotal(summary(10, 2, 0, 1), 15), 16);
  assert.equal(paymentStatusTotal(summary(0.3, 0.1, 0, 0.2), 0.2), 0.2);
  assert.equal(paymentStatusTotal(summary(0, 0, 0, 0), 0), 0);
});

test("missing or failed sources are unknown, never zero totals", () => {
  assert.equal(paymentStatusTotal(undefined, 10), null);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, null), null);
  assert.equal(paymentStatusTotal({ cash: NaN, offene: 25, umsatzfrei: 0 }, 10), null);
  assert.equal(paymentStatusTotal({ ...summary(150, 25, 20, 0), voucherSales: null }, 10), null);
  assert.equal(paymentStatusTotal({ ...summary(150, 25, 20, 0), voucherRedemptions: undefined }, 10), null);
});

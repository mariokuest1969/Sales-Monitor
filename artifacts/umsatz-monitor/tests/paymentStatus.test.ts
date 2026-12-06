import assert from "node:assert/strict";
import test from "node:test";
import { paymentStatusTotal } from "../src/lib/paymentStatus";

test("payment total adds displayed cash, card, open invoices and redeemed vouchers", () => {
  // cash source includes both cash and card: displayed cash is 150 - 60 = 90.
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, 60), 195);
});

test("positive tax-free sales are not treated as redeemed vouchers", () => {
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: 20 }, 60), 175);
});

test("totals retain the cash row's zero floor and add amounts in cents", () => {
  assert.equal(paymentStatusTotal({ cash: 10, offene: 2, umsatzfrei: -1 }, 15), 18);
  assert.equal(paymentStatusTotal({ cash: 0.3, offene: 0.1, umsatzfrei: -0.2 }, 0.2), 0.6);
  assert.equal(paymentStatusTotal({ cash: 0, offene: 0, umsatzfrei: 0 }, 0), 0);
});

test("missing or failed sources are unknown, never zero totals", () => {
  assert.equal(paymentStatusTotal(undefined, 10), null);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, null), null);
  assert.equal(paymentStatusTotal({ cash: NaN, offene: 25, umsatzfrei: 0 }, 10), null);
});

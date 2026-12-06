import assert from "node:assert/strict";
import test from "node:test";
import { paymentStatusTotal } from "../src/lib/paymentStatus";

test("payment total subtracts redeemed vouchers from cash, card and open invoices", () => {
  // cash source includes both cash and card: displayed cash is 150 - 60 = 90.
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, 60), 155);
  assert.equal(paymentStatusTotal({ cash: 1533.7, offene: 0, umsatzfrei: -265 }, 915.8), 1268.7);
});

test("sold vouchers (article 9002) are added to cash, card and open invoices", () => {
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: 20 }, 60), 195);
  assert.equal(paymentStatusTotal({ cash: 20, offene: 0, umsatzfrei: 20 }, 0), 40);
  assert.equal(paymentStatusTotal({ cash: 20, offene: 0, umsatzfrei: 20 }, 20), 40);
  // A signed voucher balance also handles sales and redemptions on the same day.
  assert.equal(paymentStatusTotal({ cash: 150, offene: 0, umsatzfrei: 50 - 20 }, 60), 180);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 0, umsatzfrei: 20 - 50 }, 60), 120);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 0, umsatzfrei: 50 - 50 }, 60), 150);
});

test("totals retain the cash row's zero floor and add amounts in cents", () => {
  assert.equal(paymentStatusTotal({ cash: 10, offene: 2, umsatzfrei: -1 }, 15), 16);
  assert.equal(paymentStatusTotal({ cash: 0.3, offene: 0.1, umsatzfrei: -0.2 }, 0.2), 0.2);
  assert.equal(paymentStatusTotal({ cash: 0, offene: 0, umsatzfrei: 0 }, 0), 0);
});

test("missing or failed sources are unknown, never zero totals", () => {
  assert.equal(paymentStatusTotal(undefined, 10), null);
  assert.equal(paymentStatusTotal({ cash: 150, offene: 25, umsatzfrei: -20 }, null), null);
  assert.equal(paymentStatusTotal({ cash: NaN, offene: 25, umsatzfrei: 0 }, 10), null);
});

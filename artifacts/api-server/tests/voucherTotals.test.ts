import assert from "node:assert/strict";
import test from "node:test";
import { voucherTotals } from "../src/lib/voucherTotals";

function article(id: string, price: string, quantity = "1", event = "Neuer Artikel"): string {
  const fields = Array(21).fill("");
  fields[2] = "Article";
  fields[3] = `${event} `;
  fields[4] = `${quantity} * `;
  fields[6] = id;
  fields[7] = price;
  fields[10] = event === "Deleted item" ? "Storno" : "";
  return fields.join("\t");
}

test("separates concurrent sales and redemptions, including a zero net balance", () => {
  assert.deepEqual(voucherTotals([article("9002", "50,00"), article("9003", "-20,00")], 30),
    { voucherSales: 50, voucherRedemptions: 20 });
  assert.deepEqual(voucherTotals([article("9002", "50,00"), article("9003", "-50,00")], 0),
    { voucherSales: 50, voucherRedemptions: 50 });
});

test("counts quantities and reverses both sales and redemption cancellations", () => {
  const lines = [article("9002", "25,10", "3"), article("9002", "25,10", "1", "Deleted item"),
    article("9003", "-10,20", "2"), article("9003", "-10,20", "1", "Deleted item")];
  assert.deepEqual(voucherTotals(lines, 40), { voucherSales: 50.2, voucherRedemptions: 10.2 });
});

test("ignores duplicate Bonpos representations and table moves, not voucher bookings", () => {
  const lines = [article("9002", "20,00"), article("9002", "20,00", "1", "moveItem"),
    article("100", "300,00"), "x\tx\tBonpos\t9002\t20,00"];
  assert.deepEqual(voucherTotals(lines, 20), { voucherSales: 20, voucherRedemptions: 0 });
  assert.deepEqual(voucherTotals([], 0), { voucherSales: 0, voucherRedemptions: 0 });
});

test("incomplete or malformed sources stay unavailable rather than inventing a split", () => {
  const unavailable = { voucherSales: null, voucherRedemptions: null };
  assert.deepEqual(voucherTotals([], -265), unavailable);
  assert.deepEqual(voucherTotals([article("9002", "oops")], 0), unavailable);
  assert.deepEqual(voucherTotals([article("9002", "20,00")], 30), unavailable);
});


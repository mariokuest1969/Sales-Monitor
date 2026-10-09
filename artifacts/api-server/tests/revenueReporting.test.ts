import assert from "node:assert/strict";
import test from "node:test";
import { periodRevenue, revenueCsvRows, revenueShares } from "@workspace/umsatz-reporting";

const receipt = (time: string, drinks = 60, kitchen = 40, vouchers = -20) => ({
  timestamp: `2026-10-09T${time}:00Z`,
  brutto19: drinks, brutto7: kitchen, bruttoSteuerFrei: vouchers,
});

test("time periods use local journal time and include each boundary once", () => {
  const results = periodRevenue([
    receipt("10:59"), receipt("11:00"), receipt("14:59"),
    receipt("15:00"), receipt("16:59"), receipt("17:00"), receipt("23:59"),
  ]);
  assert.deepEqual(results.map(p => [p.brutto19, p.brutto7, p.bruttoSteuerFrei]), [
    [120, 80, -40], [120, 80, -40], [120, 80, -40],
  ]);
});

test("vouchers remain separate and never alter taxable percentages", () => {
  assert.deepEqual(revenueShares(receipt("11:00")), {
    total: 100, drinksPercent: 60, kitchenPercent: 40, voucherPercent: -20,
  });
  assert.equal(revenueShares(receipt("11:00", 60, 40, 30)).voucherPercent, 30);
  const refunds = revenueShares(receipt("11:00", -60, -40, 0));
  assert.equal(refunds.kitchenPercent + refunds.drinksPercent, 100);
});

test("empty periods and zero revenue produce finite zero percentages", () => {
  assert.equal(periodRevenue([]).length, 3);
  assert.deepEqual(revenueShares(receipt("11:00", 0, 0, 20)), {
    total: 0, drinksPercent: 0, kitchenPercent: 0, voucherPercent: 0,
  });
});

test("CSV includes day and all three periods with German decimals", () => {
  const rows = revenueCsvRows([receipt("11:00")], receipt("11:00"));
  assert.deepEqual(rows.find(row => row[0] === "11:00–15:00"),
    ["11:00–15:00", "100,00", "60,00", "60,00", "40,00", "40,00", "-20,00", "-20,00"]);
  assert.deepEqual(rows.find(row => row[0] === "15:00–17:00")?.slice(1), Array(7).fill("0,00"));
  assert.ok(rows.some(row => row[0] === "17:00–Tagesende"));
  assert.ok(rows.some(row => row[0] === "Tagesgesamt"));
});

test("invalid receipt times fail explicitly instead of silently changing totals", () => {
  assert.throws(() => periodRevenue([{ ...receipt("11:00"), timestamp: "invalid" }]), /Abschlusszeit|abschlusszeit/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { filterBonFeed, searchBonFeed } from "../src/lib/bonFeed";

const positions = [
  { tableId: "10-115400", itemName: "Großes Hähnchenschnitzel", category: "Speisen", vatGroup: 2, brutto: 20 },
  { tableId: "4-120000", itemName: "Weißwein", category: "Getränke", vatGroup: 1, brutto: 7 },
  { tableId: "10-115400", itemName: "Gutschein einlösen", category: "Gutscheine", vatGroup: 0, brutto: -5 },
];

test("Bon-Feed search finds partial articles, tables and categories case-insensitively", () => {
  assert.deepEqual(searchBonFeed(positions, "SCHNITZEL"), [positions[0]]);
  assert.deepEqual(searchBonFeed(positions, "tisch 10-115400"), [positions[0], positions[2]]);
  assert.deepEqual(searchBonFeed(positions, "GETRÄNKE"), [positions[1]]);
  assert.deepEqual(searchBonFeed(positions, "grosses hahnchen"), [positions[0]]);
});

test("Bon-Feed search supports percentage formats and tax-free aliases without confusing 7 and 19 percent", () => {
  for (const query of ["19%", "19 %", "19,00 %", "mwst 19%"]) {
    assert.deepEqual(searchBonFeed(positions, query), [positions[1]]);
  }
  assert.deepEqual(searchBonFeed(positions, "7%"), [positions[0]]);
  assert.deepEqual(searchBonFeed(positions, "steuerfrei"), [positions[2]]);
  assert.deepEqual(searchBonFeed(positions, "0%"), [positions[2]]);
});

test("combined queries restrict the same position, empty search restores all and no match stays empty", () => {
  assert.deepEqual(searchBonFeed(positions, "  speisen   7% "), [positions[0]]);
  assert.deepEqual(searchBonFeed(positions, "schnitzel 19%"), []);
  assert.equal(searchBonFeed(positions, " \n "), positions);
  assert.deepEqual(searchBonFeed([], "wein"), []);
  assert.deepEqual(searchBonFeed(positions, "unbekannt"), []);
});

test("search composes with invoice filtering and totals only selected positions without mutating the source", () => {
  const invoiced = filterBonFeed(positions, [{ tableId: "10-115400", bonNr: "123" }], false);
  const found = searchBonFeed(invoiced, "10-115400");
  assert.equal(found.reduce((sum, item) => sum + item.brutto, 0), 15);
  assert.deepEqual(searchBonFeed(invoiced, "wein"), []);
  assert.equal(positions.length, 3);
  assert.deepEqual(searchBonFeed([...positions, { ...positions[1], itemName: "Rotwein" }], "wein").length, 2);
});

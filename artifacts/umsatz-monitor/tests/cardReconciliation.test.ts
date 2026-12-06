import assert from "node:assert/strict";
import test from "node:test";
import { invoiceKey, reconcileCards, formatCardTime, cardReconciliationCsvRows, type CardPayment, type CardInvoice } from "../src/lib/cardReconciliation";

const payment = (values: Partial<CardPayment> = {}): CardPayment => ({
  id: "tx-1", amount: 55, currency: "EUR", status: "SUCCESSFUL",
  timestamp: "2026-07-31T19:10:00Z", paymentType: "POS", ...values,
});
const invoice = (values: Partial<CardInvoice> = {}): CardInvoice => ({
  bonNr: "123", tableId: "T1", timestamp: "2026-07-31T21:10:00Z",
  paymentType: "Kartenzahlung", brutto: 50, ...values,
});

test("groups multiple invoices, sums cents once and exports every invoice and table", () => {
  const first = invoice({ brutto: 30.10 });
  const second = invoice({ bonNr: "124", tableId: "T2", brutto: 20.20 });
  const result = reconcileCards([payment({ amount: 55.50 })], [first, second],
    { "tx-1": [invoiceKey(first), invoiceKey(second)] });
  assert.equal(result.rows[0].invoices.length, 2);
  assert.equal(result.rows[0].invoiceAmount, 50.30);
  assert.equal(result.invoiceTotal, 50.30);
  assert.equal(result.tipTotal, 5.20);
  const rows = cardReconciliationCsvRows(result);
  assert.deepEqual(rows[1].slice(4, 8), ["123 + 124", "T1 + T2", "50,30", "5,20"]);
});

test("missing invoices never create a partial-group tip or release the group's remaining invoices", () => {
  const first = invoice();
  const result = reconcileCards([payment(), payment({ id: "tx-2" })], [first],
    { "tx-1": [invoiceKey(first), "missing"] });
  assert.equal(result.rows.find(row => row.tx.id === "tx-1")!.invoiceAmount, null);
  assert.equal(result.tipTotal, 0);
  assert.equal(result.unmatchedCount, 2);
});

test("group shortfalls are not negative tips and empty groups explicitly exclude", () => {
  const first = invoice();
  const second = invoice({ bonNr: "124", brutto: 20 });
  const result = reconcileCards([payment()], [first, second], { "tx-1": [invoiceKey(first), invoiceKey(second)] });
  assert.equal(result.rows[0].difference, -15);
  assert.equal(result.rows[0].tip, null);
  assert.equal(result.shortfallTotal, -15);
  assert.equal(reconcileCards([payment()], [first], { "tx-1": [] }).rows[0].assignment, "Ausgeschlossen");
});

test("matches Berlin summer time despite the journal's false UTC suffix and sums tips in cents", () => {
  const result = reconcileCards([payment({ amount: 50.30 })], [invoice({ brutto: 50.10 })]);
  assert.equal(result.rows[0].invoice?.bonNr, "123");
  assert.equal(result.rows[0].automatic, true);
  assert.equal(result.rows[0].tip, 0.20);
  assert.equal(result.tipTotal, 0.20);
  assert.equal(result.invoiceTotal, 50.10);
  assert.equal(formatCardTime(payment().timestamp), "21:10:00");
});

test("matches Berlin winter time, not the browser or server timezone", () => {
  const result = reconcileCards(
    [payment({ timestamp: "2026-12-01T20:10:00Z" })],
    [invoice({ timestamp: "2026-12-01T21:10:00Z" })],
  );
  assert.equal(result.rows[0].tip, 5);
});

test("leaves competing invoices unresolved instead of inventing tips", () => {
  const result = reconcileCards([payment()], [invoice(), invoice({ bonNr: "124", tableId: "T2", brutto: 52 })]);
  assert.equal(result.rows[0].ambiguous, true);
  assert.equal(result.unmatchedCount, 1);
  assert.equal(result.unmatchedTotal, 55);
  assert.equal(result.invoiceTotal, 0);
  assert.equal(result.tipTotal, 0);
});

test("never automatically uses an invoice for two competing payments", () => {
  const result = reconcileCards([payment(), payment({ id: "tx-2" })], [invoice()]);
  assert.equal(result.unmatchedCount, 2);
  assert.equal(result.tipTotal, 0);
});

test("manual selection resolves ambiguity and cannot double count an invoice", () => {
  const first = invoice();
  const second = invoice({ bonNr: "124", tableId: "T2", brutto: 52 });
  const result = reconcileCards([payment(), payment({ id: "tx-2" })], [first, second], { "tx-1": invoiceKey(first) });
  assert.equal(result.rows.filter(row => row.invoice).length, 2);
  assert.equal(result.invoiceTotal, 102);
  assert.equal(result.tipTotal, 8);
  assert.equal(result.rows.find(row => row.tx.id === "tx-1")?.automatic, false);
  const duplicate = reconcileCards([payment(), payment({ id: "tx-2" })], [first], {
    "tx-1": invoiceKey(first), "tx-2": invoiceKey(first),
  });
  assert.equal(duplicate.invoiceTotal, 50);
});

test("explicit opt-out and vanished manual invoices do not silently auto-match", () => {
  assert.equal(reconcileCards([payment()], [invoice()], { "tx-1": "" }).unmatchedCount, 1);
  assert.equal(reconcileCards([payment()], [invoice()], { "tx-1": "deleted" }).unmatchedCount, 1);
});

test("partial payment, cash, foreign currency, failed status, date and time mismatches stay unmatched", () => {
  for (const tx of [
    payment({ amount: 40 }), payment({ paymentType: "CASH" }),
    payment({ currency: "USD" }), payment({ status: "FAILED" }),
    payment({ timestamp: "2026-07-30T19:10:00Z" }),
    payment({ timestamp: "2026-07-31T18:00:00Z" }),
    payment({ timestamp: "invalid" }), payment({ amount: NaN }),
  ]) {
    assert.equal(reconcileCards([tx], [invoice()]).unmatchedCount, 1);
  }
  // The POS payment label is not reliable: card-settled receipts are marked "bar" too.
  assert.equal(reconcileCards([payment()], [invoice({ paymentType: "bar" })]).unmatchedCount, 0);
  assert.equal(reconcileCards([payment()], [invoice({ bonNr: " " })]).unmatchedCount, 1);
});

test("negative differences are shortfalls, not negative tips; zero tips remain visible", () => {
  const receipt = invoice({ brutto: 60 });
  const result = reconcileCards([payment()], [receipt], { "tx-1": invoiceKey(receipt) });
  assert.equal(result.rows[0].tip, null);
  assert.equal(result.shortfallTotal, -5);
  assert.equal(result.tipTotal, 0);
  assert.equal(reconcileCards([payment({ amount: 50 })], [invoice()]).rows[0].tip, 0);
});

test("partial coverage excludes unmatched amounts from tip and invoice totals", () => {
  const result = reconcileCards([payment(), payment({ id: "other", timestamp: "2026-07-31T15:00:00Z", amount: 100 })], [invoice()]);
  assert.equal(result.invoiceTotal, 50);
  assert.equal(result.matchedPaymentTotal, 55);
  assert.equal(result.tipTotal, 5);
  assert.equal(result.unmatchedTotal, 100);
});

test("empty inputs are safe", () => {
  const result = reconcileCards([], []);
  assert.equal(result.tipTotal, 0);
  assert.equal(result.invoiceTotal, 0);
  assert.equal(result.unmatchedCount, 0);
});

test("saved manual assignments cannot bypass the same-day rule", () => {
  const foreign = invoice({ timestamp: "2026-07-30T21:10:00Z" });
  assert.equal(reconcileCards([payment()], [foreign], { "tx-1": invoiceKey(foreign) }).unmatchedCount, 1);
});

test("automatically suggests POS cash-labelled invoices within five minutes on either side", () => {
  for (const timestamp of ["2026-07-31T21:05:00Z", "2026-07-31T21:15:00Z"]) {
    const receipt = invoice({ timestamp, paymentType: "bar" });
    const result = reconcileCards([payment()], [receipt]);
    assert.equal(result.rows[0].invoice, receipt);
    assert.equal(result.rows[0].automatic, true);
    assert.equal(result.rows[0].timeGapSeconds, 300);
    assert.equal(result.rows[0].tip, 5);
    assert.equal(cardReconciliationCsvRows(result)[1][8], "Automatischer Vorschlag");
  }
  for (const timestamp of ["2026-07-31T21:04:59Z", "2026-07-31T21:15:01Z"]) {
    assert.equal(reconcileCards([payment()], [invoice({ timestamp, paymentType: "bar" })]).unmatchedCount, 1);
  }
});

test("time suggestions expose competing receipts nearest first without inventing a tip", () => {
  const near = invoice({ paymentType: "bar", timestamp: "2026-07-31T21:11:00Z" });
  const farther = invoice({ bonNr: "124", tableId: "T2", paymentType: "bar", timestamp: "2026-07-31T21:07:00Z" });
  const result = reconcileCards([payment()], [farther, near]);
  assert.equal(result.rows[0].invoice, null);
  assert.equal(result.rows[0].ambiguous, true);
  assert.deepEqual(result.rows[0].candidateInvoices, [near, farther]);
  assert.equal(result.invoiceTotal, 0);
  assert.equal(result.tipTotal, 0);
});

test("time suggestions never reuse an invoice for two nearby payments", () => {
  const receipt = invoice({ paymentType: "bar" });
  const result = reconcileCards([payment(), payment({ id: "tx-2", timestamp: "2026-07-31T19:12:00Z" })], [receipt]);
  assert.equal(result.unmatchedCount, 2);
  assert.ok(result.rows.every(row => row.candidateInvoices.length === 1 && row.tip === null));
});

test("time suggestions preserve manual selections and explicit exclusions", () => {
  const receipt = invoice({ paymentType: "bar" });
  const excluded = reconcileCards([payment()], [receipt], { "tx-1": [] });
  assert.equal(excluded.rows[0].assignment, "Ausgeschlossen");
  assert.deepEqual(excluded.rows[0].candidateInvoices, []);
  const manual = invoice({ bonNr: "manual", timestamp: "2026-07-31T20:00:00Z" });
  const selected = reconcileCards([payment()], [receipt, manual], { "tx-1": invoiceKey(manual) });
  assert.equal(selected.rows[0].invoice, manual);
  assert.equal(selected.rows[0].automatic, false);
});

import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { berlinDayBounds, invoiceKey } from "@workspace/umsatz-reporting";
import { GetCardReconciliationDayResponse } from "@workspace/api-zod";
import { archivedDayInvoices, readHistoricalReconciliation, validateHistoricalDay, type HistoricalSources } from "../src/lib/historicalReconciliation";
import { appendArchiveCsv, enqueueRecords, type ArchiveQueue, type ArchiveRecord } from "../src/lib/monthlyArchiveCsv";
import { fetchSumupHistory, type SumupTx } from "../src/routes/sumup";
import cardRouter from "../src/routes/cardReconciliation";
import { historicalCardRows, historicalCardCsvRows, historicalCardCsv } from "../../umsatz-monitor/src/lib/historicalReconciliation";

const day = "2025-10-26";
const invoice = { bonNr: "bill", tableId: "7", timestamp: `${day}T23:55:00Z`, paymentType: "Karte", brutto: 20 };
const payment = { id: "tx", timestamp: `${day}T22:56:00Z`, status: "SUCCESSFUL", currency: "EUR", amount: 23, paymentType: "POS" };
const state = { businessDate: day, revision: 4, decisions: [
  { transactionId: "tx", invoiceKey: invoiceKey(invoice) },
  { transactionId: "missing-tx", invoiceKey: "" },
] };
const sources: HistoricalSources = {
  decisions: async () => structuredClone(state),
  invoices: async () => [invoice],
  payments: async () => [payment],
};
const emptyQueue = (): ArchiveQueue => ({ latest: {}, pending: [] });

test("historical groups show all saved invoices and sum only complete groups", async () => {
  const second = { ...invoice, bonNr: "bill-two", tableId: "8", brutto: 2.10 };
  const saved = { businessDate: day, revision: 5, decisions: [{
    transactionId: payment.id, invoiceKey: invoiceKey(invoice), invoiceKeys: [invoiceKey(invoice), invoiceKey(second)],
  }] };
  const data = await readHistoricalReconciliation(day, {
    ...sources, decisions: async () => saved, invoices: async () => [invoice, second],
  });
  const row = historicalCardRows(data)[0];
  assert.equal(row.invoices.length, 2);
  assert.equal(row.invoiceAmount, 22.10);
  assert.equal(row.tip, 0.90);
  const csv = historicalCardCsv(data);
  assert.ok(csv.includes("bill + bill-two"));
  assert.ok(csv.includes("22,10"));
  const incomplete = historicalCardRows({ ...data, invoices: [invoice] })[0];
  assert.equal(incomplete.invoiceAmount, null);
  assert.equal(incomplete.tip, null);
  assert.match(incomplete.assignment, /nicht verfügbar/);
});
const record = (amount = "20,00", date = day): ArchiveRecord => {
  const item = { ...invoice, timestamp: `${date}T23:55:00Z` };
  return { month: date.slice(0, 7), table: "rechnungen", id: `${date}:${invoiceKey(item)}`,
    values: [date, item.timestamp, item.bonNr, item.tableId, "", item.paymentType,
      "0,00", "0,00", "0,00", amount, amount, "0,00", "0,00", amount] };
};

test("historical dates are strict calendar dates and only past Berlin days", () => {
  for (const value of ["2026-02-30", "2026-13-01", "2026-00-01", "bad", "2026-1-02", "2026-10-19", "2026-10-20"]) {
    assert.throws(() => validateHistoricalDay(value, "2026-10-19"));
  }
  validateHistoricalDay("2024-02-29", "2026-10-19");
  validateHistoricalDay("2026-10-18", "2026-10-19");
});

test("archive readers select the last version per invoice and overlay only latest pending revisions", () => {
  let queue = enqueueRecords(emptyQueue(), [record(), record("30,00", "2025-10-25")], "first");
  const csv = appendArchiveCsv(null, "rechnungen", queue.pending)!;
  queue = enqueueRecords(queue, [record("21,00")], "second");
  queue = enqueueRecords(queue, [record("22,00")], "third");
  assert.equal(archivedDayInvoices(day, csv, queue).length, 1);
  assert.equal(archivedDayInvoices(day, csv, queue)[0].brutto, 22);
  const corrected = appendArchiveCsv(csv, "rechnungen", queue.pending)!;
  assert.equal(archivedDayInvoices(day, corrected, emptyQueue())[0].brutto, 22);
  assert.deepEqual(archivedDayInvoices("2025-10-24", csv, queue), []);
  assert.equal(archivedDayInvoices(day, null, queue)[0].brutto, 22);
});

test("unfamiliar, corrupt or mismatched archives fail instead of presenting zero amounts", () => {
  assert.throws(() => archivedDayInvoices(day, "wrong;header", emptyQueue()));
  for (const amount of ["", "NaN", "1.000,00"]) {
    const queue = enqueueRecords(emptyQueue(), [record(amount)], "now");
    assert.throws(() => archivedDayInvoices(day, null, queue));
  }
  const invalid = record(); invalid.values[1] = "2026-10-19T10:00:00Z";
  assert.throws(() => archivedDayInvoices(day, null, enqueueRecords(emptyQueue(), [invalid], "now")));
  const acknowledged = enqueueRecords(emptyQueue(), [record()], "now");
  acknowledged.pending = [];
  assert.throws(() => archivedDayInvoices(day, null, acknowledged), /version is missing/);
});

test("spreadsheet-escaped invoice identities are restored without changing raw pending data", () => {
  const data = record(); data.values[2] = "=bill";
  data.id = `${day}:${invoiceKey({ ...invoice, bonNr: "=bill" })}`;
  const queue = enqueueRecords(emptyQueue(), [data], "now");
  const csv = appendArchiveCsv(null, "rechnungen", queue.pending)!;
  assert.equal(archivedDayInvoices(day, csv, emptyQueue())[0].bonNr, "=bill");
  assert.equal(archivedDayInvoices(day, null, queue)[0].bonNr, "=bill");
});

test("past day response is read-only, retains decisions and exports only confirmed historical matches", async () => {
  const before = JSON.stringify(state);
  const data = GetCardReconciliationDayResponse.parse(await readHistoricalReconciliation(day, sources));
  assert.equal(data.readOnly, true);
  assert.equal(data.reconciliation.revision, 4);
  const rows = historicalCardRows(data);
  assert.equal(rows[0].tip, 3);
  assert.equal(rows[1].payment, undefined);
  assert.equal(rows[1].assignment, "Nicht zuordnen (gespeichert)");
  const csv = historicalCardCsv(data);
  assert.ok(csv.startsWith("\uFEFF"));
  for (const expected of [day, "missing-tx", "Nicht zuordnen", "Monatsarchiv", "Zahlung nicht verfügbar", "3,00", "Abgleichrevision"]) {
    assert.ok(csv.includes(expected), expected);
  }
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual((await readHistoricalReconciliation(day, sources)).reconciliation, state);
});

test("unavailable sources stay explicit and never replace retained decisions with today's rows", async () => {
  for (const missing of ["invoices", "payments", "both"]) {
    const data = await readHistoricalReconciliation(day, {
      ...sources,
      invoices: missing !== "payments" ? async () => { throw new Error("offline"); } : sources.invoices,
      payments: missing !== "invoices" ? async () => { throw new Error("offline"); } : sources.payments,
    });
    assert.deepEqual(data.reconciliation, state);
    assert.equal(historicalCardRows(data).length, 2);
    assert.equal(historicalCardRows(data)[0].tip, null);
    assert.ok(historicalCardCsv(data).includes("unavailable"));
  }
  const empty = await readHistoricalReconciliation(day, { ...sources, invoices: async () => [], payments: async () => [] });
  assert.equal(empty.invoiceSource.status, "missing");
  assert.equal(empty.paymentSource.status, "available"); // Successful zero-result request, not a connection failure.
  await assert.rejects(readHistoricalReconciliation(day, {
    ...sources, decisions: async () => { throw new Error("cannot decrypt"); },
  }), /cannot decrypt/);
  const mismatched = await readHistoricalReconciliation(day, {
    ...sources, invoices: async () => [{ ...invoice, timestamp: "2026-10-19T12:00:00Z" }],
    payments: async () => [{ ...payment, timestamp: "2026-10-19T12:00:00Z" }],
  });
  assert.equal(mismatched.invoiceSource.status, "unavailable");
  assert.equal(mismatched.paymentSource.status, "unavailable");
  assert.deepEqual(mismatched.invoices, []);
  assert.deepEqual(mismatched.payments, []);
});

test("historical preview never auto-matches or invents tips for shortfalls, exclusions or non-card payments", async () => {
  for (const [decisions, amount, paymentType, currency] of [
    [[], 23, "POS", "EUR"],
    [[{ transactionId: "tx", invoiceKey: "" }], 23, "POS", "EUR"],
    [[{ transactionId: "tx", invoiceKey: invoiceKey(invoice) }], 10, "POS", "EUR"],
    [[{ transactionId: "tx", invoiceKey: invoiceKey(invoice) }], 23, "CASH", "EUR"],
    [[{ transactionId: "tx", invoiceKey: invoiceKey(invoice) }], 23, "POS", "USD"],
  ] as const) {
    const data = await readHistoricalReconciliation(day, {
      ...sources,
      decisions: async () => ({ ...state, decisions: [...decisions] }),
      payments: async () => [{ ...payment, amount, paymentType, currency }],
    });
    const row = historicalCardRows(data)[0];
    assert.equal(row.tip, null);
    if (amount === 10) assert.equal(row.difference, -10);
    if (decisions.length === 0) assert.equal(row.invoice, undefined);
  }
});

test("CSV makes formula-like IDs inert and keeps unrelated archived invoices visible", async () => {
  const data = await readHistoricalReconciliation(day, {
    ...sources, payments: async () => [{ ...payment, id: "=EVIL()" }],
  });
  assert.ok(historicalCardCsv(data).includes("\"'=EVIL()\""));
  assert.ok(historicalCardCsvRows(data).some(row => row.includes("Archivierte Rechnungen des Tages (auch ohne Zuordnung)")));
});

const sumup = (id: string, timestamp: string): SumupTx => ({
  id, timestamp, transaction_code: `code-${id}`, amount: 20, currency: "EUR", status: "SUCCESSFUL", payment_type: "POS",
});

test("SumUp requests use exact Berlin DST boundaries, provider cursors, deduplication and half-open filtering", async () => {
  for (const date of ["2025-03-30", "2025-10-26", "2025-12-01"]) {
    const bounds = berlinDayBounds(new Date(`${date}T12:00:00Z`));
    let calls = 0;
    const fake: typeof fetch = async input => {
      const url = new URL(String(input));
      assert.equal(url.searchParams.get("oldest_time"), bounds.start.toISOString());
      assert.equal(url.searchParams.get("newest_time"), bounds.end.toISOString());
      calls++;
      if (calls === 1) {
        return Response.json({ items: [
          sumup("start", bounds.start.toISOString()),
          sumup("end", bounds.end.toISOString()),
          sumup("before", new Date(bounds.start.getTime() - 1).toISOString()),
        ], links: [{ rel: "next", href: "limit=100&newest_ref=opaque-provider-ref&order=descending" }] });
      }
      assert.equal(url.searchParams.get("newest_ref"), "opaque-provider-ref");
      return Response.json({ items: [
        sumup("start", bounds.start.toISOString()),
        sumup("last", new Date(bounds.end.getTime() - 1).toISOString()),
      ], links: [] });
    };
    const rows = await fetchSumupHistory("test-fixture-only", bounds, fake);
    assert.deepEqual(rows.map(row => row.id), ["start", "last"]);
    assert.equal(calls, 2);
  }
});

test("SumUp errors and incomplete pagination cannot produce a silently partial day", async () => {
  const bounds = berlinDayBounds(new Date(`${day}T12:00:00Z`));
  for (const body of [
    { items: Array.from({ length: 100 }, (_, id) => sumup(String(id), payment.timestamp)) },
    { items: [], links: [{ rel: "next", href: "https://evil.invalid/steal" }] },
    { items: [], links: [{ rel: "next", href: "limit=100&newest_ref=loop" }] },
    { wrong: [] },
  ]) {
    await assert.rejects(fetchSumupHistory("fixture", bounds, async () => Response.json(body)));
  }
  await assert.rejects(fetchSumupHistory("fixture", bounds, async () => new Response("", { status: 401 })));
  // Some API versions expose transaction_id instead of id. Do not alter stored identities.
  const [row] = await fetchSumupHistory("fixture", bounds, async () => Response.json({
    items: [{ ...sumup("tx", payment.timestamp), id: undefined, transaction_id: "retained-id" }], links: [],
  }));
  assert.equal(row.id, "retained-id");
});

test("historical API rejects missing, duplicate, invalid, current and future dates before reading sources", async () => {
  const app = express().use(cardRouter);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address() as { port: number };
  try {
    for (const query of ["", "?businessDate=bad", "?businessDate=2026-02-30",
      "?businessDate=9999-12-31", "?businessDate=2025-01-01&businessDate=2025-01-02"]) {
      const response = await fetch(`http://127.0.0.1:${address.port}/card-reconciliation/day${query}`);
      assert.equal(response.status, 400);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});

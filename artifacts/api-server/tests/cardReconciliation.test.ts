import assert from "node:assert/strict";
import test, { after } from "node:test";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { appSettingsTable, db, pool } from "@workspace/db";
import { berlinBusinessDate, berlinDayBounds, invoiceKey } from "@workspace/umsatz-reporting";
import { applyCardDecision, readCardReconciliation, ReconciliationError, saveCardDecision } from "../src/lib/cardReconciliation";
import { decrypt, encrypt } from "../src/lib/sumupCredentials";
import app from "../src/app";

// Test-process values only. Never read or use workspace credentials.
process.env["SESSION_SECRET"] = "reconciliation-test-only-secret";
process.env["ADMIN_SETTINGS_PASSWORD"] = "reconciliation-test-only-password";
after(() => pool.end());

const day = berlinBusinessDate();
const receipt = { bonNr: "test-bon", tableId: "test-table", timestamp: `${day}T12:00:00Z`, brutto: 50 };
const payment = { id: "test-payment", timestamp: `${day}T10:00:00Z`, status: "SUCCESSFUL", currency: "EUR", amount: 55, paymentType: "POS" };
const empty = () => ({ businessDate: day, revision: 0, decisions: [] });
const input = (invoice = invoiceKey(receipt), revision = 0) => ({
  adminPassword: "not-persisted", businessDate: day, revision, transactionId: payment.id, invoiceKey: invoice,
});
const rejects = (status: number) => (err: unknown) => err instanceof ReconciliationError && err.status === status;

test("manual assignment, exclusion and reset preserve the decision semantics", () => {
  const assigned = applyCardDecision(empty(), input(), [payment], [receipt], day);
  assert.deepEqual(assigned.decisions, [{ transactionId: payment.id, invoiceKey: invoiceKey(receipt), invoiceKeys: [invoiceKey(receipt)] }]);
  const excluded = applyCardDecision(assigned, input("", 1), [payment], [receipt], day);
  assert.deepEqual(excluded.decisions, [{ transactionId: payment.id, invoiceKey: "", invoiceKeys: [] }]);
  const reset = applyCardDecision(excluded, { ...input("", 2), invoiceKey: null }, [payment], [receipt], day);
  assert.deepEqual(reset.decisions, []);
  assert.equal(reset.revision, 3);
  assert.equal(JSON.stringify(reset).includes("not-persisted"), false);
});

test("stale devices cannot overwrite a newer assignment or claim an occupied invoice", () => {
  const current = applyCardDecision(empty(), input(), [payment], [receipt], day);
  assert.throws(() => applyCardDecision(current, input(""), [payment], [receipt], day), rejects(409));
  const second = { ...payment, id: "second-payment" };
  assert.throws(() => applyCardDecision(current, { ...input(), revision: 1, transactionId: second.id }, [payment, second], [receipt], day), rejects(409));
});

test("rejects foreign days, unknown invoices/payments and ineligible payments", () => {
  assert.throws(() => applyCardDecision(empty(), { ...input(), businessDate: "1999-01-01" }, [payment], [receipt], day), rejects(400));
  assert.throws(() => applyCardDecision(empty(), input(), [payment], [receipt], "1999-01-01"), rejects(400));
  assert.throws(() => applyCardDecision(empty(), input("missing"), [payment], [receipt], day), rejects(400));
  const foreign = { ...receipt, timestamp: "1999-01-01T12:00:00Z" };
  assert.throws(() => applyCardDecision(empty(), input(invoiceKey(foreign)), [payment], [foreign], day), rejects(400));
  assert.throws(() => applyCardDecision(empty(), input(), [], [receipt], day), rejects(400));
  for (const invalid of [
    { ...payment, currency: "USD" }, { ...payment, status: "FAILED" },
    { ...payment, paymentType: "CASH" }, { ...payment, amount: 0 },
    { ...payment, amount: NaN }, { ...payment, timestamp: "1999-01-01T12:00:00Z" },
  ]) {
    assert.throws(() => applyCardDecision(empty(), input(), [invalid], [receipt], day), rejects(400));
  }
});

test("Berlin day boundaries include DST and ignore the host timezone", () => {
  assert.equal(berlinBusinessDate("2026-07-31T22:30:00Z"), "2026-08-01");
  for (const [date, start, end] of [
    ["2026-03-29T12:00:00Z", "2026-03-28T23:00:00.000Z", "2026-03-29T22:00:00.000Z"],
    ["2026-10-25T12:00:00Z", "2026-10-24T22:00:00.000Z", "2026-10-25T23:00:00.000Z"],
    ["2026-12-01T12:00:00Z", "2026-11-30T23:00:00.000Z", "2026-12-01T23:00:00.000Z"],
  ]) {
    const bounds = berlinDayBounds(new Date(date));
    assert.equal(bounds.start.toISOString(), start);
    assert.equal(bounds.end.toISOString(), end);
  }
});

test("encrypted DB reads survive a fresh reader; failures never delete decisions", async () => {
  await db.transaction(async transaction => {
    // Connection-local shadow table: no live settings can be read or changed.
    await transaction.execute(sql`CREATE TEMP TABLE app_settings (LIKE public.app_settings INCLUDING ALL) ON COMMIT DROP`);
    assert.deepEqual(await readCardReconciliation(day, transaction), empty());
    const assigned = await saveCardDecision(input(), [payment], [receipt], transaction);
    assert.deepEqual(await readCardReconciliation(day, transaction), assigned);
    const [row] = await transaction.select().from(appSettingsTable);
    assert.equal(row.encryptedValue.includes(payment.id), false);
    assert.equal(row.encryptedValue.startsWith("v1."), true);
    assert.equal(decrypt(row.encryptedValue), JSON.stringify(assigned));
    await assert.rejects(saveCardDecision(input(""), [payment], [receipt], transaction), rejects(409));
    assert.deepEqual(await readCardReconciliation(day, transaction), assigned);
    const excluded = await saveCardDecision(input("", 1), [payment], [receipt], transaction);
    assert.deepEqual(await readCardReconciliation(day, transaction), excluded);
    assert.deepEqual((await readCardReconciliation("1999-01-01", transaction)).decisions, []);
    await saveCardDecision({ ...input("", 2), invoiceKey: null }, [payment], [receipt], transaction);
    assert.deepEqual((await readCardReconciliation(day, transaction)).decisions, []);
    const key = `card_reconciliation:${day}`;
    const legacy = { businessDate: day, revision: 0, decisions: [{ transactionId: payment.id, invoiceKey: invoiceKey(receipt) }] };
    await transaction.update(appSettingsTable).set({ encryptedValue: encrypt(JSON.stringify(legacy)) }).where(eq(appSettingsTable.key, key));
    assert.deepEqual(await readCardReconciliation(day, transaction), legacy);
    const second = { ...receipt, bonNr: "second-persisted-invoice", brutto: 10 };
    const multi = await saveCardDecision({
      businessDate: day, revision: 0, transactionId: payment.id, invoiceKeys: [invoiceKey(receipt), invoiceKey(second)],
    }, [payment], [receipt, second], transaction);
    assert.deepEqual((await readCardReconciliation(day, transaction)).decisions[0].invoiceKeys, multi.decisions[0].invoiceKeys);
    await transaction.update(appSettingsTable).set({ encryptedValue: "corrupt" }).where(eq(appSettingsTable.key, key));
    await assert.rejects(readCardReconciliation(day, transaction));
    assert.equal((await transaction.select().from(appSettingsTable))[0].encryptedValue, "corrupt");
    await transaction.update(appSettingsTable).set({ encryptedValue: encrypt('{"invalid":true}') }).where(eq(appSettingsTable.key, key));
    await assert.rejects(readCardReconciliation(day, transaction));
  });
});

test("API removes only reconciliation password protection, keeping schema and day validation", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address() as { port: number };
  const send = (data: unknown) => fetch(`http://127.0.0.1:${address.port}/api/card-reconciliation`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  });
  try {
    assert.equal((await send({})).status, 400);
    assert.equal((await send({ ...input(), businessDate: "1999-01-01" })).status, 400);
    const response = await send({
      businessDate: day, revision: 0, transactionId: "nonexistent-test-payment", invoiceKeys: [],
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Kartenzahlung/);
    const settingsResponse = await fetch(`http://127.0.0.1:${address.port}/api/admin/sumup-api-key`, {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adminPassword: "wrong", apiKey: "test-only-invalid-api-key-1234567890" }),
    });
    assert.equal(settingsResponse.status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  }
});

test("multiple invoices persist as one decision and every invoice is protected against reuse", () => {
  const second = { ...receipt, bonNr: "second-bon", brutto: 20 };
  const multi = { businessDate: day, revision: 0, transactionId: payment.id,
    invoiceKeys: [invoiceKey(receipt), invoiceKey(second)] };
  const assigned = applyCardDecision(empty(), multi, [payment], [receipt, second], day);
  assert.deepEqual(assigned.decisions[0].invoiceKeys, multi.invoiceKeys);
  const nextPayment = { ...payment, id: "other-payment" };
  assert.throws(() => applyCardDecision(assigned, {
    ...multi, revision: 1, transactionId: nextPayment.id, invoiceKeys: [invoiceKey(second)],
  }, [payment, nextPayment], [receipt, second], day), rejects(409));
  const edited = applyCardDecision(assigned, { ...multi, revision: 1, invoiceKeys: [invoiceKey(second)] },
    [payment], [receipt, second], day);
  assert.deepEqual(edited.decisions[0].invoiceKeys, [invoiceKey(second)]);
  const reset = applyCardDecision(edited, { ...multi, revision: 2, invoiceKeys: null }, [payment], [receipt, second], day);
  assert.deepEqual(reset.decisions, []);
});

test("invalid or repeated invoices reject the whole group rather than partially saving", () => {
  const multi = { businessDate: day, revision: 0, transactionId: payment.id,
    invoiceKeys: [invoiceKey(receipt), "missing"] };
  assert.throws(() => applyCardDecision(empty(), multi, [payment], [receipt], day), rejects(400));
  assert.throws(() => applyCardDecision(empty(), { ...multi, invoiceKeys: [invoiceKey(receipt), invoiceKey(receipt)] },
    [payment], [receipt], day), rejects(400));
  assert.throws(() => applyCardDecision(empty(), { ...multi, invoiceKey: invoiceKey(receipt) },
    [payment], [receipt], day), rejects(400));
  assert.throws(() => applyCardDecision(empty(), { businessDate: day, revision: 0, transactionId: payment.id },
    [payment], [receipt], day), rejects(400));
});

test("concurrent devices serialize first writes and cannot assign an invoice twice", async () => {
  const schemaName = `reconciliation_test_${randomUUID().replaceAll("-", "")}`;
  const schema = sql.identifier(schemaName);
  await db.execute(sql`CREATE SCHEMA ${schema}`);
  try {
    await db.execute(sql`CREATE TABLE ${schema}.app_settings (LIKE public.app_settings INCLUDING ALL)`);
    const isolated = {
      transaction: (callback: Parameters<typeof db.transaction>[0]) => db.transaction(async transaction => {
        await transaction.execute(sql`SET LOCAL search_path TO ${schema}`);
        return callback(transaction);
      }),
    } as Pick<typeof db, "transaction">;
    const second = { ...payment, id: "second-device-payment" };
    const writes = await Promise.allSettled([
      saveCardDecision(input(), [payment, second], [receipt], isolated),
      saveCardDecision({ ...input(), transactionId: second.id }, [payment, second], [receipt], isolated),
    ]);
    assert.equal(writes.filter(write => write.status === "fulfilled").length, 1);
    const rejected = writes.find(write => write.status === "rejected") as PromiseRejectedResult;
    assert.ok(rejects(409)(rejected.reason));
    await isolated.transaction(async transaction => {
      const state = await readCardReconciliation(day, transaction);
      assert.equal(state.revision, 1);
      assert.equal(state.decisions.length, 1);
      const loser = state.decisions[0].transactionId === payment.id ? second.id : payment.id;
      await assert.rejects(saveCardDecision({ ...input(), revision: 1, transactionId: loser }, [payment, second], [receipt], transaction), rejects(409));
    });
  } finally {
    await db.execute(sql`DROP SCHEMA ${schema} CASCADE`);
  }
});

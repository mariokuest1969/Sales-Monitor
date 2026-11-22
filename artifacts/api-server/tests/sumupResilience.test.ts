import assert from "node:assert/strict";
import test, { after } from "node:test";
import { databasePoolLimits, db, pool } from "@workspace/db";
import { createSingleFlightCache } from "../src/lib/singleFlightCache";
import { readStoredSumupApiKey, invalidateSumupApiKeyCache } from "../src/lib/sumupCredentials";
import { fetchSumupHistory } from "../src/routes/sumup";
import { withRequestDeadline } from "../../umsatz-monitor/src/lib/requestDeadline";
import app from "../src/app";

after(() => pool.end());

test("concurrent credential reads share one load and expire without serving old values", async () => {
  let now = 0;
  let loads = 0;
  const cache = createSingleFlightCache(async () => ++loads, { now: () => now, ttlMs: 30, failureMs: 5 });
  assert.deepEqual(await Promise.all([cache.get(), cache.get(), cache.get()]), [1, 1, 1]);
  now = 29;
  assert.equal(await cache.get(), 1);
  now = 30;
  assert.equal(await cache.get(), 2);
});

test("failed reads cool down, never become missing configuration, and recover", async () => {
  let now = 0;
  let online = true;
  let loads = 0;
  const cache = createSingleFlightCache(async () => {
    loads++;
    if (!online) throw new Error("database unavailable");
    return "test-only-value";
  }, { now: () => now, ttlMs: 10, failureMs: 5 });
  await cache.get();
  online = false;
  now = 10;
  await assert.rejects(cache.get(), /database unavailable/);
  await assert.rejects(cache.get(), /database unavailable/);
  assert.equal(loads, 2);
  online = true;
  now = 15;
  assert.equal(await cache.get(), "test-only-value");
  assert.equal(loads, 3);
});

test("a late read cannot overwrite a newly saved credential cache entry", async () => {
  let resolve!: (value: string) => void;
  const cache = createSingleFlightCache(() => new Promise<string>(done => { resolve = done; }));
  const pending = cache.get();
  await Promise.resolve();
  cache.set("new-test-value");
  resolve("old-test-value");
  await pending;
  assert.equal(await cache.get(), "new-test-value");
});

test("database errors do not activate an environment fallback or delete stored credentials", async () => {
  process.env["DISABLE_STORED_APP_SETTINGS"] = "0";
  process.env["SUMUP_API_KEY"] = "test-only-fallback";
  try {
    const unavailable = { select() { throw new Error("database unavailable"); } } as unknown as Pick<typeof db, "select">;
    await assert.rejects(readStoredSumupApiKey(unavailable), /database unavailable/);
    const unreadable = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ encryptedValue: "corrupt" }] }) }) }),
    } as unknown as Pick<typeof db, "select">;
    await assert.rejects(readStoredSumupApiKey(unreadable));
    const absent = {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    } as unknown as Pick<typeof db, "select">;
    assert.equal(await readStoredSumupApiKey(absent), "test-only-fallback");
  } finally {
    process.env["DISABLE_STORED_APP_SETTINGS"] = "1";
    delete process.env["SUMUP_API_KEY"];
  }
});

test("database acquisition, SQL and abandoned transactions have finite ordered limits", () => {
  assert.equal(databasePoolLimits.connectionTimeoutMillis, 5_000);
  assert.ok(databasePoolLimits.statement_timeout < databasePoolLimits.query_timeout);
  assert.ok(databasePoolLimits.idle_in_transaction_session_timeout <= 15_000);
  assert.ok(pool.listenerCount("error") > 0);
  assert.doesNotThrow(() => pool.emit("error", Object.assign(new Error("test idle socket"), { code: "TEST" })));
});

test("SumUp status and transactions fail explicitly rather than returning disconnected or zero on DB errors", async () => {
  const originalSelect = db.select;
  const originalFetch = globalThis.fetch;
  process.env["DISABLE_STORED_APP_SETTINGS"] = "0";
  let dbReads = 0;
  db.select = (() => { dbReads++; throw new Error("simulated database outage"); }) as typeof db.select;
  invalidateSumupApiKeyCache();
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const { port } = server.address() as { port: number };
  try {
    for (const endpoint of ["auth/sumup/status", "sumup/transactions"]) {
      const response = await originalFetch(`http://127.0.0.1:${port}/api/${endpoint}`);
      assert.equal(response.status, 503);
      const data = await response.json();
      assert.ok(data.error);
      assert.equal("transactions" in data, false);
      assert.equal("connected" in data, false);
    }
    assert.equal(dbReads, 1);
  } finally {
    db.select = originalSelect;
    invalidateSumupApiKeyCache();
    process.env["DISABLE_STORED_APP_SETTINGS"] = "1";
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("paginated SumUp reads use one deadline for the entire result, not one per page", async () => {
  let firstSignal: AbortSignal | null | undefined;
  let calls = 0;
  const request: typeof fetch = async (_input, options) => {
    calls++;
    assert.ok(options?.signal);
    if (calls === 1) firstSignal = options.signal;
    else assert.equal(options.signal, firstSignal);
    return Response.json({ items: [], links: calls === 1 ? [{ rel: "next", href: "?oldest_ref=cursor" }] : [] });
  };
  await fetchSumupHistory("test-only-key", {
    start: new Date("2026-11-22T00:00:00Z"), end: new Date("2026-11-23T00:00:00Z"),
  }, request);
  assert.equal(calls, 2);
});

test("browser deadlines abort a stalled request and propagate query cancellation", async () => {
  const hanging = (signal: AbortSignal) => new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new Error("aborted"));
    else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  await assert.rejects(withRequestDeadline(hanging, undefined, 10), /aborted/);
  const outer = new AbortController();
  const request = withRequestDeadline(hanging, outer.signal, 5_000);
  outer.abort();
  await assert.rejects(request, /aborted/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { appendArchiveCsv, archiveColumns, enqueueRecords, parseArchiveCsv, type ArchiveEvent, type ArchiveQueue, type ArchiveRecord } from "../src/lib/monthlyArchiveCsv";
import { appendMonthlyFile, createMonthlyDropboxStorage, type VersionedArchiveStorage } from "../src/lib/monthlyArchiveDropbox";
import { flushMonthlyArchive, startMonthlyArchiveScheduler } from "../src/lib/monthlyArchive";
import { collectMonthlyJournalRecords } from "../src/lib/monthlyArchiveSnapshot";

const record = (id = "one", day = "2026-10-18", text = "Original"): ArchiveRecord => ({
  month: day.slice(0, 7), table: "journal", id, values: [day, "Bonpos", text],
});
const initial = (): ArchiveQueue => ({ latest: {}, pending: [] });
const events = (rows: ArchiveRecord[] = [record()]) =>
  enqueueRecords(initial(), rows, "2026-10-18T12:00:00.000Z").pending;

test("unchanged observations and restarts add no duplicate records", () => {
  const first = enqueueRecords(initial(), [record()], "first");
  const afterUpload = JSON.parse(JSON.stringify({ ...first, pending: [] }));
  const retry = enqueueRecords(afterUpload, [record()], "later");
  assert.equal(retry.pending.length, 0);
  assert.equal(Object.keys(retry.latest).length, 1);
});

test("changed and reverted values append distinct versions, retaining the originals", () => {
  let queue = enqueueRecords(initial(), [record()], "first");
  queue = enqueueRecords(queue, [record("one", "2026-10-18", "Correction")], "second");
  queue = enqueueRecords(queue, [record()], "third");
  assert.equal(queue.pending.length, 3);
  assert.equal(new Set(queue.pending.map(event => event.version)).size, 3);
  assert.equal(queue.pending[0].values[2], "Original");
});

test("CSV is Excel compatible and preserves multiline quotes, signed amounts and Unicode", () => {
  const batch = events([record("one", "2026-10-18", 'Käse;"Getränk"\nzweite Zeile'), record("two", "2026-10-18", "-12,50")]);
  const text = appendArchiveCsv(null, "journal", batch)!;
  assert.ok(text.startsWith("\uFEFF"));
  const rows = parseArchiveCsv(text);
  assert.equal(rows[1][5], 'Käse;"Getränk"\nzweite Zeile');
  assert.equal(rows[2][5], "-12,50");
  assert.equal(rows[0].length, archiveColumns.journal.length + 3);
});

test("untrusted formula-like text is inert in Excel", () => {
  const text = appendArchiveCsv(null, "journal", events([record("one", "2026-10-18", "=HYPERLINK(\"evil\")")]))!;
  assert.equal(parseArchiveCsv(text)[1][5], "'=HYPERLINK(\"evil\")");
});

test("uploaded event retries are idempotent and existing bytes are retained", () => {
  const first = appendArchiveCsv(null, "journal", events())!;
  assert.equal(appendArchiveCsv(first, "journal", events()), null);
  const next = appendArchiveCsv(first, "journal", events([record("two")]))!;
  assert.ok(next.startsWith(first));
  assert.equal(parseArchiveCsv(next).length, 3);
});

test("truncated or foreign CSV schemas are never replaced", () => {
  assert.throws(() => appendArchiveCsv('"other";"columns"\r\n', "journal", events()), /schema/);
  assert.throws(() => parseArchiveCsv('"unfinished'), /Truncated/);
  assert.throws(() => parseArchiveCsv('"one"x;two'), /Malformed/);
});

test("optimistic revision conflicts reload and preserve another writer's rows", async () => {
  const other = events([record("other")]);
  let text: string | null = null, writes = 0;
  const storage: VersionedArchiveStorage = {
    async read() { return text ? { text, rev: "revision-2" } : null; },
    async write(_path, next, rev) {
      writes++;
      if (writes === 1) {
        text = appendArchiveCsv(null, "journal", other);
        return "conflict";
      }
      assert.equal(rev, "revision-2");
      text = next; return "ok";
    },
  };
  await appendMonthlyFile(storage, "/month.csv", "journal", events());
  assert.equal(writes, 2);
  assert.equal(parseArchiveCsv(text!).length, 3);
});

test("persistent conflicts never acknowledge pending events", async () => {
  let ack = false;
  await assert.rejects(flushMonthlyArchive({
    async read() { return null; }, async write() { return "conflict"; },
  }, {
    async pending() { return [{ month: "2026-10", events: events() }]; },
    async acknowledge() { ack = true; },
  }), /concurrent changes/);
  assert.equal(ack, false);
});

test("partial flush only acknowledges files that were safely uploaded", async () => {
  const acked: string[] = [];
  const batch = [...events(), ...events([{ month: "2026-10", table: "gaeste", id: "guest", values: ["2026-10-18", "Confirmed"] }])];
  await assert.rejects(flushMonthlyArchive({
    async read(file) { if (file.endsWith("gaeste_v1.csv")) throw new Error("offline"); return null; },
    async write() { return "ok"; },
  }, {
    async pending() { return [{ month: "2026-10", events: batch }]; },
    async acknowledge(_month, versions) { acked.push(...versions); },
  }), /offline/);
  assert.deepEqual(acked, [batch[0].version]);
});

test("monthly paths rotate by source month, not by the date of a retry", async () => {
  const paths: string[] = [];
  await flushMonthlyArchive({
    async read() { return null; },
    async write(file) { paths.push(file); return "ok"; },
  }, {
    async pending() { return [{ month: "2026-09", events: events([record("old", "2026-09-30")]) }, { month: "2026-10", events: events() }]; },
    async acknowledge() {},
  });
  assert.ok(paths[0].includes("/Monatsarchiv/2026-09/journal_v1.csv"));
  assert.ok(paths[1].includes("/Monatsarchiv/2026-10/journal_v1.csv"));
});

test("journal fixture is assigned to its original date rather than today's month", () => {
  const rows = collectMonthlyJournalRecords(new Date("2026-10-19T12:00:00Z"));
  assert.ok(rows.some(row => row.table === "rechnungen"));
  assert.ok(rows.some(row => row.table === "bonpositionen"));
  assert.ok(rows.some(row => row.table === "tageswerte" && row.month === "2026-07"));
  const vouchers = rows.find(row => row.table === "gutscheine");
  assert.ok(vouchers);
  assert.deepEqual(vouchers.values.slice(1, 4), ["0,00", "0,00", "0,00"]);
  for (const row of rows) assert.equal(row.values.length, archiveColumns[row.table].length);
});

test("separate voucher snapshots append without changing existing daily-value columns", () => {
  const rows = collectMonthlyJournalRecords(new Date("2026-10-19T12:00:00Z"));
  const vouchers = rows.filter(row => row.table === "gutscheine");
  const csv = appendArchiveCsv(null, "gutscheine", events(vouchers))!;
  const parsed = parseArchiveCsv(csv);
  assert.ok(parsed[0].includes("Verkauft Artikel 9002 (EUR)"));
  assert.ok(parsed[0].includes("Eingelöst Artikel 9003 (EUR)"));
  assert.equal(archiveColumns.tageswerte.length, 14);
  assert.equal(appendArchiveCsv(csv, "gutscheine", events(vouchers)), null);
});

test("scheduler flushes the durable backlog even when capture fails and retries", async () => {
  let flushed = 0, failures = 0;
  const scheduler = startMonthlyArchiveScheduler({
    startImmediately: false, async capture() { throw new Error("capture failed"); },
    async flush() { flushed++; }, onError(_error, count) { failures = count; },
  });
  try { await scheduler.tick(); await scheduler.tick(); }
  finally { scheduler.stop(); }
  assert.equal(flushed, 2);
  assert.equal(failures, 2);
});

test("scheduler does not run overlapping uploads within the same process", async () => {
  let calls = 0, release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const scheduler = startMonthlyArchiveScheduler({
    startImmediately: false, async capture() { calls++; await wait; }, async flush() {},
  });
  try {
    const first = scheduler.tick();
    await scheduler.tick();
    release(); await first;
    assert.equal(calls, 1);
  } finally { scheduler.stop(); }
});

test("Dropbox writes use add for creation and strict revision updates, never overwrite", async () => {
  const originalFetch = globalThis.fetch;
  const commits: Record<string, unknown>[] = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("get_temporary_link")) return Response.json({
      link: "https://download.test/file", metadata: { rev: "r1", size: 1 },
    });
    if (String(url) === "https://download.test/file") return new Response("test");
    const commit = JSON.parse((init!.headers as Record<string, string>)["Dropbox-API-Arg"]);
    commits.push(commit);
    return Response.json({});
  };
  try {
    const storage = await createMonthlyDropboxStorage({ accessToken: "fake-test-token" });
    assert.equal((await storage.read("/month.csv"))?.rev, "r1");
    await storage.write("/month.csv", "next", "r1");
    await storage.write("/new.csv", "new", null);
    assert.deepEqual(commits[0].mode, { ".tag": "update", update: "r1" });
    assert.deepEqual(commits[1].mode, { ".tag": "add" });
    assert.equal(commits[0].strict_conflict, true);
    assert.equal(commits[1].autorename, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("only an explicit Dropbox not-found is interpreted as a new file", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const storage = await createMonthlyDropboxStorage({ accessToken: "fake-test-token" });
    globalThis.fetch = async () => Response.json({ error_summary: "path/not_found/..." }, { status: 409 });
    assert.equal(await storage.read("/new.csv"), null);
    globalThis.fetch = async () => Response.json({ error_summary: "path/not_file/..." }, { status: 409 });
    await assert.rejects(storage.read("/folder"), /rejected/);
    globalThis.fetch = async () => new Response("", { status: 401 });
    await assert.rejects(storage.read("/month.csv"), /failed/);
  } finally { globalThis.fetch = originalFetch; }
});

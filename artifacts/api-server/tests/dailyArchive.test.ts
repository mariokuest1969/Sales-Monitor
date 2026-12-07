import assert from "node:assert/strict";
import { after, describe, test, mock } from "node:test";
import { cardReconciliationCsvRows, invoiceKey, reconcileCards } from "@workspace/umsatz-reporting";
import { parseRechnungen } from "../src/lib/journalParser";
import { readCardReconciliation } from "../src/lib/cardReconciliation";
import type { SumupTx } from "../src/routes/sumup";

import {
  runDailyArchiveUpload,
  startDailyArchiveScheduler,
  type DailyArchiveSources,
} from "../src/lib/dailyArchive";

// A missed injection must fail locally, never contact Dropbox or SumUp.
mock.method(globalThis, "fetch", async () => {
  throw new Error("Network access is forbidden in archive tests");
});

const noExternalData: DailyArchiveSources = {
  fetchTransactions: async () => [],
  readReconciliation: async businessDate => ({ businessDate, revision: 0, decisions: [] }),
};

const quietLogger = {
  info: () => undefined,
  error: () => undefined,
};

function fakeTimer() {
  return {
    setIntervalFn: () => 0 as unknown as ReturnType<typeof setInterval>,
    intervalMs: 15_000,
  };
}

function localZipEntries(buffer: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 4 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const filenameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const filenameStart = offset + 30;
    const dataStart = filenameStart + filenameLength + extraLength;

    assert.equal(method, 0);
    const filename = buffer.subarray(filenameStart, dataStart).subarray(0, filenameLength).toString("utf8");
    const content = buffer.subarray(dataStart, dataStart + compressedSize).toString("utf8");
    entries.set(filename, content);
    offset = dataStart + compressedSize;
  }

  assert.equal(buffer.readUInt32LE(offset), 0x02014b50);
  const endRecordOffset = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(endRecordOffset > offset);
  assert.equal(buffer.readUInt16LE(endRecordOffset + 8), entries.size);
  assert.equal(buffer.readUInt16LE(endRecordOffset + 10), entries.size);
  return entries;
}

describe("daily archive safeguards", () => {
  const timers: Array<{ stop: () => void }> = [];

  after(() => {
    for (const timer of timers) timer.stop();
  });

  test("runs at 23:59 Europe/Berlin in summer and winter time", async () => {
    let now = new Date("2026-07-31T21:58:00.000Z");
    const uploads: string[] = [];
    const scheduler = startDailyArchiveScheduler({
      now: () => now,
      upload: async (scheduledAt) => {
        uploads.push(scheduledAt.toISOString());
        return "test/archive.zip";
      },
      logger: quietLogger,
      ...fakeTimer(),
      startImmediately: false,
    });
    timers.push(scheduler);

    await scheduler.checkNow();
    assert.deepEqual(uploads, []);

    now = new Date("2026-07-31T21:59:00.000Z");
    await scheduler.checkNow();
    assert.deepEqual(uploads, ["2026-07-31T21:59:00.000Z"]);

    now = new Date("2026-12-01T22:59:00.000Z");
    await scheduler.checkNow();
    assert.deepEqual(uploads, [
      "2026-07-31T21:59:00.000Z",
      "2026-12-01T22:59:00.000Z",
    ]);
  });

  test("logs a Dropbox error and retries the same date later", async () => {
    let attempts = 0;
    const errors: Array<{ context: Record<string, unknown>; message: string }> = [];
    const scheduler = startDailyArchiveScheduler({
      now: () => new Date("2026-08-30T21:59:00.000Z"),
      upload: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("simulated Dropbox outage");
        return "test/archive.zip";
      },
      logger: {
        info: () => undefined,
        error: (context: Record<string, unknown>, message: string) => errors.push({ context, message }),
      },
      ...fakeTimer(),
      startImmediately: false,
    });
    timers.push(scheduler);

    await scheduler.checkNow();
    assert.equal(attempts, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.message, "Daily Umsatz archive upload failed");
    assert.deepEqual(
      {
        scheduledDate: errors[0]?.context["scheduledDate"],
        time: errors[0]?.context["time"],
        timeZone: errors[0]?.context["timeZone"],
      },
      {
        scheduledDate: "2026-08-30",
        time: "23:59",
        timeZone: "Europe/Berlin",
      },
    );
    assert.ok(errors[0]?.context["err"] instanceof Error);

    await scheduler.checkNow();
    assert.equal(attempts, 2);
    assert.equal(errors.length, 1);
  });

  test("alerts once when consecutive failures reach the configured threshold", async () => {
    const alerts: Array<{ context: Record<string, unknown>; message: string }> = [];
    const scheduler = startDailyArchiveScheduler({
      now: () => new Date("2026-08-30T21:59:00.000Z"),
      upload: async () => {
        throw new Error("simulated persistent Dropbox outage");
      },
      logger: quietLogger,
      failureAlertThreshold: 2,
      operatorAlert: (context, message) => alerts.push({ context, message }),
      ...fakeTimer(),
      startImmediately: false,
    });
    timers.push(scheduler);

    await scheduler.checkNow();
    assert.equal(alerts.length, 0);

    await scheduler.checkNow();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]?.message, "OPERATOR ALERT: Daily Umsatz archive upload keeps failing");
    assert.equal(alerts[0]?.context["consecutiveFailures"], 2);
    assert.equal(alerts[0]?.context["failureAlertThreshold"], 2);

    await scheduler.checkNow();
    assert.equal(alerts.length, 1);
  });

  test("a successful upload resets failure counting and duplicate suppression", async () => {
    let now = new Date("2026-08-30T21:59:00.000Z");
    let shouldFail = true;
    const alerts: Array<Record<string, unknown>> = [];
    const scheduler = startDailyArchiveScheduler({
      now: () => now,
      upload: async () => {
        if (shouldFail) throw new Error("simulated Dropbox outage");
        return "test/archive.zip";
      },
      logger: quietLogger,
      failureAlertThreshold: 2,
      operatorAlert: (context) => alerts.push(context),
      ...fakeTimer(),
      startImmediately: false,
    });
    timers.push(scheduler);

    await scheduler.checkNow();
    await scheduler.checkNow();
    assert.equal(alerts.length, 1);

    shouldFail = false;
    await scheduler.checkNow();

    now = new Date("2026-08-31T21:59:00.000Z");
    shouldFail = true;
    await scheduler.checkNow();
    await scheduler.checkNow();
    assert.equal(alerts.length, 2);
    assert.equal(alerts[1]?.["consecutiveFailures"], 2);
  });

  test("uploads a valid ZIP containing the expected CSV files", async () => {
    let uploadedPath = "";
    let uploadedContent: Buffer | undefined;

    const destinationPath = await runDailyArchiveUpload(
      new Date("2026-07-31T21:59:12.000Z"),
      async (destination, content) => {
        uploadedPath = destination;
        uploadedContent = content;
      },
      noExternalData,
    );

    assert.equal(destinationPath, uploadedPath);
    assert.match(destinationPath, /umsatz_monitor_2026-07-31_23-59-12\.zip$/);
    assert.ok(uploadedContent);

    const entries = localZipEntries(uploadedContent);
    assert.deepEqual([...entries.keys()].sort(), [
      "bon_feed.csv",
      "offene_rechnungen.csv",
      "rechnungsjournal.csv",
      "tagesabschluss_2026-07-31.csv",
    ]);
    assert.match(entries.get("tagesabschluss_2026-07-31.csv") ?? "", /"Tagesabschluss";"Test Bistro";"31\.07\.2026"/);
    assert.match(entries.get("tagesabschluss_2026-07-31.csv") ?? "", /"11:00–15:00"/);
    assert.match(entries.get("tagesabschluss_2026-07-31.csv") ?? "", /"15:00–17:00"/);
    assert.match(entries.get("tagesabschluss_2026-07-31.csv") ?? "", /"17:00–Tagesende"/);
    assert.match(entries.get("tagesabschluss_2026-07-31.csv") ?? "", /"Gutschein \/ steuerfrei \(%\)"/);
    const summaryCsv = entries.get("tagesabschluss_2026-07-31.csv") ?? "";
    assert.match(summaryCsv, /"Gutscheine verkauft \(Artikel 9002\)";"0,00";"Nur zur Information; nicht in der Gesamtsumme verrechnet"/);
    assert.match(summaryCsv, /"Gutscheine eingelöst \(Artikel 9003\)";"0,00";"Nur zur Information; nicht in der Gesamtsumme verrechnet"/);
    assert.match(summaryCsv, /"Gesamtsumme Zahlungsstatus";"123,45"/);
    assert.match(entries.get("bon_feed.csv") ?? "", /"Artikel A"/);
    assert.match(entries.get("rechnungsjournal.csv") ?? "", /"Kartenzahlung"/);
    assert.match(entries.get("offene_rechnungen.csv") ?? "", /"T2"/);
  });

  test("daily summary leaves disconnected SumUp and its control total unavailable", async () => {
    let uploaded: Buffer | undefined;
    await runDailyArchiveUpload(new Date("2026-07-31T21:59:12.000Z"),
      async (_destination, content) => { uploaded = content; },
      { ...noExternalData, isSumupConnected: async () => false });
    const csv = localZipEntries(uploaded!).get("tagesabschluss_2026-07-31.csv")!;
    assert.match(csv, /"Kartenzahlungen \(SumUp\)";"Nicht verfügbar"/);
    assert.match(csv, /"Gesamtsumme Zahlungsstatus";"Nicht verfügbar"/);
    assert.match(csv, /"Gutscheine verkauft \(Artikel 9002\)";"0,00"/);
  });

  test("suppresses overlapping uploads and subsequent uploads after success", async () => {
    let attempts = 0;
    let finish!: () => void;
    const scheduler = startDailyArchiveScheduler({
      now: () => new Date("2026-07-31T21:59:00Z"),
      upload: async () => {
        attempts++;
        await new Promise<void>(resolve => { finish = resolve; });
        return "test/archive.zip";
      },
      logger: quietLogger,
      ...fakeTimer(),
      startImmediately: false,
    });
    timers.push(scheduler);
    const pending = scheduler.checkNow();
    await scheduler.checkNow();
    assert.equal(attempts, 1);
    finish();
    await pending;
    await scheduler.checkNow();
    assert.equal(attempts, 1);
  });
});

const archiveNow = new Date("2026-07-31T21:59:12Z");
const receipt = () => {
  const invoice = parseRechnungen()[0];
  assert.equal(invoice.bonNr, "bon-1");
  assert.equal(invoice.brutto, 20);
  return invoice;
};
const payment = (values: Partial<SumupTx> = {}): SumupTx => ({
  id: "archive-payment", transaction_code: "test-code", amount: 25,
  currency: "EUR", status: "SUCCESSFUL", timestamp: "2026-07-31T19:10:00Z",
  payment_type: "POS", ...values,
});

async function archiveCsv(
  payments: SumupTx[],
  decisions: Array<{ transactionId: string; invoiceKey: string }> = [],
  now = archiveNow,
) {
  let uploaded: Buffer | undefined;
  const reads: string[] = [];
  const ranges: Array<{ start: Date; end: Date }> = [];
  await runDailyArchiveUpload(now, async (_, buffer) => { uploaded = buffer; }, {
    fetchTransactions: async range => {
      assert.ok(range);
      ranges.push(range);
      return payments;
    },
    readReconciliation: async businessDate => {
      reads.push(businessDate);
      return { businessDate, revision: 3, decisions };
    },
  });
  assert.ok(uploaded);
  const csv = localZipEntries(uploaded).get("sumup_transaktionen.csv");
  // CSV values can contain quoted invoice numbers; decode rather than splitting cells.
  const rows = csv?.replace(/^\uFEFF/, "").split("\r\n").map(line =>
    [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(match => match[1].replaceAll('""', '"')));
  return { csv, rows, reads, ranges };
}

describe("daily archive saved card reconciliation", () => {
  test("uses the same automatic suggestion and CSV columns as dashboard exports", async () => {
    const tx = payment();
    const { csv, rows, reads, ranges } = await archiveCsv([tx]);
    const dashboardRows = cardReconciliationCsvRows(reconcileCards(
      [{ ...tx, paymentType: tx.payment_type }], [receipt()],
    ));
    assert.deepEqual(rows, dashboardRows);
    assert.ok(csv?.startsWith("\uFEFF"));
    assert.ok(csv?.includes("\r\n"));
    assert.deepEqual(rows?.[1], ["21:10:00", "POS", "SUCCESSFUL", "25,00", "bon-1", "T1", "20,00", "5,00", "Automatischer Vorschlag", ""]);
    assert.deepEqual(reads, ["2026-07-31"]);
    assert.equal(ranges[0].start.toISOString(), "2026-07-30T22:00:00.000Z");
    assert.equal(ranges[0].end.toISOString(), "2026-07-31T22:00:00.000Z");
  });

  test("exports saved manual assignments even outside the suggestion time window", async () => {
    const tx = payment({ timestamp: "2026-07-31T15:00:00Z", amount: 23.42 });
    const { rows } = await archiveCsv([tx], [{ transactionId: tx.id, invoiceKey: invoiceKey(receipt()) }]);
    assert.deepEqual(rows?.[1], ["17:00:00", "POS", "SUCCESSFUL", "23,42", "bon-1", "T1", "20,00", "3,42", "Manuell", ""]);
    assert.deepEqual(rows?.[2], ["", "", "Gesamt", "23,42", "", "", "20,00", "3,42", "Nur zugeordnete Rechnungen / Trinkgeld", "0,00"]);
  });

  test("keeps explicit exclusions visible without invoice or tip amounts", async () => {
    const { rows } = await archiveCsv([payment()], [{ transactionId: "archive-payment", invoiceKey: "" }]);
    assert.deepEqual(rows?.[1], ["21:10:00", "POS", "SUCCESSFUL", "25,00", "", "", "", "", "Ausgeschlossen", ""]);
    assert.deepEqual(rows?.[2], ["", "", "Gesamt", "25,00", "", "", "0,00", "0,00", "Nur zugeordnete Rechnungen / Trinkgeld", "0,00"]);
    assert.deepEqual(rows?.[3], ["", "", "Nicht zugeordnet", "25,00", "", "", "", "", "1 Zahlungen", ""]);
  });

  test("marks a vanished invoice explicitly and never replaces it with an automatic match", async () => {
    const missing = invoiceKey({ ...receipt(), bonNr: "vanished" });
    const { rows } = await archiveCsv([payment()], [{ transactionId: "archive-payment", invoiceKey: missing }]);
    assert.deepEqual(rows?.[1], ["21:10:00", "POS", "SUCCESSFUL", "25,00", "", "", "", "", "Gespeicherte Rechnung nicht verfügbar", ""]);
    assert.equal(rows?.[2][6], "0,00");
    assert.equal(rows?.[2][7], "0,00");
  });

  test("exports negative differences as shortfalls and zero differences as zero tips", async () => {
    const decisions = [{ transactionId: "archive-payment", invoiceKey: invoiceKey(receipt()) }];
    const shortfall = await archiveCsv([payment({ amount: 18.75 })], decisions);
    assert.equal(shortfall.rows?.[1][7], "");
    assert.equal(shortfall.rows?.[1][9], "-1,25");
    assert.equal(shortfall.rows?.[2][7], "0,00");
    assert.equal(shortfall.rows?.[2][9], "-1,25");
    const exact = await archiveCsv([payment({ amount: 20 })], decisions);
    assert.equal(exact.rows?.[1][7], "0,00");
    assert.equal(exact.rows?.[1][9], "");
  });

  test("leaves competing payments and unmatched payments out of invoice/tip totals", async () => {
    const { rows } = await archiveCsv([
      payment(), payment({ id: "competing", amount: 22 }),
      payment({ id: "unmatched", timestamp: "2026-07-31T15:00:00Z", amount: 100 }),
    ]);
    assert.equal(rows?.filter(row => row[8] === "Nicht zugeordnet").length, 3);
    assert.equal(rows?.at(-2)?.[3], "147,00");
    assert.equal(rows?.at(-2)?.[6], "0,00");
    assert.equal(rows?.at(-2)?.[7], "0,00");
    assert.equal(rows?.at(-1)?.[3], "147,00");
  });

  test("reserves manually assigned invoices against automatic reuse", async () => {
    const { rows } = await archiveCsv(
      [payment(), payment({ id: "manual", timestamp: "2026-07-31T15:00:00Z" })],
      [{ transactionId: "manual", invoiceKey: invoiceKey(receipt()) }],
    );
    assert.equal(rows?.filter(row => row[4] === "bon-1").length, 1);
    assert.equal(rows?.at(-2)?.[6], "20,00");
    assert.equal(rows?.at(-2)?.[7], "5,00");
    assert.equal(rows?.at(-1)?.[3], "25,00");
  });

  test("reads the archived Berlin day, not today or the UTC calendar day", async () => {
    const { rows, reads, ranges } = await archiveCsv([
      payment({ timestamp: "2026-07-30T22:05:00Z" }),
      payment({ id: "previous", timestamp: "2026-07-30T21:59:00Z" }),
      payment({ id: "next", timestamp: "2026-07-31T22:00:00Z" }),
    ], [], new Date("2026-07-30T22:30:00Z"));
    assert.deepEqual(reads, ["2026-07-31"]);
    assert.equal(ranges[0].start.toISOString(), "2026-07-30T22:00:00.000Z");
    assert.equal(rows?.length, 4);
    assert.equal(rows?.[1][0], "00:05:00");
    assert.equal(rows?.[1][8], "Nicht zugeordnet");
  });

  test("does not match another day's saved invoice and uses winter boundaries", async () => {
    const { rows, reads, ranges } = await archiveCsv(
      [payment({ timestamp: "2026-12-01T20:10:00Z" })],
      [{ transactionId: "archive-payment", invoiceKey: invoiceKey(receipt()) }],
      new Date("2026-12-01T22:59:00Z"),
    );
    assert.deepEqual(reads, ["2026-12-01"]);
    assert.equal(ranges[0].start.toISOString(), "2026-11-30T23:00:00.000Z");
    assert.equal(ranges[0].end.toISOString(), "2026-12-01T23:00:00.000Z");
    assert.equal(rows?.[1][8], "Gespeicherte Rechnung nicht verfügbar");
    assert.equal(rows?.[1][7], "");
  });

  test("no payments still produces the existing archive files without an empty SumUp file", async () => {
    const { csv, reads } = await archiveCsv([]);
    assert.equal(csv, undefined);
    assert.deepEqual(reads, ["2026-07-31"]);
  });

  test("unreadable, unavailable or wrong-day decisions abort before uploading", async () => {
    // Exercise the real strict decoder without reading any live database rows.
    const corruptDatabase = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ encryptedValue: "corrupt-test-only" }] }),
        }),
      }),
    } as unknown as Parameters<typeof readCardReconciliation>[1];
    for (const readReconciliation of [
      async (day: string) => readCardReconciliation(day, corruptDatabase),
      async () => { throw new Error("simulated database outage"); },
      async () => ({ businessDate: "1999-01-01", revision: 0, decisions: [] }),
    ]) {
      let uploads = 0;
      let paymentReads = 0;
      await assert.rejects(runDailyArchiveUpload(archiveNow, async () => { uploads++; }, {
        fetchTransactions: async () => { paymentReads++; return [payment()]; },
        readReconciliation,
      }));
      assert.equal(uploads, 0);
      assert.equal(paymentReads, 0);
    }
  });

  test("failed strict reads can retry successfully without bypassing scheduler safeguards", async () => {
    let reads = 0;
    let uploads = 0;
    const scheduler = startDailyArchiveScheduler({
      now: () => archiveNow,
      upload: now => runDailyArchiveUpload(now, async () => { uploads++; }, {
        fetchTransactions: async () => [payment()],
        readReconciliation: async businessDate => {
          reads++;
          if (reads === 1) throw new Error("simulated unreadable decisions");
          return { businessDate, revision: 1, decisions: [{ transactionId: "archive-payment", invoiceKey: "" }] };
        },
      }),
      logger: quietLogger,
      ...fakeTimer(),
      startImmediately: false,
    });
    try {
      await scheduler.checkNow();
      assert.equal(uploads, 0);
      await scheduler.checkNow();
      await scheduler.checkNow();
      assert.equal(uploads, 1);
      assert.equal(reads, 2);
    } finally {
      scheduler.stop();
    }
  });
});
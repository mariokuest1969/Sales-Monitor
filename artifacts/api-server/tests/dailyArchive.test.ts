import assert from "node:assert/strict";
import { after, describe, test } from "node:test";

import {
  runDailyArchiveUpload,
  startDailyArchiveScheduler,
} from "../src/lib/dailyArchive";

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
    assert.match(entries.get("bon_feed.csv") ?? "", /"Artikel A"/);
    assert.match(entries.get("rechnungsjournal.csv") ?? "", /"Kartenzahlung"/);
    assert.match(entries.get("offene_rechnungen.csv") ?? "", /"T2"/);
  });
});
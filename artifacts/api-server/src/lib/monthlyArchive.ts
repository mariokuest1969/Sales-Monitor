import path from "node:path";
import { getDropboxSourcePath } from "./dropboxSync";
import { logger, logOperatorAlert } from "./logger";
import { acknowledgeMonthlyRecords, pendingMonthlyRecords } from "./monthlyArchiveStore";
import { appendMonthlyFile, createMonthlyDropboxStorage, type VersionedArchiveStorage } from "./monthlyArchiveDropbox";
import { captureMonthlyJournal, captureMonthlyPayments } from "./monthlyArchiveSnapshot";

export async function flushMonthlyArchive(
  storage?: VersionedArchiveStorage,
  store = { pending: pendingMonthlyRecords, acknowledge: acknowledgeMonthlyRecords },
): Promise<void> {
  const source = getDropboxSourcePath();
  if (!source) throw new Error("Dropbox journal path required for monthly archive");
  const pending = await store.pending();
  if (!pending.length) return;
  const destination = storage ?? await createMonthlyDropboxStorage();
  for (const batch of pending) {
    const tables = [...new Set(batch.events.map(event => event.table))];
    for (const table of tables) {
      const events = batch.events.filter(event => event.table === table);
      const file = path.posix.join(path.posix.dirname(source), "Monatsarchiv", batch.month, `${table}_v1.csv`);
      await appendMonthlyFile(destination, file, table, events);
      // Ack only events in this uploaded batch; concurrent captures remain queued.
      await store.acknowledge(batch.month, new Set(events.map(event => event.version)));
      logger.info({ month: batch.month, table, entries: events.length }, "Monthly Dropbox archive synchronized");
    }
  }
}

export interface MonthlyArchiveSchedulerOptions {
  capture?: () => Promise<void>;
  flush?: () => Promise<void>;
  onError?: (error: unknown, failures: number) => void;
  intervalMs?: number;
  startImmediately?: boolean;
}

export function startMonthlyArchiveScheduler(options: MonthlyArchiveSchedulerOptions = {}) {
  let running = false, failures = 0;
  const capture = options.capture ?? (async () => {
    // Even if a source fails, already durable pending entries must still be flushed.
    const results = await Promise.allSettled([captureMonthlyJournal(), captureMonthlyPayments()]);
    const failure = results.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  });
  const flush = options.flush ?? (() => flushMonthlyArchive());
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      let captureError: unknown;
      try { await capture(); } catch (error) { captureError = error; }
      await flush();
      if (captureError) throw captureError;
      failures = 0;
    } catch (error) {
      failures++;
      if (options.onError) options.onError(error, failures);
      else {
        logger.error({ err: error, failures }, "Monthly archive failed; unacknowledged entries retained for retry");
        if (failures === 3) logOperatorAlert({ failures }, "Monthly Dropbox archive repeatedly failing");
      }
    } finally { running = false; }
  };
  const timer = setInterval(() => { void tick(); }, options.intervalMs ?? 60_000);
  timer.unref();
  if (options.startImmediately !== false) void tick();
  return { tick, stop: () => clearInterval(timer) };
}

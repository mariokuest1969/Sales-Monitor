import path from "path";
import {
  revenueCsvRows, berlinBusinessDate, berlinDayBounds,
  reconcileCards, cardReconciliationCsvRows, decisionInvoiceKeys, paymentStatusCsvRows,
} from "@workspace/umsatz-reporting";
import {
  parseBonpos,
  parseOffeneRechnungen,
  parseRechnungen,
  parseUmsatzSummary,
} from "./journalParser";
import { getDropboxSourcePath } from "./dropboxSync";
import { uploadBufferToDropbox } from "./dropboxUpload";
import { logger, logOperatorAlert } from "./logger";
import { fetchAllTodayTransactions } from "../routes/sumup";
import { readCardReconciliation } from "./cardReconciliation";
import { getSumupApiKey } from "./sumupCredentials";

interface ArchiveFile {
  filename: string;
  content: string;
}

export type ArchiveUploader = (
  destinationPath: string,
  content: Buffer,
) => Promise<void>;

/** Injectable external reads keep archive tests independent of live financial data. */
export interface DailyArchiveSources {
  fetchTransactions: typeof fetchAllTodayTransactions;
  readReconciliation: typeof readCardReconciliation;
  isSumupConnected?: () => Promise<boolean>;
}

const defaultSources: DailyArchiveSources = {
  fetchTransactions: fetchAllTodayTransactions,
  readReconciliation: readCardReconciliation,
  isSumupConnected: async () => Boolean(await getSumupApiKey()),
};

export interface DailyArchiveSchedulerOptions {
  now?: () => Date;
  upload?: (now: Date) => Promise<string>;
  logger?: {
    info: (...args: any[]) => unknown;
    error: (...args: any[]) => unknown;
  };
  intervalMs?: number;
  failureAlertThreshold?: number;
  operatorAlert?: (
    context: Record<string, unknown>,
    message: string,
  ) => unknown;
  setIntervalFn?: (
    handler: () => void,
    timeout: number,
  ) => ReturnType<typeof setInterval>;
  startImmediately?: boolean;
}

const DEFAULT_FAILURE_ALERT_THRESHOLD = 3;

function failureAlertThreshold(configured?: number): number {
  const value = configured
    ?? Number(process.env["DAILY_ARCHIVE_FAILURE_ALERT_THRESHOLD"] ?? DEFAULT_FAILURE_ALERT_THRESHOLD);
  return Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_FAILURE_ALERT_THRESHOLD;
}

const berlinFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function berlinParts(date: Date): Record<string, string> {
  return Object.fromEntries(
    berlinFormatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
}

function archiveTimestamp(date: Date): string {
  const parts = berlinParts(date);
  return `${parts["year"]}-${parts["month"]}-${parts["day"]}_${parts["hour"]}-${parts["minute"]}-${parts["second"]}`;
}

function csvContent(rows: string[][]): string {
  const bom = "\uFEFF";
  return bom + rows
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");
}

function decimal(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

function journalTime(value: string | null | undefined): string {
  if (!value) return "--:--:--";
  return value.match(/T(\d{2}:\d{2}:\d{2})/)?.[1] ?? "--:--:--";
}

function vatLabel(vatGroup: number): string {
  return vatGroup === 1 ? "19%" : vatGroup === 2 ? "7%" : "Stfr.";
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZip(files: ArchiveFile[], modifiedAt: Date): Buffer {
  const parts = berlinParts(modifiedAt);
  const year = Number(parts["year"]);
  const month = Number(parts["month"]);
  const day = Number(parts["day"]);
  const hour = Number(parts["hour"]);
  const minute = Number(parts["minute"]);
  const second = Number(parts["second"]);
  const dosTime = hour << 11 | minute << 5 | Math.floor(second / 2);
  const dosDate = (year - 1980) << 9 | month << 5 | day;
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const file of files) {
    const filename = Buffer.from(file.filename, "utf8");
    const data = Buffer.from(file.content, "utf8");
    const checksum = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(filename.length, 26);
    localParts.push(localHeader, filename, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(filename.length, 28);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, filename);

    localOffset += localHeader.length + filename.length + data.length;
  }

  const localDirectory = Buffer.concat(localParts);
  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(files.length, 8);
  endRecord.writeUInt16LE(files.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(localDirectory.length, 16);
  return Buffer.concat([localDirectory, centralDirectory, endRecord]);
}

async function buildArchiveFiles(now: Date, sources: DailyArchiveSources): Promise<ArchiveFile[]> {
  const summary = parseUmsatzSummary();
  const bonpos = parseBonpos(500);
  const rechnungen = parseRechnungen();
  const offeneRechnungen = parseOffeneRechnungen();
  const businessDate = berlinBusinessDate(now);
  // Strict decision reads precede even external payment requests.
  const saved = await sources.readReconciliation(businessDate);
  if (saved.businessDate !== businessDate) {
    throw new Error("Stored reconciliation day does not match the archive business date");
  }
  const range = berlinDayBounds(now);
  const sumupTransactions = (await sources.fetchTransactions(range))
    .filter(transaction => berlinBusinessDate(transaction.timestamp) === businessDate)
    .map(transaction => ({ ...transaction, paymentType: transaction.payment_type }));
  const hasCardSource = sources.isSumupConnected ? await sources.isSumupConnected() : true;
  const cardAmount = hasCardSource
    ? Math.round(sumupTransactions.reduce((sum, transaction) => sum + transaction.amount, 0) * 100) / 100
    : null;
  const files: ArchiveFile[] = [];
  const dateLabel = `${berlinParts(now)["day"]}.${berlinParts(now)["month"]}.${berlinParts(now)["year"]}`;

  const summaryRows: string[][] = [
    ["Tagesabschluss", summary.restaurant, dateLabel],
    [],
    ["Position", "Brutto (EUR)", "Netto (EUR)", "MwSt (EUR)"],
    ["19% Getränke", decimal(summary.brutto19), decimal(summary.netto19), decimal(summary.vat19)],
    ["7% Speisen", decimal(summary.brutto7), decimal(summary.netto7), decimal(summary.vat7)],
  ];
  summaryRows.push(
    ["Gesamt", decimal(summary.brutto19 + summary.brutto7), decimal(summary.netto19 + summary.netto7), decimal(summary.vat)],
    [],
    ...paymentStatusCsvRows(summary, cardAmount),
    [],
    ["KPIs", "Wert"],
    ["Rechnungen", String(summary.countOfBill)],
    ["Gäste (Kasse)", String(summary.countOfGuests)],
    ["Ø Aufenthalt (min)", summary.averageStayMin.toFixed(1).replace(".", ",")],
    ...revenueCsvRows(rechnungen, {
      brutto19: summary.brutto19,
      brutto7: summary.brutto7,
      bruttoSteuerFrei: summary.umsatzfrei,
    }),
  );
  files.push({ filename: `tagesabschluss_${archiveTimestamp(now).slice(0, 10)}.csv`, content: csvContent(summaryRows) });

  if (bonpos.length > 0) {
    const rows: string[][] = [["Zeit", "Tisch", "Artikel", "Kategorie", "MwSt", "Menge", "Betrag (EUR)", "Storno"]];
    for (const item of bonpos) {
      rows.push([
        journalTime(item.timestamp),
        item.tableId,
        item.itemName,
        item.category,
        vatLabel(item.vatGroup),
        String(item.quantity),
        decimal(Math.abs(item.brutto)),
        item.storno ? "Storno" : "",
      ]);
    }
    rows.push(["", "", "", "", "", "", decimal(bonpos.reduce((sum, item) => sum + item.brutto, 0)), ""]);
    files.push({ filename: "bon_feed.csv", content: csvContent(rows) });
  }

  if (rechnungen.length > 0) {
    const rows: string[][] = [["Zeit", "Bon-Nr.", "Tisch", "Eröffnet", "Zahlungsart", "Brutto 19%", "Netto 19%", "MwSt 19%", "Brutto 7%", "Netto 7%", "MwSt 7%", "Gutschein-Saldo (Verkauf minus Einlösung)", "Gesamt (EUR)"]];
    for (const rechnung of rechnungen) {
      rows.push([
        journalTime(rechnung.timestamp),
        rechnung.bonNr,
        rechnung.tableId,
        journalTime(rechnung.openedAt),
        rechnung.paymentType,
        decimal(rechnung.brutto19),
        decimal(rechnung.netto19),
        decimal(rechnung.vat19),
        decimal(rechnung.brutto7),
        decimal(rechnung.netto7),
        decimal(rechnung.vat7),
        decimal(rechnung.bruttoSteuerFrei),
        decimal(rechnung.brutto),
      ]);
    }
    rows.push(["", "", "", "", "Gesamt", "", "", "", "", "", "", "", decimal(rechnungen.reduce((sum, item) => sum + item.brutto, 0))]);
    files.push({ filename: "rechnungsjournal.csv", content: csvContent(rows) });
  }

  if (offeneRechnungen.length > 0) {
    const rows: string[][] = [["Tisch", "Eröffnet", "Positionen", "Offener Betrag (EUR)"]];
    for (const rechnung of offeneRechnungen) {
      rows.push([rechnung.tableId, journalTime(rechnung.openedAt), String(rechnung.itemCount), decimal(rechnung.brutto)]);
    }
    rows.push(["", "", "Gesamt", decimal(offeneRechnungen.reduce((sum, item) => sum + item.brutto, 0))]);
    files.push({ filename: "offene_rechnungen.csv", content: csvContent(rows) });
  }

  if (sumupTransactions.length > 0) {
    const overrides = Object.fromEntries(saved.decisions.map(decision => [decision.transactionId, decisionInvoiceKeys(decision)]));
    const rows = cardReconciliationCsvRows(reconcileCards(
      sumupTransactions,
      rechnungen.filter(invoice => invoice.timestamp.slice(0, 10) === businessDate),
      overrides,
    ));
    files.push({ filename: "sumup_transaktionen.csv", content: csvContent(rows) });
  }

  return files;
}

export async function runDailyArchiveUpload(
  now = new Date(),
  uploader: ArchiveUploader = uploadBufferToDropbox,
  sources: DailyArchiveSources = defaultSources,
): Promise<string> {
  const sourcePath = getDropboxSourcePath();
  if (!sourcePath) {
    throw new Error("DROPBOX_JOURNAL_PATH is required for automatic archive uploads");
  }

  const files = await buildArchiveFiles(now, sources);
  const archiveName = `umsatz_monitor_${archiveTimestamp(now)}.zip`;
  const destinationPath = path.posix.join(path.posix.dirname(sourcePath), archiveName);
  await uploader(destinationPath, createZip(files, now));
  logger.info({ destinationPath, fileCount: files.length }, "Daily Umsatz archive uploaded to Dropbox");
  return destinationPath;
}

export function startDailyArchiveScheduler(
  options: DailyArchiveSchedulerOptions = {},
): { checkNow: () => Promise<void>; stop: () => void } {
  let lastSuccessfulDate = "";
  let running = false;
  let consecutiveFailures = 0;
  let operatorAlertSent = false;
  const clock = options.now ?? (() => new Date());
  const upload = options.upload ?? ((now: Date) => runDailyArchiveUpload(now));
  const archiveLogger = options.logger ?? logger;
  const intervalMs = options.intervalMs ?? 15_000;
  const alertThreshold = failureAlertThreshold(options.failureAlertThreshold);
  const operatorAlert = options.operatorAlert ?? logOperatorAlert;
  const setIntervalFn = options.setIntervalFn ?? setInterval;

  const checkSchedule = async () => {
    const now = clock();
    const parts = berlinParts(now);
    const date = `${parts["year"]}-${parts["month"]}-${parts["day"]}`;
    if (parts["hour"] !== "23" || parts["minute"] !== "59" || running || lastSuccessfulDate === date) {
      return;
    }

    running = true;
    try {
      await upload(now);
      lastSuccessfulDate = date;
      consecutiveFailures = 0;
      operatorAlertSent = false;
    } catch (err) {
      consecutiveFailures += 1;
      archiveLogger.error(
        {
          err,
          scheduledDate: date,
          time: "23:59",
          timeZone: "Europe/Berlin",
          consecutiveFailures,
        },
        "Daily Umsatz archive upload failed",
      );
      if (consecutiveFailures >= alertThreshold && !operatorAlertSent) {
        operatorAlertSent = true;
        operatorAlert(
          {
            scheduledDate: date,
            time: "23:59",
            timeZone: "Europe/Berlin",
            consecutiveFailures,
            failureAlertThreshold: alertThreshold,
          },
          "OPERATOR ALERT: Daily Umsatz archive upload keeps failing",
        );
      }
    } finally {
      running = false;
    }
  };

  archiveLogger.info({ time: "23:59", timeZone: "Europe/Berlin" }, "Daily Umsatz archive scheduler started");
  const timer = setIntervalFn(() => void checkSchedule(), intervalMs);
  if (options.startImmediately ?? true) {
    void checkSchedule();
  }

  return {
    checkNow: checkSchedule,
    stop: () => clearInterval(timer),
  };
}
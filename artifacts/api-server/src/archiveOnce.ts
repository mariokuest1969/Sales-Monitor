import { syncDropboxJournalOnce } from "./lib/dropboxSync";
import { runDailyArchiveUpload } from "./lib/dailyArchive";
import { logger } from "./lib/logger";

try {
  const synced = await syncDropboxJournalOnce();
  if (!synced) {
    logger.warn("Dropbox journal could not be refreshed before archive creation; using the latest local cache");
  }
  const destinationPath = await runDailyArchiveUpload();
  logger.info({ destinationPath }, "Scheduled Umsatz archive job completed");
} catch (err) {
  logger.error({ err }, "Scheduled Umsatz archive job failed");
  process.exitCode = 1;
}
import app from "./app";
import { logger } from "./lib/logger";
import { startDropboxSync } from "./lib/dropboxSync";
import { startDailyArchiveScheduler } from "./lib/dailyArchive";
import { startMonthlyArchiveScheduler } from "./lib/monthlyArchive";
import { captureMonthlyJournal } from "./lib/monthlyArchiveSnapshot";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// Development fixtures must never be appended to the live financial ledger.
const monthlyEnabled = process.env.NODE_ENV === "production";
startDropboxSync(monthlyEnabled ? captureMonthlyJournal : undefined);
startDailyArchiveScheduler();
if (monthlyEnabled) startMonthlyArchiveScheduler();

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});

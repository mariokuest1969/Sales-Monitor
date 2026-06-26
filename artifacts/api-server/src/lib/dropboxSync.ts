// Dropbox integration via Replit connectors-sdk
// Periodically downloads the roc.Kasse journal file from Dropbox and caches it locally.
import { ReplitConnectors } from "@replit/connectors-sdk";
import fs from "fs";
import os from "os";
import path from "path";
import { logger } from "./logger";

const DROPBOX_PATH = process.env["DROPBOX_JOURNAL_PATH"];
const SYNC_INTERVAL_MS = 10_000;
const LOCAL_CACHE = path.join(os.tmpdir(), "rocJournalTemp_dropbox.txt");

export function getDropboxCachePath(): string | null {
  if (!DROPBOX_PATH) return null;
  return LOCAL_CACHE;
}

export function getDropboxSourcePath(): string | null {
  return DROPBOX_PATH ?? null;
}

async function syncFromDropbox(): Promise<void> {
  if (!DROPBOX_PATH) return;

  try {
    // Never cache the client — tokens expire
    const connectors = new ReplitConnectors();
    const response = await connectors.proxy("dropbox", "/2/files/download", {
      method: "POST",
      headers: {
        "Dropbox-API-Arg": JSON.stringify({ path: DROPBOX_PATH }),
      },
      body: "",
    });

    if (!response.ok) {
      const errText = await response.text();
      logger.warn({ status: response.status, errText }, "Dropbox download failed");
      return;
    }

    const content = await response.text();
    fs.writeFileSync(LOCAL_CACHE, content, "utf-8");
    logger.debug({ dropboxPath: DROPBOX_PATH, localCache: LOCAL_CACHE }, "Dropbox journal synced");
  } catch (err) {
    logger.warn({ err }, "Dropbox sync error");
  }
}

export function startDropboxSync(): void {
  if (!DROPBOX_PATH) {
    logger.info("DROPBOX_JOURNAL_PATH not set — using local file path");
    return;
  }

  logger.info({ dropboxPath: DROPBOX_PATH }, "Starting Dropbox journal sync");

  // Initial sync immediately
  syncFromDropbox().catch((err) => logger.error({ err }, "Initial Dropbox sync failed"));

  // Then sync every 10 s
  setInterval(() => {
    syncFromDropbox().catch((err) => logger.warn({ err }, "Periodic Dropbox sync failed"));
  }, SYNC_INTERVAL_MS);
}

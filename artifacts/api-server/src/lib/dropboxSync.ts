// Dropbox integration via Replit connectors-sdk
// Uses /2/files/get_temporary_link (api.dropboxapi.com) then fetches the content directly,
// because the download endpoint lives on content.dropboxapi.com which the proxy doesn't route to.
import { ReplitConnectors } from "@replit/connectors-sdk";
import fs from "fs";
import os from "os";
import path from "path";
import { logger } from "./logger";
import {
  getDropboxAccessToken,
  getManualDropboxPathCandidates,
  invalidateDropboxAccessToken,
  rememberManualDropboxPath,
} from "./dropboxCredentials";

const DROPBOX_PATH = process.env["DROPBOX_JOURNAL_PATH"];
const SYNC_INTERVAL_MS = 10_000;
const LOCAL_CACHE = process.env["DROPBOX_CACHE_FILE"] ?? path.join(os.tmpdir(), "rocJournalTemp_dropbox.txt");

export function getDropboxCachePath(): string | null {
  if (!DROPBOX_PATH) return null;
  return LOCAL_CACHE;
}

export function getDropboxSourcePath(): string | null {
  return DROPBOX_PATH ?? null;
}

export async function syncDropboxJournalOnce(): Promise<boolean> {
  if (!DROPBOX_PATH) return false;

  try {
    // Step 1: get a temporary download link via the metadata API (api.dropboxapi.com)
    // Never cache the client — tokens expire
    const accessToken = await getDropboxAccessToken();
    let linkRes: Response;
    if (accessToken) {
      let manualResponse: Response | null = null;
      for (const candidate of getManualDropboxPathCandidates(DROPBOX_PATH)) {
        manualResponse = await fetch("https://api.dropboxapi.com/2/files/get_temporary_link", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ path: candidate }),
        });
        if (manualResponse.ok) {
          rememberManualDropboxPath(DROPBOX_PATH, candidate);
          break;
        }
        if (manualResponse.status !== 409) break;
      }
      linkRes = manualResponse!;
    } else {
      linkRes = await new ReplitConnectors().proxy("dropbox", "/2/files/get_temporary_link", {
          method: "POST",
          body: { path: DROPBOX_PATH },
        });
    }

    if (accessToken && (linkRes.status === 401 || linkRes.status === 409)) {
      if (linkRes.status === 401) invalidateDropboxAccessToken();
      logger.warn(
        { status: linkRes.status },
        "Manual Dropbox OAuth request failed; using managed Dropbox connection",
      );
      linkRes = await new ReplitConnectors().proxy("dropbox", "/2/files/get_temporary_link", {
        method: "POST",
        body: { path: DROPBOX_PATH },
      });
    }

    if (!linkRes.ok) {
      const errText = await linkRes.text();
      logger.warn({ status: linkRes.status, errText }, "Dropbox get_temporary_link failed");
      return false;
    }

    const linkJson = await linkRes.json() as { link: string; metadata: { server_modified: string } };
    const { link } = linkJson;

    // Step 2: fetch the actual file content from the temporary link (no auth needed)
    const contentRes = await fetch(link);
    if (!contentRes.ok) {
      logger.warn({ status: contentRes.status }, "Dropbox temporary link fetch failed");
      return false;
    }

    const content = await contentRes.text();
    fs.writeFileSync(LOCAL_CACHE, content, "utf-8");
    logger.info(
      { dropboxPath: DROPBOX_PATH, modified: linkJson.metadata.server_modified },
      "Dropbox journal synced"
    );
    return true;
  } catch (err) {
    logger.warn({ err }, "Dropbox sync error");
    return false;
  }
}

export function startDropboxSync(onSynced?: () => Promise<void>): void {
  if (!DROPBOX_PATH) {
    logger.info("DROPBOX_JOURNAL_PATH not set — using local file path");
    return;
  }

  logger.info({ dropboxPath: DROPBOX_PATH }, "Starting Dropbox journal sync");

  const sync = async () => {
    if (await syncDropboxJournalOnce() && onSynced) await onSynced();
  };
  // Capture successful journal snapshots before later polling can replace the local cache.
  sync().catch((err) => logger.error({ err }, "Initial Dropbox sync or archive capture failed"));

  // Then sync every 10 s
  setInterval(() => {
    sync().catch((err) => logger.warn({ err }, "Periodic Dropbox sync or archive capture failed"));
  }, SYNC_INTERVAL_MS);
}

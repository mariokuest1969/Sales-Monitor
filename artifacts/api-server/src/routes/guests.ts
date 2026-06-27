import { Router } from "express";
import fs from "fs";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { logger } from "../lib/logger";

const router = Router();

const LOG_FILE = process.env["GUESTS_LOG_FILE"] ?? "/home/runner/workspace/guests_log.csv";
const DROPBOX_DEST = process.env["GUESTS_DROPBOX_PATH"] ?? "/Apps/roc.Kasse/Gaeste_Log.csv";
const CSV_HEADER = "Zeitstempel,Kategorie,Aktion,Reserviert,Walk-in,Gesamt\n";

function ensureHeader() {
  if (!fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, CSV_HEADER, "utf8");
  }
}

function nowTimestamp(): string {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
}

async function syncToDropbox(csvContent: string): Promise<void> {
  try {
    const connectors = new ReplitConnectors();

    // Step 1: get a temporary upload link via api.dropboxapi.com (same trick as download)
    const linkRes = await connectors.proxy("dropbox", "/2/files/get_temporary_upload_link", {
      method: "POST",
      body: {
        commit_info: {
          path: DROPBOX_DEST,
          mode: "overwrite",
          autorename: false,
          mute: true,
        },
        duration: 3600.0,
      },
    });

    if (!linkRes.ok) {
      const errText = await linkRes.text();
      logger.warn({ status: linkRes.status, errText }, "Dropbox get_temporary_upload_link failed");
      return;
    }

    const { link } = await linkRes.json() as { link: string };

    // Step 2: PUT the CSV content directly to the temporary link (no auth needed)
    const uploadRes = await fetch(link, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: csvContent,
    });

    if (!uploadRes.ok) {
      logger.warn({ status: uploadRes.status }, "Dropbox temporary upload failed");
    } else {
      logger.info({ dest: DROPBOX_DEST }, "Guests CSV uploaded to Dropbox");
    }
  } catch (err) {
    logger.warn({ err }, "Dropbox guests sync error");
  }
}

router.post("/guests/log", async (req, res) => {
  const { category, reserviert, walkIn } = req.body as {
    category: string;
    action: string;
    reserviert: number;
    walkIn: number;
  };

  const timestamp = nowTimestamp();
  const aktion = "Bestätigt";
  const line = `${timestamp},${category},${aktion},${reserviert},${walkIn},${reserviert + walkIn}\n`;

  try {
    ensureHeader();
    fs.appendFileSync(LOG_FILE, line, "utf8");

    // Upload full CSV to Dropbox (best-effort, non-blocking)
    const csvContent = fs.readFileSync(LOG_FILE, "utf8");
    syncToDropbox(csvContent).catch(() => {/* already logged */});

    res.json({ ok: true, timestamp });
  } catch (err) {
    req.log.error({ err }, "Failed to write guests log");
    res.status(500).json({ ok: false, error: "Write failed" });
  }
});

export default router;

import { Router } from "express";
import fs from "fs";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { logger } from "../lib/logger";

const router = Router();

const LOG_FILE = process.env["GUESTS_LOG_FILE"] ?? "/home/runner/workspace/guests_log.csv";
const DROPBOX_DEST = process.env["GUESTS_DROPBOX_PATH"] ?? "/Apps/roc.Kasse/Gaeste_Log.csv";
const CSV_HEADER = "Zeitstempel,Kategorie,Aktion,Reserviert,Walk-in,Gesamt\n";

// Use formatToParts for reliable Europe/Berlin timestamps (handles CET/CEST automatically)
const berlinFmt = new Intl.DateTimeFormat("de-DE", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function nowTimestamp(): string {
  const parts = berlinFmt.formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function ensureHeader() {
  if (!fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, CSV_HEADER, "utf8");
  }
}

async function syncToDropbox(csvContent: string): Promise<void> {
  try {
    const connectors = new ReplitConnectors();

    const linkRes = await connectors.proxy("dropbox", "/2/files/get_temporary_upload_link", {
      method: "POST",
      body: {
        commit_info: { path: DROPBOX_DEST, mode: "overwrite", autorename: false, mute: true },
        duration: 3600.0,
      },
    });

    if (!linkRes.ok) {
      const errText = await linkRes.text();
      logger.warn({ status: linkRes.status, errText }, "Dropbox get_temporary_upload_link failed");
      return;
    }

    const { link } = await linkRes.json() as { link: string };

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
  const line = `${timestamp},${category},Bestätigt,${reserviert},${walkIn},${reserviert + walkIn}\n`;

  try {
    ensureHeader();
    fs.appendFileSync(LOG_FILE, line, "utf8");
    const csvContent = fs.readFileSync(LOG_FILE, "utf8");
    syncToDropbox(csvContent).catch(() => {});
    res.json({ ok: true, timestamp });
  } catch (err) {
    req.log.error({ err }, "Failed to write guests log");
    res.status(500).json({ ok: false, error: "Write failed" });
  }
});

// Reset: overwrite local file with header only, sync empty CSV to Dropbox
router.post("/guests/reset", async (req, res) => {
  try {
    fs.writeFileSync(LOG_FILE, CSV_HEADER, "utf8");
    syncToDropbox(CSV_HEADER).catch(() => {});
    logger.info("Guests log reset");
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "Failed to reset guests log");
    res.status(500).json({ ok: false, error: "Reset failed" });
  }
});

export default router;

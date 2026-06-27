import { Router } from "express";
import fs from "fs";
import path from "path";

const router = Router();

const LOG_FILE = process.env["GUESTS_LOG_FILE"] ?? "/home/runner/workspace/guests_log.txt";

router.post("/guests/log", async (req, res) => {
  const { category, action, reserviert, walkIn } = req.body as {
    category: "Reserviert" | "Walk-in";
    action: "+" | "-";
    reserviert: number;
    walkIn: number;
  };

  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  const line = `${timestamp} | ${category} ${action}1 | Reserviert: ${reserviert} | Walk-in: ${walkIn} | Gesamt: ${reserviert + walkIn}\n`;

  try {
    fs.appendFileSync(LOG_FILE, line, "utf8");
    res.json({ ok: true, timestamp });
  } catch (err) {
    req.log.error({ err }, "Failed to write guests log");
    res.status(500).json({ ok: false, error: "Write failed" });
  }
});

export default router;

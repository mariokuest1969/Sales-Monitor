import { Router } from "express";
import {
  parseUmsatzSummary,
  parseBonpos,
  getUmsatzStatus,
  parseRechnungen,
  parseOffeneRechnungen,
} from "../lib/journalParser";

const router = Router();

router.get("/umsatz/summary", (req, res) => {
  try {
    const summary = parseUmsatzSummary();
    res.json(summary);
  } catch (err) {
    req.log.error({ err }, "Error parsing umsatz summary");
    res.status(500).json({ error: "Failed to parse journal file" });
  }
});

router.get("/umsatz/bonpos", (req, res) => {
  try {
    const bonpos = parseBonpos(500);
    res.json(bonpos);
  } catch (err) {
    req.log.error({ err }, "Error parsing bonpos");
    res.status(500).json({ error: "Failed to parse journal file" });
  }
});

router.get("/umsatz/rechnungen", (req, res) => {
  try {
    const rechnungen = parseRechnungen();
    res.json(rechnungen);
  } catch (err) {
    req.log.error({ err }, "Error parsing rechnungen");
    res.status(500).json({ error: "Failed to parse journal file" });
  }
});

router.get("/umsatz/offene-rechnungen", (req, res) => {
  try {
    const offene = parseOffeneRechnungen();
    res.json(offene);
  } catch (err) {
    req.log.error({ err }, "Error parsing offene rechnungen");
    res.status(500).json({ error: "Failed to parse journal file" });
  }
});

router.get("/umsatz/status", (req, res) => {
  try {
    const status = getUmsatzStatus();
    res.json(status);
  } catch (err) {
    req.log.error({ err }, "Error getting umsatz status");
    res.status(500).json({ error: "Failed to check journal file" });
  }
});

export default router;

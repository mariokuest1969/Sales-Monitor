import { Router } from "express";
import { GetCardReconciliationResponse, GetCardReconciliationDayQueryParams, GetCardReconciliationDayResponse, UpdateCardReconciliationBody } from "@workspace/api-zod";
import { berlinBusinessDate } from "@workspace/umsatz-reporting";
import { parseRechnungen } from "../lib/journalParser";
import { fetchAllTodayTransactions } from "./sumup";
import { readCardReconciliation, ReconciliationError, saveCardDecision } from "../lib/cardReconciliation";
import { readHistoricalReconciliation } from "../lib/historicalReconciliation";

const router = Router();

router.get("/card-reconciliation/day", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  const parsed = GetCardReconciliationDayQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Bitte einen Geschäftstag im Format JJJJ-MM-TT angeben." });
    return;
  }
  try {
    res.json(GetCardReconciliationDayResponse.parse(await readHistoricalReconciliation(parsed.data.businessDate)));
  } catch (err) {
    if (err instanceof ReconciliationError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    req.log.error({ err }, "Could not read historical card reconciliation");
    res.status(500).json({ error: "Gespeicherter Tagesabgleich konnte nicht gelesen werden. Es wurden keine Daten ersetzt." });
  }
});

router.get("/card-reconciliation", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  try {
    res.json(GetCardReconciliationResponse.parse(await readCardReconciliation(berlinBusinessDate())));
  } catch (err) {
    req.log.error({ err }, "Could not load card reconciliation");
    res.status(500).json({ error: "Gespeicherte Zuordnungen konnten nicht geladen werden. Bitte erneut versuchen." });
  }
});

router.put("/card-reconciliation", async (req, res): Promise<void> => {
  res.set("Cache-Control", "no-store");
  const parsed = UpdateCardReconciliationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Ungültige Eingabe für den Kartenabgleich." });
    return;
  }
  if (parsed.data.businessDate !== berlinBusinessDate()) {
    res.status(400).json({ error: "Nur Zuordnungen des aktuellen Geschäftstags können geändert werden." });
    return;
  }
  try {
    const payments = (await fetchAllTodayTransactions()).map(tx => ({ ...tx, paymentType: tx.payment_type }));
    const state = await saveCardDecision(parsed.data, payments, parseRechnungen());
    res.json(GetCardReconciliationResponse.parse(state));
  } catch (err) {
    if (err instanceof ReconciliationError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    req.log.error({ err }, "Could not save card reconciliation");
    res.status(500).json({ error: "Zuordnung wurde nicht gespeichert. Bitte erneut versuchen." });
  }
});

export default router;

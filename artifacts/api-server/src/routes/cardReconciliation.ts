import { Router } from "express";
import { GetCardReconciliationResponse, GetCardReconciliationDayQueryParams, GetCardReconciliationDayResponse, UpdateCardReconciliationBody } from "@workspace/api-zod";
import { berlinBusinessDate } from "@workspace/umsatz-reporting";
import { isAdminPasswordValid } from "../lib/sumupCredentials";
import { parseRechnungen } from "../lib/journalParser";
import { fetchAllTodayTransactions } from "./sumup";
import { readCardReconciliation, ReconciliationError, saveCardDecision } from "../lib/cardReconciliation";
import { readHistoricalReconciliation } from "../lib/historicalReconciliation";

const router = Router();
const attempts = new Map<string, { count: number; expires: number }>();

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
  const client = req.ip || "unknown";
  // Fixed window, so old attempts expire even without a successful login.
  for (const [key, attempt] of attempts) if (attempt.expires <= Date.now()) attempts.delete(key);
  const attempt = attempts.get(client);
  if (attempt && attempt.count >= 5) {
    res.status(429).json({ error: "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen." });
    return;
  }
  if (!isAdminPasswordValid(parsed.data.adminPassword)) {
    attempts.set(client, { count: (attempt?.count ?? 0) + 1, expires: attempt?.expires ?? Date.now() + 15 * 60_000 });
    res.status(401).json({ error: "Admin-Passwort ist falsch." });
    return;
  }
  attempts.delete(client);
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

import { Router } from "express";
import { berlinDayBounds } from "@workspace/umsatz-reporting";
import { UpdateSumupApiKeyBody, UpdateSumupApiKeyResponse } from "@workspace/api-zod";
import {
  getSumupApiKey,
  isAdminPasswordValid,
  saveSumupApiKey,
} from "../lib/sumupCredentials";

const router = Router();
const failedAdminAttempts = new Map<string, { count: number; blockedUntil: number }>();
const MAX_ADMIN_ATTEMPTS = 5;
const ADMIN_BLOCK_MS = 15 * 60 * 1000;

async function getMerchant(apiKey: string): Promise<{ merchantName: string; merchantCode: string } | null> {
  const response = await fetch("https://api.sumup.com/v0.1/me", {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!response.ok) return null;
  const data = await response.json() as {
    merchant_profile?: { merchant_code?: string; legal_name?: string };
  };
  return {
    merchantName: data.merchant_profile?.legal_name ?? "SumUp",
    merchantCode: data.merchant_profile?.merchant_code ?? "",
  };
}

// ── GET /api/auth/sumup/status
router.get("/auth/sumup/status", async (req, res) => {
  const apiKey = await getSumupApiKey();
  if (!apiKey) {
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
    return;
  }
  try {
    const merchant = await getMerchant(apiKey);
    if (!merchant) {
      req.log.warn("SumUp /me check failed");
      res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
      return;
    }
    res.json({
      connected: true,
      merchantName: merchant.merchantName,
      merchantCode: merchant.merchantCode,
      redirectUri: null,
    });
  } catch (err) {
    req.log.error({ err }, "SumUp status error");
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
  }
});

// ── Transactions ─────────────────────────────────────────────────────────────
export interface SumupTx {
  id: string;
  transaction_code: string;
  amount: number;
  currency: string;
  status: string;
  timestamp: string;
  payment_type: string;
}

export async function fetchAllTodayTransactions(range = berlinDayBounds()): Promise<SumupTx[]> {
  const apiKey = await getSumupApiKey();
  if (!apiKey) return [];

  const { start: today, end: tomorrow } = range;

  const all: SumupTx[] = [];
  let oldestRef: string | undefined;

  while (true) {
    const params = new URLSearchParams({
      newest_time: tomorrow.toISOString(),
      oldest_time: today.toISOString(),
      limit: "100",
      order: "descending",
    });
    if (oldestRef) params.set("oldest_ref", oldestRef);

    const res = await fetch(
      `https://api.sumup.com/v0.1/me/transactions/history?${params}`,
      { headers: { Authorization: `Bearer ${apiKey}` } }
    );
    if (!res.ok) throw new Error(`SumUp transaction history returned ${res.status}`);

    const data = await res.json() as { items?: SumupTx[] };
    const items = (data.items ?? []).filter((t: SumupTx) => t.status === "SUCCESSFUL");
    all.push(...items);
    if ((data.items ?? []).length < 100) break;

    const last = data.items?.at(-1);
    if (!last?.transaction_code) break;
    oldestRef = last.transaction_code;
  }

  return all;
}

// ── GET /api/sumup/transactions
router.get("/sumup/transactions", async (req, res) => {
  const apiKey = await getSumupApiKey();
  if (!apiKey) {
    res.json({ connected: false, totalAmount: 0, count: 0, currency: "EUR", transactions: [] });
    return;
  }

  try {
    const items = await fetchAllTodayTransactions();
    const totalAmount = Math.round(items.reduce((s, t) => s + (t.amount ?? 0), 0) * 100) / 100;
    req.log.info({ count: items.length, totalAmount }, "SumUp transactions fetched");
    res.json({
      connected: true,
      totalAmount,
      count: items.length,
      currency: items[0]?.currency ?? "EUR",
      transactions: items.map((t) => ({
        id: t.id, amount: t.amount, currency: t.currency,
        status: t.status, timestamp: t.timestamp, paymentType: t.payment_type,
      })),
    });
  } catch (err) {
    req.log.error({ err }, "SumUp transactions error");
    res.status(500).json({ error: "Failed to fetch transactions" });
  }
});

router.put("/admin/sumup-api-key", async (req, res): Promise<void> => {
  const parsed = UpdateSumupApiKeyBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Admin-Passwort oder API-Key fehlt bzw. ist ungültig." });
    return;
  }

  const clientId = req.ip || "unknown";
  const attempt = failedAdminAttempts.get(clientId);
  if (attempt?.blockedUntil && attempt.blockedUntil > Date.now()) {
    res.status(429).json({ error: "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen." });
    return;
  }

  if (!isAdminPasswordValid(parsed.data.adminPassword)) {
    const count = (attempt?.count ?? 0) + 1;
    failedAdminAttempts.set(clientId, {
      count,
      blockedUntil: count >= MAX_ADMIN_ATTEMPTS ? Date.now() + ADMIN_BLOCK_MS : 0,
    });
    req.log.warn({ clientId, count }, "Invalid admin password for SumUp API key update");
    res.status(401).json({ error: "Admin-Passwort ist falsch." });
    return;
  }

  try {
    const merchant = await getMerchant(parsed.data.apiKey.trim());
    if (!merchant) {
      res.status(400).json({ error: "Der neue SumUp-API-Key wurde von SumUp abgelehnt." });
      return;
    }

    const updatedAt = await saveSumupApiKey(parsed.data.apiKey.trim());
    failedAdminAttempts.delete(clientId);
    req.log.info({ merchantCode: merchant.merchantCode }, "SumUp API key updated");
    res.json(UpdateSumupApiKeyResponse.parse({
      success: true,
      connected: true,
      merchantName: merchant.merchantName,
      merchantCode: merchant.merchantCode,
      updatedAt: updatedAt.toISOString(),
    }));
  } catch (err) {
    req.log.error({ err }, "Failed to update SumUp API key");
    res.status(500).json({ error: "Der API-Key konnte nicht gespeichert werden." });
  }
});

export default router;

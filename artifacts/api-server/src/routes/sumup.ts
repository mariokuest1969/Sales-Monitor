import { Router } from "express";
import { berlinBusinessDate, berlinDayBounds } from "@workspace/umsatz-reporting";
import { UpdateSumupApiKeyBody, UpdateSumupApiKeyResponse } from "@workspace/api-zod";
import {
  getSumupApiKey,
  isAdminPasswordValid,
  saveSumupApiKey,
  invalidateSumupApiKeyCache,
} from "../lib/sumupCredentials";

const router = Router();
const failedAdminAttempts = new Map<string, { count: number; blockedUntil: number }>();
const MAX_ADMIN_ATTEMPTS = 5;
const ADMIN_BLOCK_MS = 15 * 60 * 1000;

async function getMerchant(apiKey: string): Promise<{ merchantName: string; merchantCode: string } | null> {
  const response = await fetch("https://api.sumup.com/v0.1/me", {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error(`SumUp merchant check returned ${response.status}`);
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
  res.set("Cache-Control", "no-store");
  try {
    const apiKey = await getSumupApiKey();
    if (!apiKey) {
      res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
      return;
    }
    const merchant = await getMerchant(apiKey);
    if (!merchant) {
      invalidateSumupApiKeyCache();
      req.log.warn("SumUp /me check failed");
      res.status(401).json({ error: "SumUp hat den Zugriff abgelehnt. Bitte Verbindungseinstellungen prüfen." });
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
    res.status(503).json({ error: "SumUp-Verbindungsstatus momentan nicht verfügbar. Bitte erneut versuchen." });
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

export async function fetchAllTodayTransactions(range = berlinDayBounds(), requireConnection = false): Promise<SumupTx[]> {
  const apiKey = await getSumupApiKey();
  if (!apiKey) {
    if (requireConnection) throw new Error("SumUp is not connected");
    return [];
  }
  return fetchSumupHistory(apiKey, range);
}

/** Follow provider-issued cursors: transaction codes are not pagination references.
 * Date semantics: https://developer.sumup.com/api/transactions/list/
 */
export async function fetchSumupHistory(
  apiKey: string, range: { start: Date; end: Date }, request: typeof fetch = fetch,
): Promise<SumupTx[]> {
  const { start: today, end: tomorrow } = range;
  const endpoint = "https://api.sumup.com/v0.1/me/transactions/history";
  const all: SumupTx[] = [];
  const seenIds = new Set<string>();
  const cursors = new Set<string>();
  // One deadline for the entire paginated response, not 30 seconds per page.
  const signal = AbortSignal.timeout(15_000);
  let params = new URLSearchParams({
    newest_time: tomorrow.toISOString(), oldest_time: today.toISOString(),
    limit: "100", order: "descending",
  });
  while (true) {
    const cursor = params.toString();
    if (cursors.has(cursor) || cursors.size >= 1000) throw new Error("SumUp history pagination incomplete");
    cursors.add(cursor);
    const res = await request(
      `${endpoint}?${params}`,
      { headers: { Authorization: `Bearer ${apiKey}` }, signal }
    );
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) invalidateSumupApiKeyCache();
      throw new Error(`SumUp transaction history returned ${res.status}`);
    }

    const data = await res.json() as { items?: (SumupTx & { transaction_id?: string })[]; links?: { rel: string; href: string }[] };
    if (!Array.isArray(data.items)) throw new Error("SumUp transaction history is malformed");
    // Enforce a half-open Berlin day locally too: upstream boundaries may be inclusive.
    for (const tx of data.items) {
      const timestamp = Date.parse(tx.timestamp);
      const id = tx.id || tx.transaction_id;
      if (!id || !Number.isFinite(timestamp) || !Number.isFinite(tx.amount)) {
        throw new Error("SumUp history transaction is malformed");
      }
      if (tx.status === "SUCCESSFUL" && timestamp >= today.getTime() && timestamp < tomorrow.getTime()
        && !seenIds.has(id)) {
        all.push({ ...tx, id });
        seenIds.add(id);
      }
    }
    const next = data.links?.find(link => link.rel === "next");
    if (!next) {
      // Explicit links: [] is authoritative, including a full final page.
      if (!Array.isArray(data.links) && data.items.length >= Number(params.get("limit") ?? 100)) {
        throw new Error("SumUp history has no pagination information");
      }
      break;
    }
    if (!next.href) throw new Error("SumUp history pagination link is empty");
    const url = new URL(/^(https?:|\/|\?)/.test(next.href) ? next.href : `?${next.href}`, endpoint);
    if (url.origin !== "https://api.sumup.com" || url.pathname !== new URL(endpoint).pathname) {
      throw new Error("Unexpected SumUp history pagination endpoint");
    }
    params = url.searchParams;
    // Preserve date filters even if a returned cursor omits them. Local filtering
    // above remains mandatory because references take precedence over time filters.
    params.set("oldest_time", today.toISOString());
    params.set("newest_time", tomorrow.toISOString());
  }

  return all;
}

// ── GET /api/sumup/transactions
router.get("/sumup/transactions", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = new Date();
  const businessDate = berlinBusinessDate(now);
  try {
    const apiKey = await getSumupApiKey();
    if (!apiKey) {
      res.json({ connected: false, totalAmount: 0, count: 0, currency: "EUR", transactions: [], businessDate, fetchedAt: now.toISOString() });
      return;
    }
    const items = await fetchSumupHistory(apiKey, berlinDayBounds(now));
    const totalAmount = Math.round(items.reduce((s, t) => s + (t.amount ?? 0), 0) * 100) / 100;
    req.log.info({ count: items.length, totalAmount }, "SumUp transactions fetched");
    res.json({
      connected: true,
      businessDate,
      fetchedAt: new Date().toISOString(),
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
    res.status(503).json({ error: "SumUp-Zahlungen momentan nicht verfügbar. Vorhandene Daten sind nicht aktualisiert. Bitte erneut versuchen." });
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

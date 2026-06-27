import { Router } from "express";
import { saveToken, getToken, isTokenValid, clearToken } from "../lib/sumupToken";

const router = Router();

const CLIENT_ID = process.env["SUMUP_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["SUMUP_CLIENT_SECRET"]!;

function getRedirectUri(_req?: import("express").Request): string {
  // REPLIT_DOMAINS is always the correct external domain (dev or production)
  // It's comma-separated; use the first entry
  const domain = (process.env["REPLIT_DOMAINS"] ?? "").split(",")[0].trim();
  if (domain) return `https://${domain}/api/auth/sumup/callback`;
  // Fallback for local dev without REPLIT_DOMAINS
  const host = _req?.headers["x-forwarded-host"] ?? _req?.headers["host"] ?? "localhost";
  return `https://${host}/api/auth/sumup/callback`;
}

// GET /api/auth/sumup/login — returns OAuth URL
router.get("/auth/sumup/login", (req, res) => {
  const redirectUri = getRedirectUri(req);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: "transactions.history user.profile",
  });
  const url = `https://api.sumup.com/authorize?${params.toString()}`;
  req.log.info({ redirectUri }, "SumUp OAuth login initiated");
  res.json({ url });
});

// GET /api/auth/sumup/callback — OAuth callback, exchanges code for token
router.get("/auth/sumup/callback", async (req, res) => {
  const code = req.query["code"] as string;
  if (!code) {
    res.status(400).send("Missing code");
    return;
  }

  try {
    const redirectUri = getRedirectUri(req);
    const tokenRes = await fetch("https://api.sumup.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: redirectUri,
        code,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      req.log.error({ err }, "SumUp token exchange failed");
      res.status(500).send("Token exchange failed");
      return;
    }

    const tokenData = await tokenRes.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };

    const meRes = await fetch("https://api.sumup.com/v0.1/me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const me = meRes.ok
      ? await meRes.json() as { merchant_profile?: { merchant_code?: string; legal_name?: string } }
      : {};

    saveToken({
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      merchantCode: me.merchant_profile?.merchant_code ?? "",
      merchantName: me.merchant_profile?.legal_name ?? "",
    });

    req.log.info("SumUp OAuth connected successfully");
    res.redirect("/");
  } catch (err) {
    req.log.error({ err }, "SumUp OAuth callback error");
    res.status(500).send("OAuth error");
  }
});

// GET /api/auth/sumup/debug — shows the redirect URI this server would use
router.get("/auth/sumup/debug", (req, res) => {
  res.json({ redirectUri: getRedirectUri(req) });
});

// GET /api/auth/sumup/status
router.get("/auth/sumup/status", (req, res) => {
  const token = getToken();
  const redirectUri = getRedirectUri(req);
  if (!token || !isTokenValid()) {
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri });
    return;
  }
  res.json({ connected: true, merchantName: token.merchantName, merchantCode: token.merchantCode, redirectUri });
});

// GET /api/auth/sumup/logout
router.get("/auth/sumup/logout", (req, res) => {
  clearToken();
  res.json({ ok: true });
});

interface SumupTx {
  id: string;
  transaction_code: string;
  amount: number;
  currency: string;
  status: string;
  timestamp: string;
  payment_type: string;
}

// Fetch ALL today's successful transactions with pagination
async function fetchAllTodayTransactions(accessToken: string): Promise<SumupTx[]> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const all: SumupTx[] = [];
  let oldestRef: string | undefined;
  const PAGE_SIZE = 100;

  while (true) {
    const params = new URLSearchParams({
      newest_time: tomorrow.toISOString(),
      oldest_time: today.toISOString(),
      limit: String(PAGE_SIZE),
      statuses: "SUCCESSFUL",
      order: "descending",
    });
    if (oldestRef) params.set("oldest_ref", oldestRef);

    const res = await fetch(`https://api.sumup.com/v0.1/me/transactions/history?${params}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) break;

    const data = await res.json() as { items?: SumupTx[] };
    const items = data.items ?? [];
    all.push(...items);

    // If fewer than PAGE_SIZE items returned, we've reached the last page
    if (items.length < PAGE_SIZE) break;

    // Use the last item's transaction_code as cursor for next page
    const last = items[items.length - 1];
    if (!last?.transaction_code) break;
    oldestRef = last.transaction_code;
  }

  return all;
}

// GET /api/sumup/transactions — all today's successful card transactions
router.get("/sumup/transactions", async (req, res) => {
  const token = getToken();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, totalAmount: 0, count: 0, currency: "EUR", transactions: [] });
    return;
  }

  try {
    const items = await fetchAllTodayTransactions(token.accessToken);
    const totalAmount = Math.round(items.reduce((sum, t) => sum + (t.amount ?? 0), 0) * 100) / 100;
    const currency = items[0]?.currency ?? "EUR";

    res.json({
      connected: true,
      totalAmount,
      count: items.length,
      currency,
      transactions: items.map((t) => ({
        id: t.id,
        amount: t.amount,
        currency: t.currency,
        status: t.status,
        timestamp: t.timestamp,
        paymentType: t.payment_type,
      })),
    });
  } catch (err) {
    req.log.error({ err }, "SumUp transactions error");
    res.status(500).json({ error: "Failed to fetch transactions" });
  }
});

export default router;

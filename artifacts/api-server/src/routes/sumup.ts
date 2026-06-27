import { Router } from "express";
import { saveToken, getToken, isTokenValid, clearToken } from "../lib/sumupToken";

const router = Router();

const CLIENT_ID = process.env["SUMUP_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["SUMUP_CLIENT_SECRET"]!;

// ── POST /api/auth/sumup/connect — login with email + password (password grant)
router.post("/auth/sumup/connect", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (!username || !password) {
    res.status(400).json({ error: "E-Mail und Passwort erforderlich" });
    return;
  }

  try {
    const tokenRes = await fetch("https://api.sumup.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "password",
        username,
        password,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const body = await tokenRes.text().catch(() => "");
      req.log.warn({ status: tokenRes.status, body }, "SumUp password grant failed");
      res.status(401).json({ error: "Login fehlgeschlagen — E-Mail oder Passwort falsch" });
      return;
    }

    const tokenData = await tokenRes.json() as {
      access_token: string;
      refresh_token?: string;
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
      refreshToken: tokenData.refresh_token ?? "",
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      merchantCode: me.merchant_profile?.merchant_code ?? "",
      merchantName: me.merchant_profile?.legal_name ?? "",
    });

    req.log.info({ merchant: me.merchant_profile?.merchant_code }, "SumUp connected via password grant");

    res.json({
      ok: true,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token ?? "",
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      merchantName: me.merchant_profile?.legal_name ?? "",
    });
  } catch (err) {
    req.log.error({ err }, "SumUp connect error");
    res.status(500).json({ error: "Verbindungsfehler" });
  }
});

// ── POST /api/auth/sumup/restore — restore session from stored token (localStorage)
router.post("/auth/sumup/restore", async (req, res) => {
  const { accessToken, refreshToken, expiresAt, merchantName, merchantCode } =
    req.body as {
      accessToken?: string;
      refreshToken?: string;
      expiresAt?: number;
      merchantName?: string;
      merchantCode?: string;
    };

  if (!accessToken || !expiresAt) {
    res.status(400).json({ ok: false, error: "Token fehlt" });
    return;
  }

  if (Date.now() >= expiresAt) {
    res.status(401).json({ ok: false, error: "Token abgelaufen" });
    return;
  }

  saveToken({
    accessToken,
    refreshToken: refreshToken ?? "",
    expiresAt,
    merchantCode: merchantCode ?? "",
    merchantName: merchantName ?? "",
  });

  req.log.info("SumUp session restored from client");
  res.json({ ok: true });
});

// ── GET /api/auth/sumup/status
router.get("/auth/sumup/status", (req, res) => {
  const token = getToken();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
    return;
  }
  res.json({ connected: true, merchantName: token.merchantName, merchantCode: token.merchantCode, redirectUri: null });
});

// ── GET /api/auth/sumup/logout
router.get("/auth/sumup/logout", (_req, res) => {
  clearToken();
  res.json({ ok: true });
});

// ── Transactions ─────────────────────────────────────────────────────────────
interface SumupTx {
  id: string;
  transaction_code: string;
  amount: number;
  currency: string;
  status: string;
  timestamp: string;
  payment_type: string;
}

async function fetchAllTodayTransactions(accessToken: string): Promise<SumupTx[]> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const all: SumupTx[] = [];
  let oldestRef: string | undefined;

  while (true) {
    const params = new URLSearchParams({
      newest_time: tomorrow.toISOString(),
      oldest_time: today.toISOString(),
      limit: "100",
      statuses: "SUCCESSFUL",
      order: "descending",
    });
    if (oldestRef) params.set("oldest_ref", oldestRef);

    const res = await fetch(
      `https://api.sumup.com/v0.1/me/transactions/history?${params}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!res.ok) break;

    const data = await res.json() as { items?: SumupTx[] };
    const items = data.items ?? [];
    all.push(...items);
    if (items.length < 100) break;

    const last = items[items.length - 1];
    if (!last?.transaction_code) break;
    oldestRef = last.transaction_code;
  }

  return all;
}

// ── GET /api/sumup/transactions
router.get("/sumup/transactions", async (req, res) => {
  const token = getToken();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, totalAmount: 0, count: 0, currency: "EUR", transactions: [] });
    return;
  }

  try {
    const items = await fetchAllTodayTransactions(token.accessToken);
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

export default router;

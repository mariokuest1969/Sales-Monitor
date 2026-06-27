import { Router } from "express";
import { saveToken, getToken, isTokenValid, clearToken } from "../lib/sumupToken";

const router = Router();

const CLIENT_ID = process.env["SUMUP_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["SUMUP_CLIENT_SECRET"]!;

function getRedirectUri(): string {
  const domain = (process.env["REPLIT_DOMAINS"] ?? "").split(",")[0].trim();
  return domain
    ? `https://${domain}/api/auth/sumup/callback`
    : "http://localhost/api/auth/sumup/callback";
}

// GET /api/auth/sumup/login — redirect URL for OAuth
router.get("/auth/sumup/login", (req, res) => {
  const redirectUri = getRedirectUri();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: "transactions.history user.profile",
  });
  const url = `https://api.sumup.com/authorize?${params.toString()}`;
  req.log.info({ redirectUri }, "SumUp OAuth login initiated");
  res.json({ url, redirectUri });
});

// GET /api/auth/sumup/callback — exchange code for token
router.get("/auth/sumup/callback", async (req, res) => {
  const code = req.query["code"] as string;
  if (!code) { res.status(400).send("Missing code"); return; }

  try {
    const redirectUri = getRedirectUri();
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
      res.status(500).send("Token exchange failed: " + err);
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
    // Close the popup and refresh the parent
    res.send(`<html><body><script>
      if (window.opener) { window.opener.location.reload(); window.close(); }
      else { window.location.href = '/'; }
    </script><p>Verbunden! Dieses Fenster schließt sich automatisch.</p></body></html>`);
  } catch (err) {
    req.log.error({ err }, "SumUp OAuth callback error");
    res.status(500).send("OAuth error");
  }
});

// GET /api/auth/sumup/status
router.get("/auth/sumup/status", (req, res) => {
  const token = getToken();
  const redirectUri = getRedirectUri();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri });
    return;
  }
  res.json({ connected: true, merchantName: token.merchantName, merchantCode: token.merchantCode, redirectUri });
});

// GET /api/auth/sumup/logout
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

// GET /api/sumup/transactions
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

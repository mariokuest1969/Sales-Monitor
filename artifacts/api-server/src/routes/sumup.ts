import { Router } from "express";
import { saveToken, getToken, isTokenValid, clearToken } from "../lib/sumupToken";

const router = Router();

const CLIENT_ID = process.env["SUMUP_CLIENT_ID"]!;
const CLIENT_SECRET = process.env["SUMUP_CLIENT_SECRET"]!;
const REDIRECT_URI = `https://${process.env["REPLIT_DOMAINS"]?.split(",")[0]}/api/auth/sumup/callback`;

// GET /api/auth/sumup/login — returns OAuth URL
router.get("/auth/sumup/login", (req, res) => {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "transactions.history user.profile",
  });
  const url = `https://api.sumup.com/authorize?${params.toString()}`;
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
    const tokenRes = await fetch("https://api.sumup.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URI,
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

    // Fetch merchant info
    const meRes = await fetch("https://api.sumup.com/v0.1/me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const me = meRes.ok ? await meRes.json() as { merchant_profile?: { merchant_code?: string; legal_name?: string } } : {};

    saveToken({
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: Date.now() + tokenData.expires_in * 1000,
      merchantCode: me.merchant_profile?.merchant_code ?? "",
      merchantName: me.merchant_profile?.legal_name ?? "",
    });

    req.log.info("SumUp OAuth connected successfully");
    // Redirect back to dashboard
    res.redirect("/");
  } catch (err) {
    req.log.error({ err }, "SumUp OAuth callback error");
    res.status(500).send("OAuth error");
  }
});

// GET /api/auth/sumup/status
router.get("/auth/sumup/status", (req, res) => {
  const token = getToken();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, merchantName: null, merchantCode: null });
    return;
  }
  res.json({ connected: true, merchantName: token.merchantName, merchantCode: token.merchantCode });
});

// GET /api/auth/sumup/logout
router.get("/auth/sumup/logout", (req, res) => {
  clearToken();
  res.json({ ok: true });
});

// GET /api/sumup/transactions — today's successful card transactions
router.get("/sumup/transactions", async (req, res) => {
  const token = getToken();
  if (!token || !isTokenValid()) {
    res.json({ connected: false, totalAmount: 0, count: 0, currency: "EUR", transactions: [] });
    return;
  }

  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const params = new URLSearchParams({
      newest_time: tomorrow.toISOString(),
      oldest_time: today.toISOString(),
      limit: "100",
      statuses: "SUCCESSFUL",
    });

    const txRes = await fetch(`https://api.sumup.com/v0.1/me/transactions/history?${params}`, {
      headers: { Authorization: `Bearer ${token.accessToken}` },
    });

    if (!txRes.ok) {
      const err = await txRes.text();
      req.log.warn({ status: txRes.status, err }, "SumUp transactions fetch failed");
      res.json({ connected: true, totalAmount: 0, count: 0, currency: "EUR", transactions: [] });
      return;
    }

    const data = await txRes.json() as {
      items?: Array<{
        id: string;
        amount: number;
        currency: string;
        status: string;
        timestamp: string;
        payment_type: string;
      }>;
    };

    const items = data.items ?? [];
    const totalAmount = items.reduce((sum, t) => sum + (t.amount ?? 0), 0);
    const currency = items[0]?.currency ?? "EUR";

    res.json({
      connected: true,
      totalAmount: Math.round(totalAmount * 100) / 100,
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

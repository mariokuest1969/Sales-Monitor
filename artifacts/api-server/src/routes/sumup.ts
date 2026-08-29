import { Router } from "express";

const router = Router();

const API_KEY = process.env["SUMUP_API_KEY"];

// ── GET /api/auth/sumup/status
router.get("/auth/sumup/status", async (req, res) => {
  if (!API_KEY) {
    res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
    return;
  }
  try {
    const meRes = await fetch("https://api.sumup.com/v0.1/me", {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    if (!meRes.ok) {
      req.log.warn({ status: meRes.status }, "SumUp /me check failed");
      res.json({ connected: false, merchantName: null, merchantCode: null, redirectUri: null });
      return;
    }
    const me = await meRes.json() as { merchant_profile?: { merchant_code?: string; legal_name?: string } };
    res.json({
      connected: true,
      merchantName: me.merchant_profile?.legal_name ?? "SumUp",
      merchantCode: me.merchant_profile?.merchant_code ?? "",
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

export async function fetchAllTodayTransactions(): Promise<SumupTx[]> {
  if (!API_KEY) return [];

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
      order: "descending",
    });
    if (oldestRef) params.set("oldest_ref", oldestRef);

    const res = await fetch(
      `https://api.sumup.com/v0.1/me/transactions/history?${params}`,
      { headers: { Authorization: `Bearer ${API_KEY}` } }
    );
    if (!res.ok) break;

    const data = await res.json() as { items?: SumupTx[] };
    const items = (data.items ?? []).filter((t: SumupTx) => t.status === "SUCCESSFUL");
    all.push(...items);
    if ((data.items ?? []).length < 100) break;

    const last = items[items.length - 1];
    if (!last?.transaction_code) break;
    oldestRef = last.transaction_code;
  }

  return all;
}

// ── GET /api/sumup/transactions
router.get("/sumup/transactions", async (req, res) => {
  if (!API_KEY) {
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

export default router;

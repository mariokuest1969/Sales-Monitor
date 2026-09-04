import { Router } from "express";
import {
  UpdateDropboxTokenBody,
  UpdateDropboxTokenResponse,
} from "@workspace/api-zod";
import {
  saveDropboxAccessToken,
  verifyDropboxAccessToken,
  verifyDropboxWriteAccess,
} from "../lib/dropboxCredentials";
import { isAdminPasswordValid } from "../lib/sumupCredentials";

const router = Router();
const attempts = new Map<string, { count: number; blockedUntil: number }>();

router.put("/admin/dropbox-token", async (req, res): Promise<void> => {
  const parsed = UpdateDropboxTokenBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Admin-Passwort oder Dropbox-Token fehlt bzw. ist ungültig." });
    return;
  }

  const clientId = req.ip || "unknown";
  const attempt = attempts.get(clientId);
  if (attempt?.blockedUntil && attempt.blockedUntil > Date.now()) {
    res.status(429).json({ error: "Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen." });
    return;
  }

  if (!isAdminPasswordValid(parsed.data.adminPassword)) {
    const count = (attempt?.count ?? 0) + 1;
    attempts.set(clientId, {
      count,
      blockedUntil: count >= 5 ? Date.now() + 15 * 60 * 1000 : 0,
    });
    req.log.warn({ clientId, count }, "Invalid admin password for Dropbox token update");
    res.status(401).json({ error: "Admin-Passwort ist falsch." });
    return;
  }

  try {
    const token = parsed.data.token.trim();
    const account = await verifyDropboxAccessToken(token);
    if (!account) {
      res.status(400).json({ error: "Der neue Dropbox-Token wurde von Dropbox abgelehnt." });
      return;
    }
    if (!await verifyDropboxWriteAccess(token)) {
      res.status(400).json({ error: "Der Dropbox-Token besitzt keinen Schreibzugriff auf den Journal-Ordner." });
      return;
    }

    const updatedAt = await saveDropboxAccessToken(token);
    attempts.delete(clientId);
    req.log.info({ accountId: account.accountId }, "Dropbox access token updated");
    res.json(UpdateDropboxTokenResponse.parse({
      success: true,
      connected: true,
      displayName: account.displayName,
      updatedAt: updatedAt.toISOString(),
    }));
  } catch (err) {
    req.log.error({ err }, "Failed to update Dropbox access token");
    res.status(500).json({ error: "Der Dropbox-Token konnte nicht gespeichert werden." });
  }
});

export default router;
import { Router } from "express";
import {
  UpdateDropboxCredentialsBody,
  UpdateDropboxCredentialsResponse,
} from "@workspace/api-zod";
import {
  exchangeDropboxRefreshToken,
  saveDropboxOAuthCredentials,
  verifyDropboxAccessToken,
  verifyDropboxWriteAccess,
} from "../lib/dropboxCredentials";
import { isAdminPasswordValid } from "../lib/sumupCredentials";

const router = Router();
const attempts = new Map<string, { count: number; blockedUntil: number }>();

router.put("/admin/dropbox-credentials", async (req, res): Promise<void> => {
  const parsed = UpdateDropboxCredentialsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Admin-Passwort oder Dropbox-OAuth2-Zugangsdaten fehlen bzw. sind ungültig." });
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
    req.log.warn({ clientId, count }, "Invalid admin password for Dropbox OAuth credential update");
    res.status(401).json({ error: "Admin-Passwort ist falsch." });
    return;
  }

  try {
    const credentials = {
      appKey: parsed.data.appKey.trim(),
      appSecret: parsed.data.appSecret.trim(),
      refreshToken: parsed.data.refreshToken.trim(),
    };
    const refreshed = await exchangeDropboxRefreshToken(credentials);
    if (!refreshed) {
      res.status(400).json({ error: "App Key, App Secret oder OAuth2 Refresh Token wurden von Dropbox abgelehnt." });
      return;
    }
    const account = await verifyDropboxAccessToken(refreshed.accessToken);
    if (!account) {
      res.status(400).json({ error: "Der erneuerte Dropbox-Zugang wurde von Dropbox abgelehnt." });
      return;
    }
    if (!await verifyDropboxWriteAccess(refreshed.accessToken)) {
      res.status(400).json({ error: "Der Dropbox-Zugang besitzt keinen Schreibzugriff auf den Journal-Ordner." });
      return;
    }

    const updatedAt = await saveDropboxOAuthCredentials(credentials);
    attempts.delete(clientId);
    req.log.info({ accountId: account.accountId }, "Dropbox OAuth credentials updated");
    res.json(UpdateDropboxCredentialsResponse.parse({
      success: true,
      connected: true,
      displayName: account.displayName,
      updatedAt: updatedAt.toISOString(),
    }));
  } catch (err) {
    req.log.error({ err }, "Failed to update Dropbox OAuth credentials");
    res.status(500).json({ error: "Die Dropbox-OAuth2-Zugangsdaten konnten nicht gespeichert werden." });
  }
});

export default router;
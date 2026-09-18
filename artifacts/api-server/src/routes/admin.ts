import { randomBytes } from "crypto";
import { Router, type Response } from "express";
import {
  FinishDropboxOAuthQueryParams,
  StartDropboxOAuthBody,
  StartDropboxOAuthResponse,
} from "@workspace/api-zod";
import {
  consumePendingDropboxOAuth,
  exchangeDropboxAuthorizationCode,
  saveDropboxOAuthCredentials,
  savePendingDropboxOAuth,
  verifyDropboxAccessToken,
  verifyDropboxWriteAccess,
} from "../lib/dropboxCredentials";
import { isAdminPasswordValid } from "../lib/sumupCredentials";

const router = Router();
const attempts = new Map<string, { count: number; blockedUntil: number }>();
const OAUTH_TTL_MS = 10 * 60 * 1000;

function publicAppUrl(): string {
  const configured = process.env["PUBLIC_APP_URL"]?.trim().replace(/\/+$/, "");
  if (!configured || !configured.startsWith("https://")) {
    throw new Error("PUBLIC_APP_URL must be configured with an HTTPS URL");
  }
  return configured;
}

function callbackUri(): string {
  return `${publicAppUrl()}/api/admin/dropbox-oauth/callback`;
}

function redirectToApp(res: Response, result: string): void {
  const destination = new URL(publicAppUrl());
  destination.searchParams.set("dropbox", result);
  res.redirect(302, destination.toString());
}

router.post("/admin/dropbox-oauth/start", async (req, res): Promise<void> => {
  const parsed = StartDropboxOAuthBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Admin-Passwort, Dropbox App Key oder App Secret fehlt bzw. ist ungültig." });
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
    req.log.warn({ clientId, count }, "Invalid admin password for Dropbox OAuth start");
    res.status(401).json({ error: "Admin-Passwort ist falsch." });
    return;
  }

  try {
    const state = randomBytes(32).toString("base64url");
    const redirectUri = callbackUri();
    await savePendingDropboxOAuth({
      state,
      appKey: parsed.data.appKey.trim(),
      appSecret: parsed.data.appSecret.trim(),
      redirectUri,
      expiresAt: Date.now() + OAUTH_TTL_MS,
    });
    attempts.delete(clientId);

    const authorizationUrl = new URL("https://www.dropbox.com/oauth2/authorize");
    authorizationUrl.searchParams.set("client_id", parsed.data.appKey.trim());
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("token_access_type", "offline");
    authorizationUrl.searchParams.set("redirect_uri", redirectUri);
    authorizationUrl.searchParams.set("state", state);

    res.json(StartDropboxOAuthResponse.parse({
      authorizationUrl: authorizationUrl.toString(),
      redirectUri,
    }));
  } catch (err) {
    req.log.error({ err }, "Failed to start Dropbox OAuth");
    res.status(500).json({ error: "Die Dropbox-Autorisierung konnte nicht gestartet werden." });
  }
});

router.get("/admin/dropbox-oauth/callback", async (req, res): Promise<void> => {
  const parsed = FinishDropboxOAuthQueryParams.safeParse(req.query);
  if (!parsed.success || !parsed.data.state) {
    redirectToApp(res, "invalid-state");
    return;
  }

  if (parsed.data.error) {
    await consumePendingDropboxOAuth(parsed.data.state);
    redirectToApp(res, parsed.data.error === "access_denied" ? "denied" : "dropbox-error");
    return;
  }

  if (!parsed.data.code) {
    await consumePendingDropboxOAuth(parsed.data.state);
    redirectToApp(res, "missing-code");
    return;
  }

  try {
    const pending = await consumePendingDropboxOAuth(parsed.data.state);
    if (!pending) {
      redirectToApp(res, "invalid-state");
      return;
    }

    const exchanged = await exchangeDropboxAuthorizationCode(
      pending.appKey,
      pending.appSecret,
      parsed.data.code,
      pending.redirectUri,
    );
    if (!exchanged.ok) {
      redirectToApp(res, exchanged.reason === "invalid_client" ? "invalid-client" : "token-error");
      return;
    }

    const account = await verifyDropboxAccessToken(exchanged.accessToken);
    if (!account) {
      redirectToApp(res, "account-error");
      return;
    }
    if (!await verifyDropboxWriteAccess(exchanged.accessToken)) {
      redirectToApp(res, "write-access");
      return;
    }

    await saveDropboxOAuthCredentials({
      appKey: pending.appKey,
      appSecret: pending.appSecret,
      refreshToken: exchanged.refreshToken,
    });
    req.log.info({ accountId: account.accountId }, "Dropbox OAuth authorization completed");
    redirectToApp(res, "success");
  } catch (err) {
    req.log.error({ err }, "Failed to finish Dropbox OAuth");
    redirectToApp(res, "server-error");
  }
});

export default router;
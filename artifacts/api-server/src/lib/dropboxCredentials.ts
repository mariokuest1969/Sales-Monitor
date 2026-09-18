import {
  deleteEncryptedSetting,
  getEncryptedSetting,
  saveEncryptedSetting,
} from "./sumupCredentials";
import path from "path";
import { createHash } from "crypto";
import { logger } from "./logger";

const CREDENTIALS_SETTING_KEY = "dropbox_oauth_credentials";
const PENDING_OAUTH_SETTING_KEY = "dropbox_oauth_pending";
const LEGACY_TOKEN_SETTING_KEY = "dropbox_access_token";
let preferredPathMode: "full" | "app-folder" | null = null;
let cachedAccessToken: { token: string; expiresAt: number; credentialsHash: string } | null = null;
let refreshUnavailableUntil = 0;

export interface DropboxOAuthCredentials {
  appKey: string;
  appSecret: string;
  refreshToken: string;
}

export interface PendingDropboxOAuth {
  state: string;
  appKey: string;
  appSecret: string;
  redirectUri: string;
  expiresAt: number;
}

export type DropboxOAuthFailureReason =
  | "invalid_client"
  | "invalid_grant"
  | "unsupported_grant_type"
  | "dropbox_error";

export type DropboxOAuthExchangeResult =
  | { ok: true; accessToken: string; expiresIn: number }
  | { ok: false; reason: DropboxOAuthFailureReason };

export type DropboxAuthorizationCodeExchangeResult =
  | {
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    }
  | { ok: false; reason: DropboxOAuthFailureReason };

function appFolderRelativePath(dropboxPath: string): string | null {
  const match = dropboxPath.match(/^\/Apps\/[^/]+(\/.*)$/i);
  return match?.[1] ?? null;
}

export function getManualDropboxPathCandidates(dropboxPath: string): string[] {
  const relativePath = appFolderRelativePath(dropboxPath);
  if (!relativePath) return [dropboxPath];
  if (preferredPathMode === "app-folder") return [relativePath, dropboxPath];
  if (preferredPathMode === "full") return [dropboxPath, relativePath];
  return [dropboxPath, relativePath];
}

export function rememberManualDropboxPath(configuredPath: string, acceptedPath: string): void {
  preferredPathMode = configuredPath === acceptedPath ? "full" : "app-folder";
}

export interface DropboxAccount {
  accountId: string;
  displayName: string;
  email: string;
}

function credentialsHash(credentials: DropboxOAuthCredentials): string {
  return createHash("sha256")
    .update(`${credentials.appKey}\0${credentials.appSecret}\0${credentials.refreshToken}`)
    .digest("hex");
}

async function getDropboxOAuthCredentials(): Promise<DropboxOAuthCredentials | null> {
  const encrypted = await getEncryptedSetting(CREDENTIALS_SETTING_KEY);
  if (!encrypted) return null;
  try {
    const parsed = JSON.parse(encrypted) as Partial<DropboxOAuthCredentials>;
    if (!parsed.appKey || !parsed.appSecret || !parsed.refreshToken) {
      throw new Error("Incomplete Dropbox OAuth credentials");
    }
    return {
      appKey: parsed.appKey,
      appSecret: parsed.appSecret,
      refreshToken: parsed.refreshToken,
    };
  } catch (err) {
    logger.warn({ err }, "Stored Dropbox OAuth credentials are invalid");
    await deleteEncryptedSetting(CREDENTIALS_SETTING_KEY);
    return null;
  }
}

export async function exchangeDropboxRefreshTokenDetailed(
  credentials: DropboxOAuthCredentials,
): Promise<DropboxOAuthExchangeResult> {
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: credentials.refreshToken,
  });
  const response = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${credentials.appKey}:${credentials.appSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) {
    let reason: DropboxOAuthFailureReason = "dropbox_error";
    try {
      const errorBody = await response.json() as { error?: unknown };
      if (
        errorBody.error === "invalid_client"
        || errorBody.error === "invalid_grant"
        || errorBody.error === "unsupported_grant_type"
      ) {
        reason = errorBody.error;
      }
    } catch {
      // Dropbox may return a non-JSON error page; do not expose its body.
    }
    logger.warn({ status: response.status, reason }, "Dropbox OAuth refresh failed");
    return { ok: false, reason };
  }
  const result = await response.json() as {
    access_token?: string;
    expires_in?: number;
  };
  if (!result.access_token) return { ok: false, reason: "dropbox_error" };
  return {
    ok: true,
    accessToken: result.access_token,
    expiresIn: result.expires_in ?? 14_400,
  };
}

export async function exchangeDropboxRefreshToken(
  credentials: DropboxOAuthCredentials,
): Promise<{ accessToken: string; expiresIn: number } | null> {
  const result = await exchangeDropboxRefreshTokenDetailed(credentials);
  if (!result.ok) return null;
  return {
    accessToken: result.accessToken,
    expiresIn: result.expiresIn,
  };
}

export async function exchangeDropboxAuthorizationCode(
  appKey: string,
  appSecret: string,
  code: string,
  redirectUri: string,
): Promise<DropboxAuthorizationCodeExchangeResult> {
  const body = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
  });
  const response = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${appKey}:${appSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) {
    let reason: DropboxOAuthFailureReason = "dropbox_error";
    try {
      const errorBody = await response.json() as { error?: unknown };
      if (
        errorBody.error === "invalid_client"
        || errorBody.error === "invalid_grant"
        || errorBody.error === "unsupported_grant_type"
      ) {
        reason = errorBody.error;
      }
    } catch {
      // Do not expose arbitrary Dropbox response bodies.
    }
    logger.warn({ status: response.status, reason }, "Dropbox authorization code exchange failed");
    return { ok: false, reason };
  }
  const result = await response.json() as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!result.access_token || !result.refresh_token) {
    return { ok: false, reason: "dropbox_error" };
  }
  return {
    ok: true,
    accessToken: result.access_token,
    refreshToken: result.refresh_token,
    expiresIn: result.expires_in ?? 14_400,
  };
}

export async function savePendingDropboxOAuth(pending: PendingDropboxOAuth): Promise<void> {
  await saveEncryptedSetting(PENDING_OAUTH_SETTING_KEY, JSON.stringify(pending));
}

export async function consumePendingDropboxOAuth(state: string): Promise<PendingDropboxOAuth | null> {
  const encrypted = await getEncryptedSetting(PENDING_OAUTH_SETTING_KEY);
  await deleteEncryptedSetting(PENDING_OAUTH_SETTING_KEY);
  if (!encrypted) return null;
  try {
    const pending = JSON.parse(encrypted) as PendingDropboxOAuth;
    if (
      pending.state !== state
      || !pending.appKey
      || !pending.appSecret
      || !pending.redirectUri
      || pending.expiresAt <= Date.now()
    ) {
      return null;
    }
    return pending;
  } catch {
    return null;
  }
}

export async function getDropboxAccessToken(): Promise<string | null> {
  const credentials = await getDropboxOAuthCredentials();
  if (!credentials) return null;
  const hash = credentialsHash(credentials);
  if (
    cachedAccessToken
    && cachedAccessToken.credentialsHash === hash
    && cachedAccessToken.expiresAt > Date.now() + 60_000
  ) {
    return cachedAccessToken.token;
  }
  if (refreshUnavailableUntil > Date.now()) return null;
  const refreshed = await exchangeDropboxRefreshToken(credentials);
  if (!refreshed) {
    refreshUnavailableUntil = Date.now() + 60_000;
    return null;
  }
  cachedAccessToken = {
    token: refreshed.accessToken,
    expiresAt: Date.now() + refreshed.expiresIn * 1000,
    credentialsHash: hash,
  };
  refreshUnavailableUntil = 0;
  return refreshed.accessToken;
}

export function invalidateDropboxAccessToken(): void {
  cachedAccessToken = null;
}

export async function saveDropboxOAuthCredentials(
  credentials: DropboxOAuthCredentials,
): Promise<Date> {
  const updatedAt = await saveEncryptedSetting(
    CREDENTIALS_SETTING_KEY,
    JSON.stringify(credentials),
  );
  await deleteEncryptedSetting(LEGACY_TOKEN_SETTING_KEY);
  cachedAccessToken = null;
  refreshUnavailableUntil = 0;
  return updatedAt;
}

export async function verifyDropboxAccessToken(token: string): Promise<DropboxAccount | null> {
  const response = await fetch("https://api.dropboxapi.com/2/users/get_current_account", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: "null",
  });
  if (!response.ok) return null;
  const account = await response.json() as {
    account_id: string;
    name?: { display_name?: string };
    email?: string;
  };
  return {
    accountId: account.account_id,
    displayName: account.name?.display_name ?? "Dropbox",
    email: account.email ?? "",
  };
}

export async function verifyDropboxWriteAccess(token: string): Promise<boolean> {
  const journalPath = process.env["DROPBOX_JOURNAL_PATH"];
  if (!journalPath) return false;
  for (const candidate of getManualDropboxPathCandidates(journalPath)) {
    const probePath = path.posix.join(path.posix.dirname(candidate), ".umsatz_monitor_token_check");
    const upload = await fetch("https://content.dropboxapi.com/2/files/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": JSON.stringify({
          path: probePath,
          mode: "overwrite",
          autorename: false,
          mute: true,
        }),
      },
      body: Buffer.from("write-check", "utf8"),
    });
    if (!upload.ok) {
      if (upload.status === 409) continue;
      return false;
    }

    await fetch("https://api.dropboxapi.com/2/files/delete_v2", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path: probePath }),
    });
    rememberManualDropboxPath(journalPath, candidate);
    return true;
  }
  return false;
}
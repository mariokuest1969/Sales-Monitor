import {
  deleteEncryptedSetting,
  getEncryptedSetting,
  saveEncryptedSetting,
} from "./sumupCredentials";
import path from "path";

const SETTING_KEY = "dropbox_access_token";
let preferredPathMode: "full" | "app-folder" | null = null;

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

export async function getDropboxAccessToken(): Promise<string | null> {
  return getEncryptedSetting(SETTING_KEY);
}

export async function saveDropboxAccessToken(token: string): Promise<Date> {
  return saveEncryptedSetting(SETTING_KEY, token);
}

export async function clearDropboxAccessToken(): Promise<void> {
  await deleteEncryptedSetting(SETTING_KEY);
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
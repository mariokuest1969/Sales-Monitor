import { ReplitConnectors } from "@replit/connectors-sdk";
import { getDropboxAccessToken, getManualDropboxPathCandidates, rememberManualDropboxPath } from "./dropboxCredentials";
import { appendArchiveCsv, type ArchiveEvent } from "./monthlyArchiveCsv";

const MAX_BYTES = 100 * 1024 * 1024;
export interface VersionedFile { text: string; rev: string }
export interface VersionedArchiveStorage {
  read(path: string): Promise<VersionedFile | null>;
  write(path: string, text: string, revision: string | null): Promise<"ok" | "conflict">;
}

/** Never use overwrite, or switch Dropbox accounts between the read and the write. */
export async function createMonthlyDropboxStorage(options?: { accessToken: string }): Promise<VersionedArchiveStorage> {
  const token = options?.accessToken ?? await getDropboxAccessToken();
  const connector = token ? null : new ReplitConnectors();
  const paths = new Map<string, string>();
  const metadata = async (endpoint: string, body: unknown) => token
    ? fetch(`https://api.dropboxapi.com/2/${endpoint}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    })
    : connector!.proxy("dropbox", `/2/${endpoint}`, { method: "POST", body });

  // Resolve the journal's account-root/app-folder mode before creating any new path.
  // Otherwise an initial upload could create a second nested Apps/... hierarchy.
  if (!options) {
    const source = process.env["DROPBOX_JOURNAL_PATH"];
    if (!source) throw new Error("Monthly archive requires a Dropbox journal path");
    const candidates = token ? getManualDropboxPathCandidates(source) : [source];
    let found = false;
    for (const candidate of candidates) {
      const response = await metadata("files/get_temporary_link", { path: candidate });
      if (response.ok) {
        if (token) rememberManualDropboxPath(source, candidate);
        found = true; break;
      }
      if (response.status !== 409) throw new Error(`Monthly archive journal verification failed (${response.status})`);
      const error = await response.json() as { error_summary?: string };
      if (!error.error_summary?.startsWith("path/not_found/")) throw new Error("Monthly archive journal path rejected");
    }
    if (!found) throw new Error("Monthly archive journal not found; no destination created");
  }

  return {
    async read(filePath) {
      const candidates = token ? getManualDropboxPathCandidates(filePath) : [filePath];
      for (const candidate of candidates) {
        const response = await metadata("files/get_temporary_link", { path: candidate });
        if (response.status === 409) {
          const error = await response.json() as { error_summary?: string };
          if (error.error_summary?.startsWith("path/not_found/")) continue;
          throw new Error(`Monthly Dropbox read rejected (${response.status})`);
        }
        if (!response.ok) throw new Error(`Monthly Dropbox read failed (${response.status})`);
        const result = await response.json() as { link: string; metadata: { rev: string; size: number } };
        if (!result.metadata.rev || result.metadata.size > MAX_BYTES) throw new Error("Monthly Dropbox file missing revision or too large");
        const download = await fetch(result.link, { signal: AbortSignal.timeout(30_000) });
        if (!download.ok) throw new Error(`Monthly Dropbox download failed (${download.status})`);
        const text = await download.text();
        if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("Monthly Dropbox archive exceeds size limit");
        paths.set(filePath, candidate);
        return { text, rev: result.metadata.rev };
      }
      // First creation follows the path mode already established by journal synchronization.
      paths.set(filePath, candidates[0]);
      return null;
    },
    async write(filePath, text, revision) {
      const bytes = Buffer.from(text, "utf8");
      if (bytes.length > MAX_BYTES) throw new Error("Monthly Dropbox archive exceeds size limit; no data overwritten");
      const commit = {
        path: paths.get(filePath) ?? filePath,
        mode: revision ? { ".tag": "update", update: revision } : { ".tag": "add" },
        autorename: false, mute: true, strict_conflict: true,
      };
      let response: Response;
      if (token) {
        response = await fetch("https://content.dropboxapi.com/2/files/upload", {
          method: "POST", headers: {
            Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream",
            "Dropbox-API-Arg": JSON.stringify(commit),
          }, body: bytes, signal: AbortSignal.timeout(60_000),
        });
      } else {
        const linkResponse = await metadata("files/get_temporary_upload_link", { commit_info: commit, duration: 300 });
        if (!linkResponse.ok) throw new Error(`Monthly Dropbox upload link failed (${linkResponse.status})`);
        const { link } = await linkResponse.json() as { link: string };
        response = await fetch(link, {
          method: "POST", headers: { "Content-Type": "application/octet-stream" },
          body: bytes, signal: AbortSignal.timeout(60_000),
        });
      }
      if (response.status === 409) return "conflict";
      if (!response.ok) throw new Error(`Monthly Dropbox upload failed (${response.status})`);
      return "ok";
    },
  };
}

export async function appendMonthlyFile(
  storage: VersionedArchiveStorage, destination: string, table: string, events: ArchiveEvent[],
): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await storage.read(destination);
    const next = appendArchiveCsv(current?.text ?? null, table, events);
    if (next === null) return;
    if (await storage.write(destination, next, current?.rev ?? null) === "ok") return;
  }
  throw new Error("Monthly Dropbox archive has concurrent changes; queued for retry");
}

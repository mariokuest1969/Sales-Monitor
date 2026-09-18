import https from "https";
import { ReplitConnectors } from "@replit/connectors-sdk";
import {
  getDropboxAccessToken,
  getManualDropboxPathCandidates,
  invalidateDropboxAccessToken,
  rememberManualDropboxPath,
} from "./dropboxCredentials";
import { logger } from "./logger";

function uploadViaHttps(link: string, body: Buffer): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(link);
    const req = https.request(
      {
        hostname: url.hostname,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": body.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

export async function uploadBufferToDropbox(destinationPath: string, content: Buffer): Promise<void> {
  const accessToken = await getDropboxAccessToken();
  if (accessToken) {
    let response: Response | null = null;
    for (const candidate of getManualDropboxPathCandidates(destinationPath)) {
      response = await fetch("https://content.dropboxapi.com/2/files/upload", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/octet-stream",
          "Dropbox-API-Arg": JSON.stringify({
            path: candidate,
            mode: "overwrite",
            autorename: false,
            mute: true,
          }),
        },
        body: content,
      });
      if (response.ok) {
        rememberManualDropboxPath(destinationPath, candidate);
        break;
      }
      if (response.status !== 409) break;
    }
    if (!response) throw new Error("Dropbox direct upload did not run");
    if (response.ok) {
      return;
    }
    if (response.status === 401 || response.status === 409) {
      if (response.status === 401) invalidateDropboxAccessToken();
      logger.warn(
        { status: response.status },
        "Manual Dropbox OAuth upload failed; using managed Dropbox connection",
      );
    } else {
      throw new Error(`Dropbox direct upload failed (${response.status}): ${await response.text()}`);
    }
  }

  const connectors = new ReplitConnectors();
  const linkRes = await connectors.proxy("dropbox", "/2/files/get_temporary_upload_link", {
    method: "POST",
    body: {
      commit_info: {
        path: destinationPath,
        mode: "overwrite",
        autorename: false,
        mute: true,
      },
      duration: 3600,
    },
  });

  if (!linkRes.ok) {
    const response = await linkRes.text();
    throw new Error(`Dropbox upload link failed (${linkRes.status}): ${response}`);
  }

  const { link } = await linkRes.json() as { link: string };
  const uploadRes = await uploadViaHttps(link, content);
  if (uploadRes.status < 200 || uploadRes.status >= 300) {
    throw new Error(`Dropbox upload failed (${uploadRes.status}): ${uploadRes.text}`);
  }
}
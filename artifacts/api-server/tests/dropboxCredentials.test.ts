import assert from "node:assert/strict";
import test from "node:test";
import {
  exchangeDropboxAuthorizationCode,
  exchangeDropboxRefreshToken,
  exchangeDropboxRefreshTokenDetailed,
} from "../src/lib/dropboxCredentials";

test("exchanges Dropbox refresh credentials without exposing them in the URL", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.dropboxapi.com/oauth2/token");
    assert.equal(init?.method, "POST");
    assert.equal(
      (init?.headers as Record<string, string>)["Authorization"],
      `Basic ${Buffer.from("app-key:app-secret").toString("base64")}`,
    );
    assert.equal(
      (init?.headers as Record<string, string>)["Content-Type"],
      "application/x-www-form-urlencoded",
    );
    const body = init?.body as URLSearchParams;
    assert.equal(body.get("grant_type"), "refresh_token");
    assert.equal(body.get("refresh_token"), "refresh-token");
    assert.equal(String(input).includes("refresh-token"), false);
    return Response.json({ access_token: "short-lived-access-token", expires_in: 3600 });
  };

  try {
    assert.deepEqual(
      await exchangeDropboxRefreshToken({
        appKey: "app-key",
        appSecret: "app-secret",
        refreshToken: "refresh-token",
      }),
      { accessToken: "short-lived-access-token", expiresIn: 3600 },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("returns null when Dropbox rejects the refresh credentials", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: "invalid_grant" }, { status: 400 });

  try {
    assert.equal(
      await exchangeDropboxRefreshToken({
        appKey: "invalid-key",
        appSecret: "invalid-secret",
        refreshToken: "invalid-refresh-token",
      }),
      null,
    );
    assert.deepEqual(
      await exchangeDropboxRefreshTokenDetailed({
        appKey: "invalid-key",
        appSecret: "invalid-secret",
        refreshToken: "invalid-refresh-token",
      }),
      { ok: false, reason: "invalid_grant" },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("exchanges an authorization code for a refresh token without putting secrets in the URL", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), "https://api.dropboxapi.com/oauth2/token");
    assert.equal(init?.method, "POST");
    assert.equal(
      (init?.headers as Record<string, string>)["Authorization"],
      `Basic ${Buffer.from("app-key:app-secret").toString("base64")}`,
    );
    const body = init?.body as URLSearchParams;
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("code"), "one-time-code");
    assert.equal(
      body.get("redirect_uri"),
      "https://sales-monitor-live.replit.app/api/admin/dropbox-oauth/callback",
    );
    assert.equal(String(input).includes("one-time-code"), false);
    assert.equal(String(input).includes("app-secret"), false);
    return Response.json({
      access_token: "short-lived-access-token",
      refresh_token: "long-lived-refresh-token",
      expires_in: 3600,
    });
  };

  try {
    assert.deepEqual(
      await exchangeDropboxAuthorizationCode(
        "app-key",
        "app-secret",
        "one-time-code",
        "https://sales-monitor-live.replit.app/api/admin/dropbox-oauth/callback",
      ),
      {
        ok: true,
        accessToken: "short-lived-access-token",
        refreshToken: "long-lived-refresh-token",
        expiresIn: 3600,
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
---
name: Dropbox connector write scope
description: Why Dropbox uploads via get_temporary_upload_link can fail with 409 even though the code is correct
---

If a Dropbox connector connection was set up using Replit's shared "OpenInt platform credentials" (the default, no custom OAuth app), its allowed scopes are capped to read-only: `account_info.read`, `files.content.read`, `files.metadata.read`. There is no `files.content.write` in that scope enum.

Symptom: `/2/files/get_temporary_upload_link` succeeds (200, returns a valid link), but the actual POST of file bytes to that link fails deterministically with 409 `"Temporary upload link led to invalid upload attempt."` — regardless of HTTP client (fetch vs raw https), headers, body encoding, or target path. Downloads (`get_temporary_link` + GET) keep working fine since read scope is present.

**Why:** the link-creation call is a metadata-level operation that doesn't strictly enforce content-write scope, but the actual content write does — Dropbox reports this as a generic 409 rather than a clear 401/403, which makes it look like a code/encoding bug when it's actually a permissions bug.

**How to apply:** if a Dropbox (or similar OAuth connector) write operation fails with a generic/confusing error despite correct-looking code, check the connection's granted scopes before debugging further. Fix: in the code_execution sandbox, call `searchIntegrations("dropbox")` to get the connection id, then `proposeIntegration(connectionId)` to trigger re-authorization — if the user has configured a custom Dropbox app (own client_id/secret, set up via dropbox.com/developers/apps with `files.content.write` etc. enabled under Permissions), re-running proposeIntegration re-authorizes with the full scope set from that app instead of the capped shared-credential scopes.

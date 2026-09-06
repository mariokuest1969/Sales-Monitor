---
name: Dropbox file download via connectors-sdk
description: How to correctly download file content from Dropbox using the Replit connectors-sdk proxy
---

The Replit connectors-sdk proxy routes all requests to `api.dropboxapi.com`. The Dropbox file download endpoint lives on `content.dropboxapi.com`, so calling `/2/files/download` directly through the proxy returns a 404 HTML page from www.dropbox.com.

**The working pattern (two-step):**
1. `POST /2/files/get_temporary_link` with body `{ path: "..." }` — returns `{ link, metadata }`
2. `fetch(link)` directly — no auth needed, temporary URLs are pre-signed

**Why:** The proxy only knows one base URL per connector. Dropbox splits its API across two domains (api vs content). The temporary link approach bypasses this entirely.

**How to apply:** Any time you need to read file content from Dropbox via the Replit connectors-sdk, use this two-step approach. Direct `/2/files/download` calls through the proxy will always fail with a www.dropbox.com 404.

For manually supplied Dropbox tokens, account scope also changes path semantics: an App Folder token already treats `/Apps/<app-name>` as its root, while a Full Dropbox token expects the complete path.

**Why:** Sending a complete `/Apps/<app-name>/...` path with an App Folder token returns `409 path/not_found`, which can look like an authentication expiry even though the token is valid.

**How to apply:** For manual tokens, try the configured full path and the same path with `/Apps/<app-name>` removed, remember the successful mode, and fall back to the managed connector if neither works.

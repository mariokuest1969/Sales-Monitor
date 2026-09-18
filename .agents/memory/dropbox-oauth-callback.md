---
name: Dropbox OAuth callback
description: Security and reliability rules for the Dropbox authorization-code callback.
---

Use an explicitly configured production URL for the Dropbox callback, and persist the one-time OAuth state encrypted in the database with a short expiry.

**Why:** Request headers can be manipulated, and in-memory state can disappear or land on another process under autoscaling. Either can break the callback or expose an authorization code.

**How to apply:** Build both authorization and token-exchange redirect URIs from the configured public app URL. Consume the encrypted state before exchanging the code, and redirect with allowlisted result codes only.

The complete production authorization flow was confirmed working on September 18, 2026 after the exact callback URI was registered in the matching Dropbox app.
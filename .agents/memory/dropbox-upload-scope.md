---
name: Dropbox upload capability
description: Why the visible Dropbox OAuth scope list is not enough to determine whether temporary-link uploads work
---

Do not infer Dropbox write capability solely from the scopes shown by connection inspection. A connection may list only read-oriented scopes while a real `get_temporary_upload_link` flow and the subsequent byte upload still succeed.

**Why:** In this project, the connection inspection reported only `account_info.read`, `files.content.read`, and `files.metadata.read`, but a ZIP upload through a temporary upload link succeeded and the resulting file was downloaded from Dropbox and validated. Earlier failures with a generic 409 were therefore not a reliable permanent scope diagnosis.

**How to apply:** For a requested Dropbox write, perform one safe, user-authorized test upload and verify it by reading the file back. Treat the actual API result as authoritative; investigate a failing status and body before requesting reauthorization.

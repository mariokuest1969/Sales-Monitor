---
name: Decision storage safety
description: Why user-entered reconciliation decisions must not use credential fallback semantics.
---

Persisted business decisions must fail visibly when unreadable, without deleting the encrypted value or treating an error as an empty day.

**Why:** The existing credential-setting reader intentionally removes values it cannot decrypt and can return a fallback on database failures. That recovery behavior is unsafe for user-entered financial decisions: it could silently erase exclusions or allow a newer save to overwrite unreadable assignments.

**How to apply:** Reuse the encryption format, but use strict, non-destructive reads and transactional writes for decision data. Keep the admin password out of the saved payload.

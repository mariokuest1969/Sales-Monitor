---
name: API test bundling
description: Why bundled Node API tests use CommonJS output.
---

Keep bundled Node API tests on CommonJS output when the module graph includes PostgreSQL.

**Why:** The `pg` dependency uses dynamic Node `require` calls. Bundling that graph as ESM fails at runtime before tests execute, even though application typechecks and builds pass.

**How to apply:** When extending the API test runner, preserve CommonJS bundle output unless the PostgreSQL dependency is fully isolated or the runner no longer bundles dependencies.
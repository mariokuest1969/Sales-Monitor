---
name: pnpm security auto-fix behavior
description: Shared-workspace behavior and safeguards when applying dependency audit fixes.
---

Treat pnpm audit auto-fixes as proposed dependency constraints, not a completed installation.

**Why:** In this environment, running `pnpm audit --fix` from nested manifests (including bundled templates) rewrites the root workspace configuration, drops comments, and adds overlapping, unbounded replacement ranges. It does not regenerate the lockfile or replace installed packages.

**How to apply:** Still run the command from every manifest directory when requested. Preserve release-age safeguards, consolidate overlapping security overrides into compatible version ranges, update direct vulnerable pins, then install and verify both the lockfile and a fresh dependency scan.

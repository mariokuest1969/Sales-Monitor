---
name: Code generation compatibility
description: Why code-generator defaults cannot be assumed to match this workspace's dependency versions.
---

Keep code-generator compatibility options explicit for the dependency majors actually installed.

**Why:** Regeneration selected newer Zod APIs and an older React Query hook format than the consuming workspace supported. The generator itself reported success, but its chained TypeScript check failed.

**How to apply:** When upgrading the generator or these libraries, check their compatibility options together and regenerate before relying on the generated interfaces. Do not patch generated output to repair a version mismatch.

---
name: Archive test isolation
description: Why daily archive tests must not inherit live payment integration credentials.
---

Daily archive regression tests must run without live SumUp credentials or other integrations that can add environment-dependent files to the ZIP.

**Why:** The archive builder includes live successful SumUp transactions whenever credentials are present. Inheriting those credentials makes expected ZIP entries depend on current production-like data rather than the journal fixture.

**How to apply:** Keep archive tests network-isolated and explicitly remove payment integration credentials from the child test environment before importing archive modules.
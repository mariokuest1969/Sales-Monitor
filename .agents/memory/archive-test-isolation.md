---
name: Archive test isolation
description: Why daily archive tests must not inherit live payment integration credentials.
---

Daily archive regression tests must run without live SumUp credentials, stored app settings, or other integrations that can add environment-dependent files to the ZIP.

**Why:** The archive builder includes live successful SumUp transactions whenever credentials are present. Reading stored settings can also trigger network access or mutate an undecryptable credential. Either makes tests depend on development data instead of fixtures.

**How to apply:** Keep archive tests network-isolated, explicitly disable stored app settings, and remove payment integration credentials from the child test environment before importing archive modules.
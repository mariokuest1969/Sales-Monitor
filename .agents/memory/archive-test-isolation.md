---
name: Archive test isolation
description: Why daily archive tests must not inherit live payment integration credentials.
---

Daily archive regression tests must run without live SumUp credentials, stored app settings, or other integrations that can add environment-dependent files to the ZIP.

**Why:** The archive builder includes live successful SumUp transactions whenever credentials are present. Reading stored settings can also trigger network access or mutate an undecryptable credential. Either makes tests depend on development data instead of fixtures.

**How to apply:** Keep archive tests network-isolated, explicitly disable stored app settings, and remove payment integration credentials from the child test environment before importing archive modules.

The journal cache must also be unique to each test run, never the default cache used by a running server.

**Why:** The background Dropbox poller can replace a fixture while tests read it; copying a fixture to the shared cache also temporarily replaces the live app's source data.

**How to apply:** Allocate a unique temporary directory for all test journal, cache, and guest-log paths and pass those paths to the child process before importing archive modules.
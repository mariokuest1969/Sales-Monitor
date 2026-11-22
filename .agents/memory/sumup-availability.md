---
name: SumUp availability and financial snapshots
description: Why transient database failures must not look like disconnected SumUp, zero turnover, or new reconciliation decisions.
---

Treat configuration, availability, and a successfully fetched empty business day as different states.

**Why:** Missing SumUp payments were reproduced while local invoices still loaded: credential and saved-decision database reads were blocking before provider calls. Reporting that as an absent API key or zero turnover gives the operator a false financial result.

**How to apply:** Bound actual database/network work, not merely the HTTP response. Handle idle database connection errors without crashing the process. Coalesce credential reads and use only a short success cache; expired or unreadable stored credentials must fail rather than switch to a potentially different environment credential. Credential changes must invalidate in-flight cache generations.

During a refresh failure, preserve the complete last successful reconciliation for the same Berlin business day, label it as not current, and disable reconciliation writes and exports. Never discard saved exclusions or recompute automatic matches from an unavailable decision set.

**Why:** Keeping payments alone is insufficient: if the saved decisions temporarily disappear, recalculation can turn an explicit exclusion or invoice group into invented tip amounts.

**How to apply:** Keep read availability separate from retained display data. Do not carry yesterday's successful payments or comparison into today's dashboard. A genuine successful empty result may show zero; an unavailable result must remain unknown.

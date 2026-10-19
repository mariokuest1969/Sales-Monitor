---
name: Historical reconciliation safety
description: Audit meaning of past-day reconciliation and the limits of retained sources.
---

Past-day reconciliation is an inspection of saved decisions, not a rerun of today's automatic matching. Do not present newly generated historical suggestions as earlier decisions.

**Why:** An automatic suggestion is not a retained operator decision. Reconstructing suggestions later could make an old exclusion or unresolved payment appear to have been confirmed.

**How to apply:** Keep historical inspection read-only and separate from the live dashboard. Include saved decisions even when the referenced payment or invoice is missing; missing amounts stay blank, never zero.

Historical invoices use the latest retained archive version, not a guaranteed snapshot of the invoice at the instant an operator chose it. Archived coverage begins only when data was actually captured.

**Why:** The append-only monthly archive preserves observed versions, but cannot reconstruct journal data deleted before capture. Retained decision identifiers alone cannot recover invoice amounts or establish a complete day's revenue.

**How to apply:** State source coverage and version semantics in the view and export. Never substitute the current journal for missing past data. When combining remote archives with pending writes, detect missing expected versions rather than silently serving stale values.

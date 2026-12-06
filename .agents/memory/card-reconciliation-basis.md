---
name: Card reconciliation basis
description: Financial meaning and limits of invoice matching and card tips.
---

For card reconciliation, compare the card payment against the complete payable invoice amount, not the kitchen/drinks taxable revenue total. Unmatched payments must not become tips.

**Why:** The user requested the associated invoice and the difference as Trinkgeld. The separate VAT revenue split deliberately excludes vouchers and tax-free items, so it is not the amount the guest owes.

**How to apply:** Keep payment reconciliation separate from VAT-share reporting. There is no shared invoice identifier in the available SumUp history and journal data: time/amount matching is a suggestion, not proof. Leave competing matches unresolved and allow an explicit manual selection instead of guessing. Treat split payments and negative differences as unresolved/shortfall cases rather than tips.

The POS payment label must not block time-based invoice suggestions: this restaurant's journal marks card-settled invoices as “bar” too.

**Why:** The user requested automatic suggestions based on invoice closing time within a few minutes of the card payment; the live journal's uniformly “bar” labels prevented all such suggestions.

**How to apply:** Use a symmetric five-minute window in Berlin local time, keeping same-day, amount, one-invoice-per-payment and explicit-decision safeguards. Show competing candidates for manual review. Do not convert time suggestions into stored financial decisions.

The user wants multiple complete invoices assignable to one SumUp payment, without a password prompt for these assignments. Protected connection settings still require their password.

**Why:** One payment can settle several invoices; comparing it with only the first invoice incorrectly treats the other invoice amounts as tips. The requested password removal is limited to reconciliation, not credential administration.

**How to apply:** Sum all selected invoice amounts in cents before computing the difference. Preserve existing single-invoice decisions and prevent invoice reuse across payments. If any selected invoice is missing, show an incomplete group rather than computing a partial-group tip. Apply the same grouping to live, historical, and exported reconciliation.

---
name: VAT share basis
description: Business rule for calculating and displaying the 7% and 19% revenue shares
---

The 7% and 19% percentage shares must be calculated only from the combined 7% and 19% gross revenue, so both shares always add up to 100%.

**Why:** Redeemed vouchers are payment instruments and 0% items are outside this tax split. Including either as a deduction or denominator adjustment produces misleading VAT revenue shares.

**How to apply:** Exclude voucher and 0% amounts from taxable totals, per-table totals, and the denominator used for the 7%/19% percentages. They may remain visible as separate positions.
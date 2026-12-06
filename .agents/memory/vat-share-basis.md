---
name: VAT share basis
description: Business rule for calculating and displaying the 7% and 19% revenue shares
---

The 7% and 19% percentage shares must be calculated only from the combined 7% and 19% gross revenue, so both shares always add up to 100%.

**Why:** Redeemed vouchers are payment instruments and 0% items are outside this tax split. Including either as a deduction or denominator adjustment produces misleading VAT revenue shares.

**How to apply:** Exclude voucher and 0% amounts from taxable totals, per-table totals, and the denominator used for the 7%/19% percentages. They may remain visible as separate positions.

For the daily closing CSV, the user confirmed that vouchers must be separate: total revenue is kitchen plus drinks; the additional voucher percentage uses that same basis, without changing the kitchen/drinks 100% split.

**Why:** The user explicitly chose separate vouchers rather than including signed voucher amounts in total revenue.

**How to apply:** Use this basis for both whole-day and time-period percentages, as well as per-invoice percentages in the table-sorted live feed.

The payment-status control total is cash plus card payments plus open invoices plus redeemed vouchers minus sold vouchers.

**Why:** The user requested this control sum and confirmed that positive tax-free amounts in this restaurant are exclusively sold vouchers. Their proceeds are already included in cash/card payments.

**How to apply:** Reverse the signed voucher balance for this total: negative means redeemed (add), positive means sold (subtract). Keep VAT calculations unchanged and never treat missing payment data as zero. The journal's single balance is not a separate breakdown of simultaneous sales and redemptions.
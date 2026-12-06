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

The payment-status control total is cash plus card payments plus open invoices MINUS redeemed vouchers PLUS sold vouchers (article 9002).

**Why:** The user explicitly corrected the direction: “eingelöste gutscheine müssen von der gesamtsumme abgezogen werden und verkaufte, artikel nummer 9002, dazugerechnet werden”. They also confirmed positive tax-free amounts here are exclusively sold vouchers. Do not substitute an accounting-derived opposite convention.

**How to apply:** Show sales and redemptions separately, including when both occur on the same day, as explicitly requested by the user. Add sales and subtract redemptions exactly once; never additionally apply the net voucher balance. Keep VAT calculations unchanged and never treat missing payment data as zero.

Voucher breakdowns must reconcile to the register's signed voucher balance before being presented as reliable.

**Why:** A net balance alone cannot distinguish concurrent sales and redemptions. Incomplete journals or unfamiliar event formats must not silently produce invented amounts.

**How to apply:** Use full-day individual voucher events with cancellation reversals, not the limited live feed. If their net differs from the register's balance, show the breakdown and derived payment total as unavailable.
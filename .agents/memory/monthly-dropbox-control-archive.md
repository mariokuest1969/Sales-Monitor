---
name: Monthly Dropbox control archive
description: User intent and durability constraints for monthly Dropbox CSV audit tables.
---

The user wants relevant business data in Dropbox, separated by month, in Excel-readable CSV files, with only new entries appended for control.

**Why:** This is a historical control archive, not a replaceable view of today's journal. Overwriting prior facts would prevent later checking of corrections.

**How to apply:** Preserve original CSV bytes and append new record versions; distinguish snapshots from booked transactions and explain how to select the latest revision. Queue captured data durably before network writes, acknowledge only verified uploads, use Dropbox revision-checked updates, and never interpret an authentication/read failure as an empty file. Do not run the automatic financial archive against development fixtures.

The archive preserves observed or otherwise retrievable data, not data already deleted before observation. Unconfirmed automatic matching suggestions are not financial facts; archived manual decisions retain their revision and exclusions.

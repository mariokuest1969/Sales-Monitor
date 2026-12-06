---
name: Scrollbar test validity
description: Why mobile layout regression tests must prove their browser reserves scrollbar space.
---

Never assume a headless browser is exercising classic-scrollbar layout just because overlay-scrollbar features are disabled. Assert a positive measured difference between window width and document client width.

**Why:** Playwright's default headless Chromium arguments hide scrollbars independently of overlay feature flags. A test can otherwise pass while exercising the wrong available content width.

**How to apply:** In tests targeting classic scrollbars, remove the hiding argument and verify the reserved gutter before asserting layout. Keep scrollbar-only styling separate from application sizing rules so the test does not repair the regression it should detect.

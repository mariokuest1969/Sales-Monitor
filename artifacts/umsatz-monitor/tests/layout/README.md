# Home layout regression

Run from the workspace root:

```sh
pnpm --filter @workspace/umsatz-monitor exec playwright install chromium
pnpm --filter @workspace/umsatz-monitor test:layout
```

For an existing system Chromium (as in this Replit environment):

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$(command -v chromium)" \
  pnpm --filter @workspace/umsatz-monitor test:layout
```

The test starts its own frontend on port 4179; that port must be free.
No backend or running application workflow is required. Every API read is
answered from synthetic browser fixtures. All other API requests (including
writes) are blocked and fail the test. Service workers and third-party requests
are blocked. No credentials, stored financial decisions, or services are used.
Do not replace interception with real API setup or saved browser sessions.

Each viewport (375, 390, 1440 × 900) uses a real 15px native scrollbar;
the test asserts the reserved gutter rather than assuming launch flags work.
It checks document/body width, large gross/net/VAT totals and text clipping,
then independently wheel-scrolls each populated table. At both ends, footer
labels/amounts must be readable; other tables and the document must not scroll
horizontally. Long synthetic table IDs ensure overflow even at desktop width.
Only the native scrollbar appearance is styled; application sizing and
overflow rules are not patched.

Failure screenshots, traces and the HTML report are written under
`generated-artifacts/layout/` at the workspace root (ignored by Git/deployment).
The fixed browser date keeps the read-only test decision response valid.

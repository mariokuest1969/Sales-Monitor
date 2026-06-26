# roc.Kasse Umsatz Monitor

Live-Dashboard für das Lake House Restaurant, das Umsatz und Steueraufteilung aus der roc.Kasse POS-Datei in Echtzeit anzeigt.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — API-Vertrag (Quelle der Wahrheit)
- `artifacts/api-server/src/lib/journalParser.ts` — Parser für rocJournalTemp.txt
- `artifacts/api-server/src/routes/umsatz.ts` — Umsatz-API-Routen
- `artifacts/umsatz-monitor/src/pages/Home.tsx` — Haupt-Dashboard

## Architecture decisions

_Populate as you build — non-obvious choices a reader couldn't infer from the code (3-5 bullets)._

## Product

Live-Umsatz-Monitor für roc.Kasse POS:
- Gesamtumsatz (Brutto/Netto/MwSt) in Echtzeit
- MwSt-Aufschlüsselung: 19% Getränke / 7% Speisen / Steuerfrei
- Zahlungsstatus: Bar, Offene Rechnungen
- KPIs: Rechnungen, Gäste, Ø Aufenthaltsdauer
- Live Bon-Feed (letzte 12 Positionen)
- Auto-Refresh alle 10 Sekunden

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

- Dateipfad zur roc.Kasse Journal-Datei via `JOURNAL_FILE_PATH` konfigurieren (Standard: `/home/runner/workspace/rocJournalTemp.txt`)
- Steuerfreie Umsätze (`Umsatzfrei`) werden nur angezeigt wenn > 0
- Bon-Feed zeigt max. 12 letzte Positionen (einstellbar in `umsatz.ts` → `parseBonpos(12)`)

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details

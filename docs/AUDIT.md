# FlowPilot — pre-release audit

A full review pass over the initial commit (`599ded8`): every file read, the suite run,
production build exercised, and the app driven end-to-end. Scores are out of 10 and judge
**portfolio readiness** — "does this look like a finished, human-crafted product?" — not just
whether the code compiles.

## Scorecard

| Dimension | Before | After | Why |
| --- | --- | --- | --- |
| Correctness (does it actually run?) | 4 | 9 | 2 of 5 demo workflows crashed on every run; 30/32 tests passed marginally hidden. Now 49/49. |
| Completeness (promised vs shipped) | 5 | 9 | Editor, Docs, Outbox, smoke script, dashboard chart were all linked/referenced but missing. All shipped. |
| UX / visual craft | 5 | 8 | Bare template CSS, no theme, dead-end pages, no loading/empty/error states. Now a small design system. |
| Code hygiene | 5 | 9 | Template package name, 8 unused deps, no lockfile, no CI. Cleaned + CI added. |
| Robustness (edge cases) | 7 | 9 | Solid engine core; fixed cancel race, LIKE wildcard injection, condition output loss. |
| Tests | 5 | 9 | 32 engine-only tests → 49 engine + API + regression tests for every bug fixed here. |
| Docs / first impression (README) | 6 | 9 | README admitted missing features as "limitations". Now a tour, honest limits, and this audit. |
| Deployability | 3 | 8 | Dockerfile couldn't build (missing `public/`, missing lockfile for `npm ci`, seed file needing dev-only `tsx`). Fixed; auto-seed replaces the seed step. (Docker itself wasn't available in the audit sandbox — validated statically + by running the standalone-equivalent `next start` path.) |
| **Overall** | **5.0** | **8.8** | |

Remaining deductions are deliberate scope choices, documented in the README's limitations:
JSON-first editor (no canvas), single-node SQLite, simulated outbox, no multi-user auth.

## Bugs found & fixed

### P0 — breaking

1. **Every `transform` step crashed the run** (`runner.ts` success path).
   JSONata returns **null-prototype objects**; Drizzle's `is()` does
   `Object.getPrototypeOf(v).constructor` → throws on a null prototype.
   Symptoms: run marked `INTERNAL / Run crashed`, W1 + W2 workflows unusable, 2 test failures.
   **Fix:** `toPlainJson()` normaliser in `context.ts`, applied at the expression boundary
   (`expression.ts`), on step outputs/fallbacks and on workflow output mapping (`runner.ts`).
   Undefined stays undefined at the top level so strict-template semantics survive.
   Regression tests added.
2. **Docker build impossible.** `COPY … /app/public` (directory didn't exist) and `npm ci`
   (no `package-lock.json` in the repo). **Fix:** added `public/` (favicon, robots) and committed
   the lockfile. Also removed the copied `seed.ts` — the runner image has no `tsx`, so it could
   never have run; replaced by boot-time auto-seed (`seedIfEmpty`) when `DEMO_MODE=true`.
3. **`npm run smoke` pointed at a missing file.** Implemented `scripts/smoke.ts`
   (11 end-to-end API checks, all passing against the production build).
4. **Four dead links in the UI** — `/docs`, `/outbox`, `/workflows/new`, `/workflows/:id/edit`
   all 404'd. **Fix:** all four pages built (see below).

### P1 — wrong behaviour

5. **Condition `onFalse:"fail"` destroyed the step output** — the generic failure path replaced
   `{result:false}` with `null`/fallback, so the run inspector showed nothing. Now preserves the
   real output.
6. **Cancel race:** a run dequeued by `pump()` but not yet executing (or fully `reused` steps)
   could finish `success` despite a cancel request. Pre-flight cancel check added in `executeRun`.
7. **LIKE wildcard injection** in `GET /runs?q=`: searching `%` matched everything.
   Now escaped with an explicit `ESCAPE '\'` clause. Test added.
8. **W2 lead workflow phoned an external API** (`randomuser.me`), breaking the "runs fully
   offline" promise (and adding up-to-10 s of timeouts when offline). Replaced with a
   deterministic internal `/api/demo/profile` endpoint; the step's `onError:"fallback"` still
   covers real outages.
9. **Turbopack build warning:** `path.resolve(process.cwd(), …)` in `db/index.ts` traced the
   whole project into the standalone output. Rewritten to let libsql resolve relative paths;
   warning gone.
10. **Number inputs in the run form stayed strings** (a no-op ternary), relying on server
    coercion luck; **boolean inputs were a bare unstyled checkbox**. Form now coerces by declared
    type and uses a proper switch.
11. **`timeAgo` lied about the future** (`Math.abs` → "3 min ago" for future timestamps) and
    had no singular handling. Fixed.
12. **Clipboard buttons silently no-opped** where `navigator.clipboard` is unavailable.
    Now honest success/failure feedback via `copyText()`.
13. **Workflow ids** used 8 hex chars of a UUID in the API but `nanoid` everywhere else —
    unified on `nanoid(10)`.

### P2 — hygiene

14. `package.json` was still named `nextjs-postgresql-template`; 8 dependencies were installed
    but never imported (`pg`, `framer-motion`, `cmdk`, `sonner`, `clsx`, `tailwind-merge`,
    `dotenv`, `@types/pg`). Removed, renamed, added `engines`, `description`, MIT `LICENSE`,
    `.nvmrc`, and a GitHub Actions CI workflow (lint → typecheck → test → build).
15. Stats endpoint loaded full run rows (incl. snapshots) just to count them; now selects only
    the needed columns.
16. The seeded history stored raw step *templates* as step input, so seeded runs showed
    `{{ input.… }}` under the UI's "Resolved input" heading. The seed now replays templates
    against the planned outputs and stores resolved, masked input like real runs do
    (skipped steps store `null`, also like real runs).

## What was built (the missing 40%)

- **Workflow editor** (`/workflows/new`, `/workflows/:id/edit`): CodeMirror JSON editing with
  jsonc-parser syntax errors, the live `/api/workflows/validate` round-trip (debounced),
  starter templates, format/copy, step-type catalog sidebar, server-side issue surfacing on
  save, delete with confirm from the list page.
- **`/api/step-types`** endpoint exposing the live registry — powers the editor sidebar and
  generates the Docs catalog, so docs can't drift from code.
- **Outbox page**: paginated simulated-delivery inbox with filter, channel icons, run links.
- **Docs page**: tour, copyable example definition, inputs, live step catalog, template
  semantics, failure-policy table, demo-endpoint and API tables, honest limitations.
- **Dashboard**: the stats API always returned `series` + `attention` + `byStatus` — the UI threw
  them away. Now: stacked runs-per-day chart (recharts was installed but unused), attention list
  with deep links, status totals, 7d/30d range toggle, icon KPI cards with skeletons, and a
  dismissible 3-step onboarding card.
- **Design system**: Tailwind v4 theme tokens, class-based dark mode with a persisted toggle
  and a no-flash inline script, dot-grid backdrop, skeleton/empty states, branded 404/error/
  loading pages, SVG favicon, active-nav states, workflow icons, focus-visible rings,
  reduced-motion respect.
- **Sidebar footer**: the "Reset demo data" action `.env.example` always promised (same
  `DEMO_MODE` gate as the API), plus theme toggle on desktop and mobile.
- **Auto-seed on empty DB** in demo mode (instrumentation), so `docker run` just works.
- **Tests**: +17 (49 total) — API handler suite (health, CRUD, versioning rules, validation,
  run/cancel over HTTP, LIKE escape, stats, outbox, reset gating), null-prototype regression,
  hot-lead offline e2e with outbox assertions, condition-fail output preservation.

## Verification (this audit's own evidence)

```text
npm test            → 49 passed (2 files)
npm run lint        → clean
npm run typecheck   → clean
npm run build       → clean, no warnings; all 12 routes generated
npm run smoke       → 11/11 checks against the production server
routes probed       → /, /workflows, /runs, /outbox, /docs, /workflows/new all 200; bad path → branded 404
fresh-DB boot       → auto-seeds 3 workflows + history (24 in-window runs) with zero manual steps
```

## If this were v2

Drag-and-drop canvas over the same definition format; per-user auth + API keys with secret
storage for HTTP headers; Postgres persistence behind the same schema; workflow
schedules/webhooks; expression sandboxing in a worker thread so the 5 s guard is a hard kill.
None of these are needed for the portfolio story to hold: *a small, honest, fully working
automation engine with a UI that respects the user.*

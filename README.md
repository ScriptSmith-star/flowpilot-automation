# FlowPilot — Workflow Automation

[![CI](https://github.com/ScriptSmith-star/flowpilot-automation/actions/workflows/ci.yml/badge.svg)](https://github.com/ScriptSmith-star/flowpilot-automation/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Node ≥20.9](https://img.shields.io/badge/Node-%E2%89%A520.9-green)

**FlowPilot executes multi-step business workflows in order — with real persistence, retries,
timeouts, error policies, run history, re-run and resume — and it runs end-to-end offline.**
The demo endpoints live inside the app, and the Outbox (email/Slack) is **simulated — no real
messages are sent**.

Three showcase workflows ship seeded: a daily FX report, lead scoring with a condition gate,
and a resilient-API demo that retries a flaky call, degrades gracefully, and can be resumed
from the exact failed step — reusing everything that already succeeded.

![FlowPilot demo tour](docs/demo/flowpilot-demo.gif)

▶️ **Watch the tour:** [docs/demo/flowpilot-demo.mp4](docs/demo/flowpilot-demo.mp4) (~50 s, rendered from
live API output) · 📋 [live-demo script & narration](docs/DEMO.md) · ✅ [rubric coverage](docs/RUBRIC.md)

## Three real projects, one engine

| # | Project | What it proves | Run it |
| --- | --- | --- | --- |
| 1 | **Daily Currency Report** (`wf_currency_report`) | Data pipeline + reporting: fetch FX rates, pick targets, threshold alert, simulated email report | Workflows → sample *USD majors* |
| 2 | **New Lead Processing** (`wf_new_lead`) | Business automation: lead scoring (email domain, budget, company), condition gate, offline enrichment, CRM echo record | Workflows → sample *Hot lead* / *Unqualified lead* |
| 3 | **Resilient API Demo** (`wf_resilient_api`) | Integration reliability: retries with exponential backoff, `continue-on-error`, stop-on-error, resume from failed step | Workflows → scenarios `recovers-after-retries` / `fails-hard` |

Each runs fully offline against the built-in `/api/demo/…` endpoints; every step's input,
output, error and attempts are persisted and inspectable.

## Quick start

```bash
npm install
npm run seed     # idempotent: loads the three demo workflows + 25 historical runs
npm run dev      # http://localhost:3000
```

No seed handy? With `DEMO_MODE=true` (the Docker default) the server seeds itself on first
boot when the database is empty.

| Script | What it does |
| --- | --- |
| `npm run dev` / `npm run build` + `npm start` | Develop / production server |
| `npm test` | Vitest suite (engine + API, 53 tests) |
| `npm run test:coverage` | Same, with v8 coverage for `src/lib` + `src/db` (~82% statements) |
| `pytest` (in `python-service/`) | Python analytics service: processing core + API tests (17) |
| `pytest` (in `signalforge/`) | SignalForge extraction module: unit + crawl-scenario tests (24, offline demo server) |
| `npm run lint` · `npm run typecheck` | ESLint · `tsc --noEmit` |
| `npm run smoke` | End-to-end API check against a running server (`SMOKE_BASE_URL` to override) |
| `npm run seed` · `npm run db:push` | (Re)load demo data · sync SQLite schema via Drizzle |

Environment (all optional, see `.env.example`): `DATABASE_URL`, `DATABASE_AUTH_TOKEN`,
`INTERNAL_BASE_URL`, `DEMO_MODE`, `MAX_CONCURRENT_RUNS` (default 20).

## The 5-minute tour

1. **Currency report** — Workflows → Daily Currency Report → *Use sample: USD majors* → Run. Watch the pipeline finish; open the message in the **Outbox**.
2. **Lead processing** — *Hot lead* → Run (offline enrichment profile + CRM echo record + two simulated messages). Then *Unqualified lead* → the qualification condition skips the rest.
3. **Resilient API** — run `recovers-after-retries` (the unstable call retries and succeeds on attempt 3/4), `continue-on-error` (partial), and `fails-hard` (failed at the critical call).
4. **Inspect** — click any step to see resolved input, output, error and attempt logs; the Activity tab merges every step log chronologically.
5. **Resume** — open the failed run → *Resume from failed step* → keep the scenario on `recovers-after-retries` → earlier steps show *Reused* and the run finishes `success`, linked to its parent.
6. **Build your own** — *New workflow* opens the JSON editor with starter templates and live validation (the same validator the API enforces). The in-app **Docs** page walks through the format with a copy-paste example.

## Architecture

```mermaid
flowchart LR
  UI[Next.js pages<br/>SWR polling] -->|JSON| API[/api/[root]/... route handlers/]
  API --> ENG[Engine: startRun · executeRun · resume · cancel]
  ENG --> REG[Step registry]
  ENG --> TPL[Template + JSONata]
  ENG --> SSRF[SSRF-safe fetch]
  ENG --> DB[(SQLite via libsql + Drizzle)]
  PY[Python analytics<br/>FastAPI + CLI, read-only] -.->|mode=ro| DB
  REG --> STEPS[http_request · transform · condition · delay · notify · log]
  BOOT[instrumentation.ts] --> DB
  BOOT --> REC[Startup recovery]
```

### Engine

- `src/lib/engine/runner.ts` executes a run sequentially. Every state change is written to the DB before the next step starts, so the UI (and crash recovery) always see the truth.
- Each step: `when` guard → strict template resolution → schema validation → attempt loop (retry/backoff, per-attempt timeout via `AbortSignal.any`) → persist output or error → flow decision (`condition` → `skip_remaining` / `continue` / `fail`).
- Errors: `stop` (run failed, later steps skipped), `continue` (run partial), `fallback` (fallback output used, run partial).
- Cancel: queued runs are removed from the FIFO queue (or short-circuited pre-flight); running runs are aborted at the next checkpoint and in-flight `fetch`/`delay` calls are interrupted.
- Resume: the first failed StepRun is found; earlier successful outputs are copied into the new run as `reused` StepRuns.
- Concurrency: `MAX_CONCURRENT_RUNS` FIFO queue. Engine singletons live on `globalThis` (survive HMR).
- Startup: `instrumentation.ts` ensures the schema, seeds demo data on an empty demo database, and marks runs left `queued|running` as failed with `SERVER_RESTARTED`.
- Outputs are normalised to plain JSON at the engine boundary — JSONata returns null-prototype objects, which crash Drizzle's entity check; this bit once, now it's regression-tested.

### Adding a step type

1. Create a file (or add to `src/lib/engine/steps/builtin.ts`) that calls `registerStep({ type, label, icon, description, configSchema, execute, decide? })`.
2. Import it from `src/lib/engine/steps/index.ts`.
3. The validator, runner, editor catalog (`GET /api/step-types`) and the in-app Docs pick it up automatically.

### API (all under `/api`)

| Method | Path | Notes |
| --- | --- | --- |
| GET/POST | `/workflows` | list / create (`{name, description, icon, definition}`) |
| GET/PUT/DELETE | `/workflows/:id` | PUT bumps `version` only when the definition changes |
| POST | `/workflows/validate` | `{definition}` → `{valid, issues[]}` |
| POST | `/workflows/:id/run` | `{input}` → `202 {runId}`; invalid input → 422 with `fieldErrors` |
| GET | `/runs?status=&workflowId=&q=&from=&to=&page=&pageSize=` | paginated list |
| GET | `/runs/:id` | run + ordered step runs + outbox items |
| POST | `/runs/:id/rerun` | `{input?, useLatest?}` |
| POST | `/runs/:id/resume` | `{input?}` — only for failed/partial runs |
| POST | `/runs/:id/cancel` | queued or running runs |
| GET | `/outbox?page=` | simulated messages |
| GET | `/stats?range=7d\|30d` | KPIs, per-day series, attention list |
| GET | `/step-types` | live step registry (editor + docs) |
| POST | `/admin/reset-demo` | only when `DEMO_MODE=true` |
| GET/POST | `/demo/ok`, `/demo/flaky?key&failTimes`, `/demo/always-fail`, `/demo/echo`, `/demo/slow?ms`, `/demo/rates?base`, `/demo/profile?seed` | built-in offline endpoints |

Errors are always `{ "error": { "code", "message", "details?" } }`.

Quick curl check:

```bash
curl -s localhost:3000/api/demo/ok
curl -s -X POST localhost:3000/api/workflows/wf_resilient_api/run -H 'content-type: application/json' -d '{"input":{"scenario":"fails-hard"}}'
curl -s localhost:3000/api/runs?status=failed
```

## Python analytics service

[`python-service/`](python-service/README.md) is a dependency-light **Python 3.11 + FastAPI**
companion that does the data-processing side of the project — over the *same* SQLite database,
opened read-only (`mode=ro`, so it can never mutate app data):

- `GET /stats?days=7` — run-history KPIs: totals, success rate, per-workflow breakdown, p95 duration, top step failures
- `POST /analyze/runs` — summarise run rows supplied in the request
- `POST /data/clean` — trim / lowercase emails / coerce numeric strings / drop invalid emails / dedupe by key, with counts
- `POST /fx/convert` — currency conversion over a per-USD rate table
- CLI: `flowpilot-analytics report --db data/flowpilot.db` (Markdown or JSON)

```bash
cd python-service && python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
FLOWPILOT_DB=../data/flowpilot.db uvicorn flowpilot_analytics.app:app --port 8000
pytest   # 17 tests
```

All errors use the same `{error: {code, message}}` envelope as the main API (including
`503 DATABASE_UNAVAILABLE` when the DB file is missing).

## SignalForge (data extraction module)

[`signalforge/`](signalforge/README.md) is FlowPilot's scraping/extraction module — same
project, separate `pip install -e .`, no Node needed. It crawls public/authorized pages,
extracts structured records (books, JSON-LD products, tables, RSS, articles), dedupes them
(canonical URL + content hash in SQLite), and emits a data-quality report (field
completeness, errors by code). Fetching is defensive by design: timeouts with bounded
retries, `robots.txt` respect, private-host blocking, and per-page error isolation so one
bad page never kills a crawl.

```bash
cd signalforge && python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
signalforge demo     # six offline scenarios against a localhost demo server + quality report
pytest               # 24 tests (unit + scenarios, no external network)
```

The demo/test data is local and authorized only — see [`signalforge/README.md`](signalforge/README.md)
for the `scrape`/`report` CLI (CSS selectors, `--allow-private-hosts` for local targets).

## Project documents

| Document | Contents |
| --- | --- |
| [`docs/RUBRIC.md`](docs/RUBRIC.md) | The 100-point evaluation checklist, mapped item-by-item to evidence in this repo |
| [`docs/PROJECT_PLAN.md`](docs/PROJECT_PLAN.md) | Scope (in/out), phases with acceptance criteria, three-point (PERT) time estimates, risks |
| [`docs/PROPOSAL.md`](docs/PROPOSAL.md) | A bespoke technical proposal: client pains → FlowPilot capabilities → architecture → delivery plan |
| [`docs/DEMO.md`](docs/DEMO.md) | Live-demo script (10 min) + video storyboard & narration |
| [`docs/ERROR_HANDLING.md`](docs/ERROR_HANDLING.md) | Error-code catalog, retry/timeout semantics, recovery paths |
| [`SECURITY.md`](SECURITY.md) | Threat model, SSRF/masking/limits controls, data-handling & confidentiality notes |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Setup, quality gates, PR checklist |
| [`docs/AUDIT.md`](docs/AUDIT.md) | The pre-release audit (bugs found, fixes, before/after scores) |

## Project layout

```text
src/app/            pages: dashboard, workflows (+new/[id]/edit), runs (+[id]), outbox, docs
src/components/     Sidebar (nav/theme/reset), WorkflowEditor (CodeMirror), RunsChart, shared UI kit
src/lib/engine/     runner, registry, templates, expressions, SSRF fetch, retry, resume-plan
src/lib/api/        the single API router behind src/app/api/[root]/…
src/lib/validation/ definition schema + semantic checks (references, URLs, duplicates…)
src/lib/seed/       the three reference workflows + deterministic demo history
src/lib/demo/       offline demo endpoints (also used by the test-suite mock)
src/db/             Drizzle schema, zero-config bootstrap, seed entrypoint
python-service/     FastAPI analytics + CLI over the same DB (read-only) · 17 pytest tests
signalforge/        scraping/extraction module: resilient crawler, dedupe, quality reports · 24 pytest tests
scripts/smoke.ts    end-to-end API smoke test (npm run smoke)
tests/              engine tests + API-handler tests (53 tests)
docs/               RUBRIC · PROJECT_PLAN · PROPOSAL · DEMO · ERROR_HANDLING · AUDIT
docs/demo/          demo video (MP4 + GIF) and its reproducible renderer (render_video.py)
```

## Deployment

The engine runs **in-process** on the Node server. It needs a **long-running host** (Docker, Railway, Render, Fly.io).
It is **not compatible with serverless platforms** such as Vercel, because queued and running executions live in the server process.

```bash
docker build -t flowpilot .
docker run -p 3000:3000 -v flowpilot-data:/app/data flowpilot
```

…or the whole stack (app + Python analytics sharing one volume) with one command:

```bash
docker compose up --build   # FlowPilot :3000 · analytics :8000/docs
```

The container exposes a healthcheck on `/api/health`, keeps SQLite in the `/app/data` volume, and
auto-seeds demo data on first boot (`DEMO_MODE=true`).

## Known limitations (honest list)

- The editor is JSON-first — precise and validated live, but there is no drag-and-drop canvas.
- The Outbox is simulated by design; no email/Slack transport exists.
- JSONata evaluation has a 5 s guard, but a synchronous runaway expression cannot be forcibly stopped inside the same thread.
- Persistence is single-node SQLite (libsql); the schema is deliberately portable if you ever need to scale out.
- Security note: workflow definitions can contain secrets in HTTP headers. Values are masked in stored step input, but treat the whole deployment as trusted-operator territory — there is no multi-user auth by design.

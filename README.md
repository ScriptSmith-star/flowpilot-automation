# FlowPilot — Workflow Automation

FlowPilot executes multi-step business workflows **in order**, with persistence, retries, timeouts,
error policies, run history, re-run and resume. It runs end-to-end offline: the demo endpoints live inside
the app, and the Outbox (email/Slack) is **simulated — no real messages are sent**.

## Quick start

```bash
npm install
npm run db:push      # creates ./data/flowpilot.db (also created automatically on boot)
npm run seed         # idempotent: resets and loads the three demo workflows + 25 historical runs
npm run dev          # http://localhost:3000
```

Other scripts: `npm test` (vitest), `npm run lint`, `npm run typecheck`, `npm run build`, `npm start`.
`npm run smoke` is planned but not yet implemented (see limitations).

Environment (all optional, see `.env.example`): `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `INTERNAL_BASE_URL`,
`DEMO_MODE`, `MAX_CONCURRENT_RUNS` (default 20).

## Architecture

```mermaid
flowchart LR
  UI[Next.js pages<br/>SWR polling] -->|JSON| API[/api/[root]/... route handlers/]
  API --> ENG[Engine: startRun · executeRun · resume · cancel]
  ENG --> REG[Step registry]
  ENG --> TPL[Template + JSONata]
  ENG --> SSRF[SSRF-safe fetch]
  ENG --> DB[(SQLite via libsql + Drizzle)]
  REG --> STEPS[http_request · transform · condition · delay · notify · log]
  BOOT[instrumentation.ts] --> DB
  BOOT --> REC[Startup recovery]
```

### Engine
- `src/lib/engine/runner.ts` executes a run sequentially. Every state change is written to the DB before the next step starts.
- Each step: `when` guard → strict template resolution → schema validation → attempt loop (retry/backoff, per-attempt timeout via `AbortSignal.any`) → persist output or error → flow decision (`condition` → `skip_remaining` / `continue` / `fail`).
- Errors: `stop` (run failed, later steps skipped), `continue` (run partial), `fallback` (fallback output used, run partial).
- Cancel: queued runs are removed from the FIFO queue; running runs are aborted at the next checkpoint and in-flight `fetch`/`delay` calls are interrupted.
- Resume: the first failed StepRun is found; earlier successful outputs are copied into the new run as `reused` StepRuns.
- Concurrency: `MAX_CONCURRENT_RUNS` FIFO queue. Engine singletons live on `globalThis` (survive HMR).
- Startup: `instrumentation.ts` ensures the schema and marks runs left `queued|running` as failed with `SERVER_RESTARTED`.

### Adding a step type
1. Create a file (or add to `src/lib/engine/steps/builtin.ts`) that calls `registerStep({ type, label, icon, description, configSchema, execute, decide? })`.
2. Import it from `src/lib/engine/steps/index.ts`.
3. The validator, runner and UI pick it up automatically.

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
| GET | `/stats?range=7d` | KPIs, per-day series, attention list |
| POST | `/admin/reset-demo` | only when `DEMO_MODE=true` |
| GET/POST | `/demo/ok`, `/demo/flaky?key&failTimes`, `/demo/always-fail`, `/demo/echo`, `/demo/slow?ms`, `/demo/rates?base` | built-in offline endpoints |

Errors are always `{ "error": { "code", "message", "details?" } }`.

Quick curl check:
```bash
curl -s localhost:3000/api/demo/ok
curl -s -X POST localhost:3000/api/workflows/wf_resilient_api/run -H 'content-type: application/json' -d '{"input":{"scenario":"fails-hard"}}'
curl -s localhost:3000/api/runs?status=failed
```

## Deployment

The engine runs **in-process** on the Node server. It needs a **long-running host** (Docker, Railway, Render, Fly.io).
It is **not compatible with serverless platforms** such as Vercel, because queued and running executions live in the server process.

```bash
docker build -t flowpilot .
docker run -p 3000:3000 -v flowpilot-data:/app/data flowpilot
```
The container exposes a healthcheck on `/api/health` and keeps SQLite in the `/app/data` volume.

## Client demo script (≈5 minutes)
1. **Currency report** — Workflows → Daily Currency Report → *Use sample: USD majors* → Run. Watch the pipeline finish; open the Outbox message.
2. **Lead processing** — New Lead Processing → *Hot lead* → Run (CRM echo record + two simulated messages). Then *Unqualified lead* → the qualification condition skips the rest.
3. **Resilient API** — run `recovers-after-retries` (unstable call retries, then succeeds on attempt 3/4), `continue-on-error` (partial), and `fails-hard` (failed at the critical call).
4. **Inspect** — click any step to see resolved input, output, error and attempt logs.
5. **Resume** — open the failed run → *Resume from failed step* → set `scenario` to `recovers-after-retries` → the earlier steps show *Reused* and the run finishes `success`, linked to the parent.
6. **History** — Runs → filter by status, search by id; the dashboard shows KPIs and attention items.
7. **Your own workflow** — copy the Order Intake example from `/docs` (once the docs page ships) into *New workflow*.

## Known limitations
- The Next.js target is **16.x** (the project template's version), not 14.
- The UI is a focused first version: the workflow JSON/Builder editor, the docs page, the outbox page, the
  `smoke` script and the onboarding checklist are not yet complete.
- The Outbox is simulated by design; no email/Slack transport exists.
- JSONata evaluation has a 5 s guard, but a synchronous runaway expression cannot be forcibly stopped inside the same thread.

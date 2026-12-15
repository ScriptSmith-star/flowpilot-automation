# Contributing to FlowPilot

Thanks for your interest! This repo has two components that are developed side by side:

- **FlowPilot** (TypeScript/Next.js) — the workflow engine and UI, in `src/`
- **FlowPilot Analytics** (Python/FastAPI) — read-only run-history analytics, in `python-service/`

## Prerequisites

- Node.js ≥ 20.9 (`node -v`) — see `.nvmrc`
- Python ≥ 3.11 (only needed for the analytics service and its tests)
- npm (comes with Node)

## Setup

```bash
# Main app
npm ci
npm run seed          # demo data (or just run the app with DEMO_MODE=true)
npm run dev           # http://localhost:3000

# Python service (separate terminal)
cd python-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
FLOWPILOT_DB=../data/flowpilot.db uvicorn flowpilot_analytics.app:app --port 8000
```

Or everything at once with Docker (see `docker-compose.yml`): `docker compose up --build`.

## Quality gates (all must pass)

```bash
npm run lint          # ESLint
npm run typecheck     # tsc --noEmit
npm test              # Vitest engine + API suites
npm run test:coverage # same, with v8 coverage report into coverage/
cd python-service && pytest -q   # Python unit + API tests
npm run build         # production build must succeed with no warnings
```

CI (`.github/workflows/ci.yml`) runs exactly these on every push and PR.
For an end-to-end sanity check against a running server: `npm start` in one terminal,
`npm run smoke` in another.

## Ground rules

- **Tests travel with behaviour.** Fixing or changing behaviour means adding/adjusting a test
  that fails without your change (regression tests are named as such).
- **Docs travel with behaviour.** If you change semantics, update the in-app Docs page
  (`src/app/docs/page.tsx`), the README API table, and `docs/AUDIT.md` history where relevant.
- **No secrets, ever** — not in fixtures, not in seed data, not in screenshots.
- **Keep the error envelope**: API errors are `{error: {code, message, details?}}`;
  engine failures use stable `EngineError` codes (see `docs/ERROR_HANDLING.md`).
- **Security-sensitive changes** (SSRF, masking, validation, limits) need a test and a note in
  `SECURITY.md`'s control table if the model changes.
- Commit style: short imperative subject, body explains *why* (what broke, what changed).

## Adding a step type

1. Add a `registerStep({...})` call in `src/lib/engine/steps/builtin.ts` (or a new file imported from `src/lib/engine/steps/index.ts`).
2. The validator, runner, editor catalog (`GET /api/step-types`) and Docs page pick it up automatically.
3. Add an engine test exercising it (success + failure path).

## Reporting bugs

Use the bug report template. Include: what you ran (workflow id or definition), what you
expected, what happened, and the relevant run id/step error code — those make reports
actionable in minutes.

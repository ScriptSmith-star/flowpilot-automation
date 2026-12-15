# FlowPilot Analytics (Python service)

A small, dependency-light **Python + FastAPI** companion to the main FlowPilot
(TypeScript/Next.js) app. It does the data-processing side of the project:

- **Run-history analytics** — reads FlowPilot's own SQLite database *read-only*
  and reports totals, success rates, per-workflow breakdowns, p95 durations and
  the most frequent step failures.
- **Record cleaning** — trim / lowercase emails / coerce numeric strings /
  drop invalid emails / dedupe by key, with counts for every decision.
- **FX conversion** — convert amounts over a per-USD rate table (the same shape
  the demo rates endpoint returns).

The processing core (`flowpilot_analytics/processing.py`) is framework-free and
unit-tested; FastAPI is a thin shell over it, and errors use the same
`{"error": {"code", "message"}}` envelope as the main API.

## Run it

```bash
cd python-service
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt          # or: pip install .
uvicorn flowpilot_analytics.app:app --port 8000
```

Then point it at the main app's database (defaults to `./data/flowpilot.db`):

```bash
FLOWPILOT_DB=../data/flowpilot.db uvicorn flowpilot_analytics.app:app --port 8000
curl localhost:8000/health
curl "localhost:8000/stats?days=7"
curl -X POST localhost:8000/data/clean -H 'content-type: application/json' \
  -d '{"dedupe_key":"email","records":[{"email":" A@B.CO ","budget":"42"},{"email":"bad"}]}'
curl -X POST localhost:8000/fx/convert -H 'content-type: application/json' \
  -d '{"amount":250,"from":"USD","to":"EUR","rates":{"USD":1,"EUR":0.92}}'
```

## CLI (no server needed)

```bash
pip install .                       # provides the `flowpilot-analytics` command
flowpilot-analytics report --db ../data/flowpilot.db            # Markdown report
flowpilot-analytics report --db ../data/flowpilot.db --format json --out report.json
```

## Tests

```bash
pip install -r requirements-dev.txt
pytest                              # 17 tests: processing core + API via TestClient
```

## Layout

```text
flowpilot_analytics/
  processing.py   pure logic: cleaning, FX conversion, run summarisation, failure breakdown
  db.py           read-only SQLite access (mode=ro, never writes to the app DB)
  cli.py          `flowpilot-analytics report` command
  app.py          FastAPI shell; identical error envelope to the main API
tests/            pytest suite (unit + API integration over a throwaway SQLite DB)
```

How it integrates with the main app: **shared, read-only database**.
Start FlowPilot once (it creates `data/flowpilot.db`), run some workflows,
then this service (or the CLI) analyses that real history — no copying, no
ETL job, and `mode=ro` guarantees it can never mutate app data. The stateless
endpoints (`/data/clean`, `/fx/convert`, `/analyze/runs`) are also directly
callable from your own scripts. (Deliberately not wired as an `http_request`
target: FlowPilot's SSRF guard blocks private-network destinations, and we
didn't weaken it for convenience.)

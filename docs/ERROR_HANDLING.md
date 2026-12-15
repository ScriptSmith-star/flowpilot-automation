# Error handling — how failures surface, retry, and recover

FlowPilot's rule: **failures are data**. Every failure lands in the database with a stable
machine-readable code, is visible in the UI run inspector, and follows one documented path
through retry → error policy → run status. Nothing fails silently.

## The three layers

1. **API layer** — every HTTP error uses one envelope:
   `{ "error": { "code", "message", "details?" } }` with a matching status
   (404 `NOT_FOUND`, 409 `CONFLICT`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION` /
   `INPUT_INVALID` with per-field `details.fieldErrors`, 500 `INTERNAL`).
   The Python service uses the identical envelope (incl. 503 `DATABASE_UNAVAILABLE`).
2. **Engine layer** — steps throw `EngineError` with a stable `code` and a `retryable` flag.
   `toStepError()` normalises anything unexpected to `INTERNAL` *with a stack snippet for the
   inspector*, and an unexpected crash closes the run as `failed (INTERNAL)` instead of
   leaving a phantom `running` row (see `failRunUnexpectedly`).
3. **Run layer** — after a step fails, its `onError` policy decides the run's fate:

| onError | Step row | Flow | Run status |
| --- | --- | --- | --- |
| `stop` (default) | failed | remaining steps skipped | `failed` |
| `continue` | failed | next step runs | `partial` |
| `fallback` | failed, output = `fallbackOutput` | next step runs | `partial` |

Condition steps add flow control after success: `onFalse: skip_remaining | continue | fail`
(`CONDITION_FALSE`, output preserved for inspection). `when` guards skip a step without
executing it (`skipReason: "when condition was false"`).

## Error code catalog (engine)

| Code | Meaning | Retryable |
| --- | --- | --- |
| `HTTP_<status>` | non-2xx response (body snippet in message) | yes |
| `NETWORK_ERROR` / `DNS_ERROR` | connection/DNS failure | yes |
| `TIMEOUT` | per-attempt `timeoutMs` exceeded | yes |
| `EXPRESSION_TIMEOUT` / `EXPRESSION_SYNTAX` / `EXPRESSION_TOO_LONG` | JSONata problems | no |
| `UNKNOWN_REFERENCE` | strict template referenced an undefined value | no |
| `TEMPLATE_SYNTAX` | unclosed `{{` | no |
| `CONFIG_INVALID` / `UNKNOWN_STEP_TYPE` | step config failed its zod schema / unknown type | no |
| `INVALID_JSON` | response claimed JSON but wasn't | via parse mode: step fails |
| `SSRF_BLOCKED` / `INVALID_URL` | target rejected by the SSRF guard | no |
| `RESPONSE_TOO_LARGE` / `OUTPUT_TOO_LARGE` / `TOO_MANY_REDIRECTS` | size/redirect caps | no |
| `CONDITION_FALSE` | condition step with `onFalse: fail` evaluated false | n/a (flow decision) |
| `CANCELLED` | run cancelled by user (step becomes `skipped`, run `cancelled`) | no |
| `SERVER_RESTARTED` | startup recovery closed a run orphaned by a previous process | n/a |
| `INTERNAL` | unexpected crash (stack captured, run closed cleanly) | yes (bounded by policy) |

## Retries & timeouts

- `retry: {maxAttempts (1–5), backoffMs (0–30s), backoff: fixed|exponential}` — exponential is
  capped at 30 s. Each attempt is logged (`Attempt N failed: …`, `Retrying in … ms`) and the UI
  shows a live countdown via `nextRetryAt`.
- Per-attempt `timeoutMs` (default 15 s) uses `AbortSignal.any([runSignal, timeoutSignal])`;
  cancelling the run interrupts in-flight `fetch` and `delay` immediately.

## Recovery paths for the operator

| Situation | Action in UI |
| --- | --- |
| Run `failed` | **Resume from failed step** — earlier outputs reused, rest re-executes; input editable inline |
| Run `partial` | Same resume; or accept and move on (history kept) |
| Wrong input | **Edit input & re-run** (fresh run linked via `rerunOfRunId`) |
| Run stuck `queued/running` after a restart | Startup recovery marks it `failed (SERVER_RESTARTED)` — then resume it |
| Workflow broken after edit | Runs keep their original snapshot, so old runs still inspect/rerun faithfully |
| Everything is messy | Sidebar → *Reset demo data* (demo mode only) restores the three reference workflows + history |

## Where this is tested

- Retry/non-retryable/abort: `tests/engine.test.ts` (retry block)
- Timeout → `TIMEOUT`, condition-fail output: engine failure-modes block
- SSRF blocklist incl. redirects-pinning helpers: ssrf block
- API envelope, 422 field errors, reset gating, cancel-over-HTTP: `tests/api.test.ts`
- Python envelope + 503-without-database: `python-service/tests/test_api.py`

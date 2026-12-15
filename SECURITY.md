# Security policy

> خلاصه: FlowPilot به‌صورت پیش‌فرض روی یک ماشین/شبکه‌ی مورد اعتماد اجرا می‌شود؛ خروجی‌ها و
> پیام‌ها محلی و شبیه‌سازی‌شده‌اند، سکرت‌ها در لاگ‌ها ماسک می‌شوند و لایه‌ی HTTP در برابر
> SSRF سخت‌گیرانه است. جزئیات در ادامه.

## Reporting a vulnerability

Please report suspected vulnerabilities privately via
[GitHub Security Advisories](https://github.com/ScriptSmith-star/flowpilot-automation/security/advisories/new)
instead of opening a public issue. Expect an acknowledgement within a few days.
Do not include real secrets or third-party data in reports.

## Security model (what is protected, and how)

FlowPilot is a **single-operator, self-hosted** automation tool: there is no multi-user
authentication by design. The deployment is assumed to sit on a trusted network behind
your own access control (VPN, reverse-proxy auth, private subnet). Within that model,
the code enforces the following:

| Threat | Control | Where |
| --- | --- | --- |
| SSRF to cloud metadata / LAN / loopback | Every outbound HTTP target is resolved and rejected if *any* address is private, loopback, link-local, CGNAT, multicast or reserved; redirects are re-validated per hop; the connection is pinned to the validated IP (DNS-rebinding-safe) | `src/lib/engine/ssrf.ts` |
| SSRF via `internal:` URLs | Only `internal:/api/demo/…` is allowed; everything else is rejected at validation *and* run time | `ssrf.ts`, `src/lib/validation` |
| Runaway resource use | Body ≤ 1 MB, response ≤ 1 MB, step output ≤ 1 MB, definition ≤ 200 KB, ≤ 30 steps, per-attempt timeouts, expression length/timeout guards | `router.ts`, `runner.ts`, `expression.ts`, `validation` |
| Secret leakage in stored/displayed data | `Authorization`, `cookie`, `x-api-key`, `*token*`, `*secret*` values are masked before persistence; URL query secrets are masked in logs | `src/lib/engine/context.ts`, `steps/builtin.ts` |
| Invalid/malicious definitions | Full semantic validation: schema, step types, duplicate ids, expression reference checks (unknown/forward step refs), URL checks, fallback requirements | `src/lib/validation/index.ts` |
| Injection via search | `GET /runs?q=` escapes LIKE wildcards with an explicit `ESCAPE` clause | `src/lib/api/router.ts` |
| Browser hardening | `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS on every response | `next.config.ts` |
| Demo reset abuse | `POST /api/admin/reset-demo` (destructive) only works when `DEMO_MODE=true` | `router.ts` |
| Analytics service reading app data | Opens the SQLite DB with `mode=ro`; it physically cannot write to it | `python-service/flowpilot_analytics/db.py` |

## Confidentiality & data handling

- **Local by default.** Data lives in a local SQLite file (`data/flowpilot.db`) or your
  Turso/libsql instance. Nothing is phoned home; there is no telemetry.
- **Outbox is simulated.** `notify` steps never send real email/Slack — messages exist only
  as rows in your own database (see `/outbox`).
- **Offline demos.** The three showcase workflows only call endpoints inside the app
  (`internal:/api/demo/…`), so a demo run exposes no data to third parties.
- **Workflow definitions may contain secrets** (e.g. HTTP headers). They are stored in the
  workflow definition and masked in *step input/output views*, but anyone with operator
  access to the deployment can read definitions. Treat the host accordingly: disk/volume
  encryption, restricted access, and prefer short-lived tokens in headers.
- **Logs** (step logs, activity tab) can contain whatever your workflows log — by design,
  for operability. Avoid logging secrets in `log` steps.

## Known limitations (accepted, documented)

- No built-in authentication/authorization (single-operator model — put it behind your VPN/proxy).
- Expression evaluation has a 5 s guard, but a purely synchronous runaway JSONata expression
  cannot be pre-empted in the same thread.
- Rate limiting is the concurrency cap (`MAX_CONCURRENT_RUNS`), not a per-client limiter.
- TLS termination is the platform's job (the app speaks plain HTTP behind your proxy).

## Quality gates

Every push runs lint, typecheck, the Vitest suite with coverage (report archived as a CI
artifact), the Python pytest suite, and a production build — see `.github/workflows/ci.yml`.
Security-sensitive behaviour (SSRF, masking, LIKE escaping, reset gating, headers) is covered
by tests, not just code review.

import type { Metadata } from "next";
import Link from "next/link";
import { CopyBlock } from "@/components/CopyBlock";
import { Card } from "@/components/shared";
import "@/lib/engine/steps";
import { listStepTypes } from "@/lib/engine/registry";

export const metadata: Metadata = { title: "Docs — writing workflows" };

const EXAMPLE = `{
  "inputs": [
    { "name": "email", "label": "Work email", "type": "email", "required": true },
    { "name": "budget", "label": "Budget (USD)", "type": "number", "required": false, "default": 0 }
  ],
  "steps": [
    {
      "id": "scoreLead",
      "name": "Score lead",
      "type": "transform",
      "config": {
        "expression": "{ 'score': input.budget >= 10000 ? 80 : input.budget >= 1000 ? 40 : 5 }"
      }
    },
    {
      "id": "isHot",
      "name": "Qualified? (score ≥ 40)",
      "type": "condition",
      "config": { "expression": "steps.scoreLead.output.score >= 40", "onFalse": "skip_remaining" }
    },
    {
      "id": "notifySales",
      "name": "Notify sales",
      "type": "notify",
      "config": {
        "channel": "email",
        "to": "sales@acme.example",
        "subject": "Hot lead: {{ input.email }}",
        "body": "Score {{ steps.scoreLead.output.score }} — budget {{ input.budget }}"
      }
    }
  ],
  "output": {
    "score": "{{ steps.scoreLead.output.score }}",
    "notified": "{{ steps.notifySales.status = 'success' }}"
  }
}`;

const SECTIONS = [
  { id: "tour", label: "2-minute tour" },
  { id: "anatomy", label: "Anatomy of a definition" },
  { id: "inputs", label: "Inputs" },
  { id: "steps", label: "Step types" },
  { id: "templates", label: "Templates & expressions" },
  { id: "failure", label: "Retries, timeouts & error policies" },
  { id: "demo-api", label: "Built-in demo endpoints" },
  { id: "http-api", label: "HTTP API" },
  { id: "limits", label: "Honest limitations" },
];

function H2({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="scroll-mt-8 text-xl font-semibold tracking-tight">
      {children}
    </h2>
  );
}

export default function DocsPage() {
  const stepTypes = listStepTypes();
  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Writing workflows</h1>
        <p className="mt-1 text-sm leading-relaxed text-[#6B7189] dark:text-[#8A90AB]">
          A workflow is a JSON definition: typed inputs, an ordered list of steps, and an output mapping.
          FlowPilot executes the steps in order, persisting every state change, honouring retries, timeouts
          and error policies along the way. Everything on this page is enforced by the live validator in the{" "}
          <Link href="/workflows/new" className="text-[#6366F1] hover:underline">JSON editor</Link>.
        </p>
        <nav className="mt-4 flex flex-wrap gap-1.5" aria-label="On this page">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              className="rounded-full border border-[#E7E9F2] bg-white px-3 py-1 text-xs transition hover:border-[#6366F1] hover:text-[#6366F1] dark:border-[#23283F] dark:bg-[#12152A]"
            >
              {s.label}
            </a>
          ))}
        </nav>
      </div>

      <section className="space-y-3">
        <H2 id="tour">2-minute tour</H2>
        <ol className="list-inside list-decimal space-y-1.5 text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          <li>
            <Link href="/workflows?run=wf_resilient_api" className="font-medium text-[#6366F1] hover:underline">Resilient API Demo</Link>{" "}
            → sample “recovers-after-retries” → Run. The unstable call fails twice, backs off, and succeeds on attempt 3 of 4.
          </li>
          <li>Run it again with “fails-hard”, then open the failed run and choose <em>Resume from failed step</em> with scenario “recovers-after-retries” — earlier steps show as <em>Reused</em>.</li>
          <li>
            <Link href="/workflows?run=wf_new_lead" className="font-medium text-[#6366F1] hover:underline">New Lead Processing</Link>{" "}
            with “Unqualified lead” — the qualification condition skips the rest of the pipeline.
          </li>
          <li>Open the <Link href="/outbox" className="font-medium text-[#6366F1] hover:underline">Outbox</Link> to see the simulated messages (nothing is really sent).</li>
        </ol>
      </section>

      <section className="space-y-3">
        <H2 id="anatomy">Anatomy of a definition</H2>
        <p className="text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          Copy this into <Link href="/workflows/new" className="text-[#6366F1] hover:underline">New workflow</Link>, press save, then run it
          with a budget above and below 10000 to feel the condition gate.
        </p>
        <CopyBlock code={EXAMPLE} title="workflow definition (JSON)" />
      </section>

      <section className="space-y-3">
        <H2 id="inputs">Inputs</H2>
        <p className="text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          Each input becomes a field in the generated run form. Values are type-coerced and validated server-side;
          invalid submissions get per-field errors (422). Types:{" "}
          <code className="font-mono text-xs">string</code>, <code className="font-mono text-xs">number</code>,{" "}
          <code className="font-mono text-xs">boolean</code>, <code className="font-mono text-xs">select</code> (needs{" "}
          <code className="font-mono text-xs">options</code>), <code className="font-mono text-xs">email</code>,{" "}
          <code className="font-mono text-xs">url</code>. Optional inputs may carry a{" "}
          <code className="font-mono text-xs">default</code>; optional <em>samples</em> appear as one-click presets in the run form.
        </p>
      </section>

      <section className="space-y-3">
        <H2 id="steps">Step types</H2>
        <p className="text-sm text-[#4B5068] dark:text-[#B9BFD8]">
          This catalog is generated from the live step registry — adding a step type is one <code className="font-mono text-xs">registerStep(...)</code> call.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {stepTypes.map((s) => (
            <Card key={s.type} className="card-lift">
              <p className="font-mono text-sm font-semibold text-[#6366F1]">{s.type}</p>
              <p className="mt-0.5 text-sm font-medium">{s.label}</p>
              <p className="mt-1 text-sm leading-relaxed text-[#6B7189] dark:text-[#8A90AB]">{s.description}</p>
            </Card>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <H2 id="templates">Templates &amp; expressions</H2>
        <div className="space-y-2 text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          <p>
            Strings inside step <code className="font-mono text-xs">config</code> may contain{" "}
            <code className="font-mono text-xs">{"{{ jsonata-expression }}"}</code>. A string that is exactly one template keeps its
            native type (number, boolean, object…); mixed text interpolates to a string. Inside expressions,{" "}
            <code className="font-mono text-xs">$input</code>, <code className="font-mono text-xs">$steps</code> and{" "}
            <code className="font-mono text-xs">$run</code> are bound (also reachable as <code className="font-mono text-xs">input.…</code> /{" "}
            <code className="font-mono text-xs">steps.&lt;id&gt;.output</code>).
          </p>
          <p>
            The validator statically checks every template: unknown inputs, unknown steps and <em>forward</em> references
            (referencing a step that runs later) are rejected at save time. At run time, step configs resolve{" "}
            <strong>strictly</strong> — an undefined reference fails the step with <code className="font-mono text-xs">UNKNOWN_REFERENCE</code> rather
            than silently sending an empty string. The workflow <code className="font-mono text-xs">output</code> mapping resolves{" "}
            <strong>leniently</strong> (undefined → <code className="font-mono text-xs">null</code>), so a skipped branch still produces a complete output shape.
          </p>
          <p>
            A step may also carry a <code className="font-mono text-xs">when</code> guard (a bare expression, no braces): when it is false the
            step is skipped without executing. HTTP steps are SSRF-hardened: private/loopback/link-local addresses are
            blocked, redirects are re-validated hop by hop, connections are pinned to the validated IP, and responses
            are capped at 1 MB. <code className="font-mono text-xs">internal:/api/demo/…</code> URLs are the one deliberate exception — they reach the
            built-in demo endpoints on this server.
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <H2 id="failure">Retries, timeouts &amp; error policies</H2>
        <div className="space-y-2 text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          <p>
            <code className="font-mono text-xs">retry: {"{ maxAttempts, backoffMs, backoff }"}</code> re-runs a failing step with fixed or
            exponential backoff (capped at 30 s). Non-2xx HTTP responses, network errors and timeouts are retryable;
            configuration and template errors are not. Each attempt gets <code className="font-mono text-xs">timeoutMs</code> (default 15 s) and
            can be interrupted by cancelling the run.
          </p>
        </div>
        <div className="overflow-hidden rounded-xl border border-[#E7E9F2] dark:border-[#23283F]">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F6F7FB] text-xs uppercase tracking-wide text-[#6B7189] dark:bg-[#171B31] dark:text-[#8A90AB]">
              <tr>
                <th className="px-4 py-2.5">onError</th>
                <th className="px-4 py-2.5">Step becomes</th>
                <th className="px-4 py-2.5">Run continues?</th>
                <th className="px-4 py-2.5">Final run status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E7E9F2] dark:divide-[#23283F]">
              <tr><td className="px-4 py-2.5 font-mono text-xs">stop (default)</td><td className="px-4 py-2.5">failed</td><td className="px-4 py-2.5">no — rest skipped</td><td className="px-4 py-2.5">failed</td></tr>
              <tr><td className="px-4 py-2.5 font-mono text-xs">continue</td><td className="px-4 py-2.5">failed</td><td className="px-4 py-2.5">yes</td><td className="px-4 py-2.5">partial</td></tr>
              <tr><td className="px-4 py-2.5 font-mono text-xs">fallback</td><td className="px-4 py-2.5">failed (output = fallbackOutput)</td><td className="px-4 py-2.5">yes</td><td className="px-4 py-2.5">partial</td></tr>
            </tbody>
          </table>
        </div>
        <p className="text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          Failed and partial runs can be <strong>resumed</strong>: steps before the first failure keep their outputs (marked{" "}
          <em>Reused</em>) and execution continues from the failed step — optionally with edited input.
        </p>
      </section>

      <section className="space-y-3">
        <H2 id="demo-api">Built-in demo endpoints</H2>
        <p className="text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          These live inside the app so the demos work offline. Reference them from workflows as{" "}
          <code className="font-mono text-xs">internal:/api/demo/…</code>:
        </p>
        <div className="overflow-x-auto rounded-xl border border-[#E7E9F2] dark:border-[#23283F]">
          <table className="w-full min-w-[520px] text-left text-sm">
            <thead className="bg-[#F6F7FB] text-xs uppercase tracking-wide text-[#6B7189] dark:bg-[#171B31] dark:text-[#8A90AB]">
              <tr><th className="px-4 py-2.5">Endpoint</th><th className="px-4 py-2.5">Behaviour</th></tr>
            </thead>
            <tbody className="divide-y divide-[#E7E9F2] font-mono text-xs dark:divide-[#23283F]">
              <tr><td className="px-4 py-2.5">GET /api/demo/ok</td><td className="px-4 py-2.5 font-sans text-sm">Always 200.</td></tr>
              <tr><td className="px-4 py-2.5">GET /api/demo/flaky?key=&amp;failTimes=</td><td className="px-4 py-2.5 font-sans text-sm">503 for the first <em>failTimes</em> calls per key, then 200.</td></tr>
              <tr><td className="px-4 py-2.5">GET /api/demo/always-fail</td><td className="px-4 py-2.5 font-sans text-sm">Always 500.</td></tr>
              <tr><td className="px-4 py-2.5">POST /api/demo/echo</td><td className="px-4 py-2.5 font-sans text-sm">Echoes the JSON body with a generated id.</td></tr>
              <tr><td className="px-4 py-2.5">GET /api/demo/slow?ms=</td><td className="px-4 py-2.5 font-sans text-sm">Waits up to 10 s, then 200.</td></tr>
              <tr><td className="px-4 py-2.5">GET /api/demo/rates?base=USD</td><td className="px-4 py-2.5 font-sans text-sm">Deterministic offline FX table shaped like a rates API.</td></tr>
              <tr><td className="px-4 py-2.5">GET /api/demo/profile?seed=</td><td className="px-4 py-2.5 font-sans text-sm">Deterministic stand-in enrichment profile.</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <H2 id="http-api">HTTP API</H2>
        <p className="text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          All endpoints return <code className="font-mono text-xs">{"{ error: { code, message, details? } }"}</code> on failure.
          Try them with curl — the README has a copy-paste quick check.
        </p>
        <div className="overflow-x-auto rounded-xl border border-[#E7E9F2] dark:border-[#23283F]">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="bg-[#F6F7FB] text-xs uppercase tracking-wide text-[#6B7189] dark:bg-[#171B31] dark:text-[#8A90AB]">
              <tr><th className="px-4 py-2.5">Method &amp; path</th><th className="px-4 py-2.5">Notes</th></tr>
            </thead>
            <tbody className="divide-y divide-[#E7E9F2] dark:divide-[#23283F]">
              {[
                ["GET /api/workflows", "List workflows (with last run)."],
                ["POST /api/workflows", "Create from {name, description, icon, definition}."],
                ["GET · PUT · DELETE /api/workflows/:id", "Fetch, update (version bumps only when the definition changes), delete."],
                ["POST /api/workflows/validate", "{definition} → {valid, issues[]} — the editor's live validator."],
                ["POST /api/workflows/:id/run", "{input} → 202 {runId}; invalid input → 422 with fieldErrors."],
                ["GET /api/runs?status=&workflowId=&q=&from=&to=&page=&pageSize=", "Paginated run history."],
                ["GET /api/runs/:id", "Run + ordered step runs + outbox items."],
                ["POST /api/runs/:id/rerun", "{input?, useLatest?} — new run of the same or edited input."],
                ["POST /api/runs/:id/resume", "{input?} — failed/partial runs only; reuses earlier outputs."],
                ["POST /api/runs/:id/cancel", "Queued runs cancel instantly; running runs stop at the next checkpoint."],
                ["GET /api/outbox?page=", "Simulated messages."],
                ["GET /api/stats?range=7d|30d", "KPIs, per-day series, attention list."],
                ["GET /api/step-types", "The live step registry (powers the editor & this page)."],
                ["POST /api/admin/reset-demo", "Only when DEMO_MODE=true."],
              ].map(([path, note]) => (
                <tr key={path}>
                  <td className="px-4 py-2.5 font-mono text-xs">{path}</td>
                  <td className="px-4 py-2.5">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3 pb-4">
        <H2 id="limits">Honest limitations</H2>
        <ul className="list-inside list-disc space-y-1.5 text-sm leading-relaxed text-[#4B5068] dark:text-[#B9BFD8]">
          <li>The editor is JSON-first: powerful and precise, but there is no drag-and-drop canvas.</li>
          <li>The engine runs in-process on a long-running Node host (Docker, a VPS, Fly.io…). It is deliberately <em>not</em> serverless-shaped: queued executions live in the server process.</li>
          <li>Outbox delivery is simulated by design — no SMTP/Slack transport exists.</li>
          <li>Expressions have a 5 s guard, but a purely synchronous runaway expression cannot be pre-empted inside the same thread.</li>
          <li>Single-node SQLite: horizontal scaling would mean swapping the persistence layer (the schema is nine tables’ worth of boring, portable types).</li>
        </ul>
        <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">
          Back to <Link href="/" className="text-[#6366F1] hover:underline">Dashboard</Link> ·{" "}
          <Link href="/workflows" className="text-[#6366F1] hover:underline">Workflows</Link>
        </p>
      </section>
    </div>
  );
}

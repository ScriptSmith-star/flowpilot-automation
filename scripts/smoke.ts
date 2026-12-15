// Smoke test: exercises the HTTP API end-to-end against a running server.
// Usage: npm run build && npm start   (in one terminal)
//        npm run smoke                (in another)
// Override the target with SMOKE_BASE_URL (default http://127.0.0.1:3000).

const BASE = (process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

const post = (path: string, body: unknown) =>
  api(path, { method: "POST", body: JSON.stringify(body) });

type RunDetail = {
  id: string;
  status: string;
  output: Record<string, unknown> | null;
  steps: { stepId: string; status: string; attempt: number }[];
};

async function waitRun(runId: string, timeoutMs = 30_000): Promise<RunDetail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await api<RunDetail>(`/api/runs/${runId}`);
    if (body.status && !["queued", "running"].includes(body.status)) return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not finish within ${timeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function main() {
  console.log(`FlowPilot smoke test against ${BASE}\n`);

  const health = await api<{ ok: boolean }>("/api/health").catch(() => null);
  check("GET /api/health", health?.body?.ok === true);
  if (!health?.body?.ok) throw new Error("server unreachable — is `npm start` running?");

  const workflows = await api<{ items: { id: string }[] }>("/api/workflows");
  const ids = new Set(workflows.body.items.map((w) => w.id));
  check(
    "demo workflows present",
    ["wf_currency_report", "wf_new_lead", "wf_resilient_api"].every((id) => ids.has(id)),
    `${workflows.body.items.length} workflow(s)`,
  );
  if (!ids.has("wf_resilient_api")) throw new Error("demo data missing — run `npm run seed` or enable DEMO_MODE=true");

  const stepTypes = await api<{ items: { type: string }[] }>("/api/step-types");
  check("GET /api/step-types lists built-in steps", stepTypes.body.items.length >= 6, stepTypes.body.items.map((s) => s.type).join(", "));

  // W3 happy path with retries.
  const started = await post("/api/workflows/wf_resilient_api/run", { input: { scenario: "recovers-after-retries" } });
  check("POST run → 202", started.status === 202);
  const runId = (started.body as { runId: string }).runId;
  const recovered = await waitRun(runId);
  const unstable = recovered.steps.find((s) => s.stepId === "unstableCall");
  check("flaky step recovers on attempt 3", recovered.status === "success" && unstable?.attempt === 3, `status=${recovered.status} attempt=${unstable?.attempt}`);

  // W3 failure + resume.
  const failedStart = await post("/api/workflows/wf_resilient_api/run", { input: { scenario: "fails-hard" } });
  const failedId = (failedStart.body as { runId: string }).runId;
  const failed = await waitRun(failedId);
  check("fails-hard ends failed at criticalCall", failed.status === "failed" && failed.steps.find((s) => s.stepId === "criticalCall")?.status === "failed");

  const resumed = await post(`/api/runs/${failedId}/resume`, { input: { scenario: "recovers-after-retries" } });
  const resumedDetail = await waitRun((resumed.body as { runId: string }).runId);
  check(
    "resume reuses earlier steps and succeeds",
    resumedDetail.status === "success" && resumedDetail.steps.find((s) => s.stepId === "warmup") !== undefined && resumed.body !== null,
    `status=${resumedDetail.status}`,
  );

  // W2 condition gate.
  const lead = await post("/api/workflows/wf_new_lead/run", {
    input: { fullName: "Tom Lee", email: "tomlee@gmail.com", budget: 300 },
  });
  const leadRun = await waitRun((lead.body as { runId: string }).runId);
  check("unqualified lead → success with qualified=false", leadRun.status === "success" && leadRun.output?.qualified === false);

  // Validation endpoint rejects a forward reference.
  const invalid = await post("/api/workflows/validate", {
    definition: {
      inputs: [],
      steps: [{ id: "a", name: "A", type: "transform", config: { expression: "steps.b.output" } }],
      output: {},
    },
  });
  check("validator rejects forward step reference", (invalid.body as { valid: boolean }).valid === false);

  // Stats + outbox shapes.
  const stats = await api<{ kpis: { runs: number }; series: unknown[] }>("/api/stats?range=7d");
  check("GET /api/stats has KPIs + daily series", typeof stats.body.kpis?.runs === "number" && Array.isArray(stats.body.series));
  const outbox = await api<{ total: number }>("/api/outbox?page=1");
  check("GET /api/outbox responds", typeof outbox.body.total === "number", `${outbox.body.total} simulated message(s)`);

  console.log(failures === 0 ? "\nSmoke test passed." : `\nSmoke test FAILED with ${failures} failure(s).`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(`\nSmoke test crashed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

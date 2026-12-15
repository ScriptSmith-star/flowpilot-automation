import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureSchema } from "@/db/bootstrap";
import { handleDemoRequest } from "@/lib/demo/handlers";
import { seedDemoData } from "@/lib/seed/demo";
import { apiHandlers } from "@/lib/api/router";

// Drive the real route handlers (same wiring as src/app/api/**) with fake
// Next.js params — no HTTP server needed except the internal demo mock.

const h1 = apiHandlers((p) => [p.root]);
const h2 = apiHandlers((p) => [p.root, p.a]);
const h3 = apiHandlers((p) => [p.root, p.a, p.b]);

type Body = Record<string, unknown>;

async function call(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) {
  const url = new URL(path, "http://test.local");
  const rest = url.pathname.split("/").filter(Boolean).slice(1); // after "api"
  const req = new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const params: Record<string, string> = {};
  if (rest[0]) params.root = rest[0];
  if (rest[1]) params.a = rest[1];
  if (rest[2]) params.b = rest[2];
  const handlers = rest.length >= 3 ? h3 : rest.length === 2 ? h2 : h1;
  const res = await handlers[method](req, { params: Promise.resolve(params) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
}

async function waitRunApi(runId: string, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    const { body } = await call("GET", `/api/runs/${runId}`);
    const status = body.status as string;
    if (status && !["queued", "running"].includes(status)) return body;
    if (Date.now() - started > timeoutMs) throw new Error(`run ${runId} did not finish`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

let server: http.Server;

beforeAll(async () => {
  delete process.env.DEMO_MODE;
  await ensureSchema();
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = new URL(req.url ?? "/", "http://localhost");
    const segments = url.pathname.replace(/^\/api\/demo\/?/, "").split("/").filter(Boolean);
    const request = new Request(url, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: chunks.length && req.method !== "GET" ? Buffer.concat(chunks) : undefined,
    });
    const out = await handleDemoRequest(request, segments);
    res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  process.env.INTERNAL_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await seedDemoData();
});

afterAll(() => server.close());

describe("api: meta endpoints", () => {
  it("GET /api/health", async () => {
    const { status, body } = await call("GET", "/api/health");
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
  });

  it("GET /api/step-types lists the registry", async () => {
    const { status, body } = await call("GET", "/api/step-types");
    expect(status).toBe(200);
    const types = (body.items as { type: string }[]).map((i) => i.type);
    expect(types).toEqual(expect.arrayContaining(["http_request", "transform", "condition", "delay", "notify", "log"]));
  });

  it("POST /api/admin/reset-demo is forbidden without DEMO_MODE", async () => {
    const { status, body } = await call("POST", "/api/admin/reset-demo", {});
    expect(status).toBe(403);
    expect((body.error as Body).code).toBe("FORBIDDEN");
  });

  it("unknown endpoint → 404 with the standard error shape", async () => {
    const { status, body } = await call("GET", "/api/nope");
    expect(status).toBe(404);
    expect((body.error as Body).code).toBe("NOT_FOUND");
  });
});

describe("api: workflow CRUD + validation", () => {
  const definition = {
    inputs: [{ name: "message", label: "Message", type: "string", required: true, default: "hi" }],
    steps: [{ id: "say", name: "Say", type: "log", config: { message: "{{ input.message }}" } }],
    output: { message: "{{ steps.say.output.message }}" },
  };

  it("create → get → put (version unchanged when definition same) → delete → 404", async () => {
    const created = await call("POST", "/api/workflows", { name: "API probe", description: "probe", icon: "zap", definition });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect(id).toMatch(/^wf_/);

    const got = await call("GET", `/api/workflows/${id}`);
    expect(got.status).toBe(200);
    expect(got.body.version).toBe(1);

    const renamed = await call("PUT", `/api/workflows/${id}`, { name: "API probe renamed", description: "probe", icon: "zap", definition });
    expect(renamed.status).toBe(200);
    expect(renamed.body.version).toBe(1);

    const changed = await call("PUT", `/api/workflows/${id}`, {
      name: "API probe renamed",
      description: "probe",
      icon: "zap",
      definition: { ...definition, steps: [{ id: "say", name: "Say it", type: "log", config: { message: "{{ input.message }}" } }] },
    });
    expect(changed.body.version).toBe(2);

    const deleted = await call("DELETE", `/api/workflows/${id}`);
    expect(deleted.status).toBe(200);
    const gone = await call("GET", `/api/workflows/${id}`);
    expect(gone.status).toBe(404);
  });

  it("validate endpoint reports a forward reference", async () => {
    const { status, body } = await call("POST", "/api/workflows/validate", {
      definition: {
        inputs: [],
        steps: [{ id: "a", name: "A", type: "transform", config: { expression: "steps.b.output" } }],
        output: {},
      },
    });
    expect(status).toBe(200);
    expect(body.valid).toBe(false);
    const issues = body.issues as { path: string }[];
    expect(issues.map((i) => i.path)).toContain("steps[0].config.expression");
  });

  it("creating an invalid workflow → 422", async () => {
    const { status } = await call("POST", "/api/workflows", {
      name: "bad",
      description: "",
      icon: "workflow",
      definition: { inputs: [], steps: [], output: {} },
    });
    expect(status).toBe(422);
  });
});

describe("api: runs over HTTP", () => {
  it("run W3 recovers-after-retries → success with attempt 3", async () => {
    const started = await call("POST", "/api/workflows/wf_resilient_api/run", { input: { scenario: "recovers-after-retries" } });
    expect(started.status).toBe(202);
    const run = await waitRunApi(started.body.runId as string);
    expect(run.status).toBe("success");
    const steps = run.steps as { stepId: string; attempt: number }[];
    expect(steps.find((s) => s.stepId === "unstableCall")?.attempt).toBe(3);
  });

  it("invalid run input → 422 with fieldErrors details", async () => {
    const { status, body } = await call("POST", "/api/workflows/wf_new_lead/run", { input: { fullName: "", email: "nope" } });
    expect(status).toBe(422);
    const details = (body.error as Body).details as Body;
    expect(Object.keys(details.fieldErrors as Body).sort()).toEqual(["email", "fullName"]);
  });

  it("cancelling a running run ends it cancelled", async () => {
    const started = await call("POST", "/api/workflows/wf_resilient_api/run", { input: { scenario: "recovers-after-retries" } });
    const runId = started.body.runId as string;
    const cancel = await call("POST", `/api/runs/${runId}/cancel`, {});
    expect(cancel.status).toBe(202);
    const run = await waitRunApi(runId);
    expect(run.status).toBe("cancelled");
  });

  it("list runs: q filter treats % literally (LIKE-escape regression)", async () => {
    const { status, body } = await call("GET", "/api/runs?q=%25&pageSize=5");
    expect(status).toBe(200);
    expect(body.total).toBe(0);
  });

  it("stats returns KPIs, a 7-day series and attention list", async () => {
    const { status, body } = await call("GET", "/api/stats?range=7d");
    expect(status).toBe(200);
    expect(typeof (body.kpis as Body).runs).toBe("number");
    expect((body.series as unknown[]).length).toBe(7);
    expect(Array.isArray(body.attention)).toBe(true);
    expect(body.byStatus as Body).toHaveProperty("success");
  });

  it("outbox lists simulated messages", async () => {
    const { status, body } = await call("GET", "/api/outbox?page=1");
    expect(status).toBe(200);
    expect((body.items as unknown[]).length).toBeGreaterThan(0);
  });
});

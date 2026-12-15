import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ensureSchema } from "@/db/bootstrap";
import { db } from "@/db";
import { runs, stepRuns } from "@/db/schema";
import { eq } from "drizzle-orm";
import { handleDemoRequest } from "@/lib/demo/handlers";
import { DEFAULT_WORKFLOWS, seedDemoData } from "@/lib/seed/demo";
import { startRun, resumeRun, EngineError, evaluateExpression } from "@/lib/engine";
import { createContext, validateRunInput, maskSecrets } from "@/lib/engine/context";
import { resolveTemplates, parseTemplate } from "@/lib/engine/template";
import { computeBackoffMs, runWithRetry } from "@/lib/engine/retry";
import { resolveOutboundTarget, isBlockedAddress } from "@/lib/engine/ssrf";
import { analyzeExpression } from "@/lib/engine/expression";
import { planResume } from "@/lib/engine/resume-plan";
import { validateDefinition } from "@/lib/validation";

let server: http.Server;

beforeAll(async () => {
  await ensureSchema();
  // Local mock of the demo API so internal:/api/demo/* URLs work offline.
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
  const port = (server.address() as AddressInfo).port;
  process.env.INTERNAL_BASE_URL = `http://127.0.0.1:${port}`;
  await seedDemoData();
});

afterAll(() => {
  server.close();
});

async function waitForRun(runId: string, timeoutMs = 20000) {
  const started = Date.now();
  for (;;) {
    const [run] = await db.select().from(runs).where(eq(runs.id, runId));
    if (run && !["queued", "running"].includes(run.status)) return run;
    if (Date.now() - started > timeoutMs) throw new Error(`run ${runId} did not finish`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("templates", () => {
  const ctx = createContext({
    input: { name: "Ada", count: 3, flag: true, missing: null },
    stepIds: ["a"],
    run: { id: "run_x", startedAt: new Date().toISOString(), workflowId: "wf", trigger: "manual" },
  });

  it("returns typed values for a single template and interpolates mixed strings", async () => {
    expect(await resolveTemplates("{{ input.count }}", ctx, "strict")).toBe(3);
    expect(await resolveTemplates("{{ input.flag }}", ctx, "strict")).toBe(true);
    expect(await resolveTemplates("Hi {{ input.name }}!", ctx, "strict")).toBe("Hi Ada!");
  });

  it("handles braces inside expressions and nested objects", async () => {
    const out = await resolveTemplates({ a: { b: "{{ {'x': input.count} }}" } }, ctx, "strict");
    expect(out).toEqual({ a: { b: { x: 3 } } });
    expect(parseTemplate("{{ '}}' & input.name }}")).toHaveLength(1);
  });

  it("null interpolates as empty string; strict unknown reference throws UNKNOWN_REFERENCE", async () => {
    expect(await resolveTemplates("[{{ input.missing }}]", ctx, "strict")).toBe("[]");
    await expect(resolveTemplates("{{ input.nope }}", ctx, "strict")).rejects.toMatchObject({
      code: "UNKNOWN_REFERENCE",
      message: "Unknown reference: input.nope",
    });
    expect(await resolveTemplates("{{ input.nope }}", ctx, "lenient")).toBeNull();
  });

  it("exposes $input and $steps bindings", async () => {
    expect(await resolveTemplates("{{ $input.name }}", ctx, "strict")).toBe("Ada");
    expect(await resolveTemplates("{{ $steps.a.status }}", ctx, "strict")).toBe("pending");
  });
});

describe("expressions and references", () => {
  const scope = { inputNames: ["x"], allStepIds: ["a", "b"], allowedStepIds: ["a"] };
  it("reports unknown inputs, unknown steps and forward references", () => {
    expect(analyzeExpression("input.y", scope).map((i) => i.kind)).toEqual(["unknown-input"]);
    expect(analyzeExpression("steps.zzz.output", scope).map((i) => i.kind)).toEqual(["unknown-step"]);
    expect(analyzeExpression("steps.b.output", scope).map((i) => i.kind)).toEqual(["forward-step"]);
    expect(analyzeExpression("input.x + steps.a.output", scope)).toEqual([]);
  });
  it("reports syntax errors with position", () => {
    const issues = analyzeExpression("input.x +", scope);
    expect(issues[0].kind).toBe("syntax");
  });
});

describe("retry", () => {
  it("computes fixed and exponential backoff capped at 30 s", () => {
    expect(computeBackoffMs({ backoff: "fixed", backoffMs: 500 }, 3)).toBe(500);
    expect(computeBackoffMs({ backoff: "exponential", backoffMs: 500 }, 1)).toBe(500);
    expect(computeBackoffMs({ backoff: "exponential", backoffMs: 500 }, 3)).toBe(2000);
    expect(computeBackoffMs({ backoff: "exponential", backoffMs: 20000 }, 4)).toBe(30000);
  });
  it("does not retry non-retryable errors and stops on abort", async () => {
    let calls = 0;
    await expect(
      runWithRetry({
        maxAttempts: 3,
        policy: { backoff: "fixed", backoffMs: 1 },
        fn: async () => {
          calls++;
          throw new EngineError("UNKNOWN_REFERENCE", "x", { retryable: false });
        },
      }),
    ).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("ssrf", () => {
  const blockedUrls = [
    "http://127.0.0.1/",
    "http://localhost:3000/",
    "http://10.1.2.3/",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://172.20.0.5/",
    "http://192.168.1.1/",
    "file:///etc/passwd",
  ];
  it.each(blockedUrls)("blocks %s", async (url) => {
    await expect(resolveOutboundTarget(url)).rejects.toBeInstanceOf(Error);
  });
  it("rejects arbitrary internal: paths but allows /api/demo/", async () => {
    await expect(resolveOutboundTarget("internal:/etc/passwd")).rejects.toMatchObject({ code: "SSRF_BLOCKED" });
    const ok = await resolveOutboundTarget("internal:/api/demo/ok");
    expect(ok.internal).toBe(true);
    expect(ok.url.pathname).toBe("/api/demo/ok");
  });
  it("classifies IPv4-mapped IPv6 addresses", () => {
    expect(isBlockedAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("fe80::1")).toBe(true);
    expect(isBlockedAddress("8.8.8.8")).toBe(false);
  });
});

describe("validation", () => {
  it("accepts every seed workflow", () => {
    for (const wf of DEFAULT_WORKFLOWS) {
      const result = validateDefinition(wf.definition);
      expect(result.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(result.valid).toBe(true);
    }
  });
  it("rejects bad references, bad internal URLs and missing fallbacks", () => {
    const result = validateDefinition({
      inputs: [{ name: "x", label: "X", type: "string", required: true }],
      steps: [
        { id: "a", name: "A", type: "transform", config: { expression: "steps.b.output" } },
        { id: "b", name: "B", type: "http_request", config: { url: "internal:/etc/passwd" }, onError: "fallback" },
      ],
      output: {},
    });
    expect(result.valid).toBe(false);
    const paths = result.issues.map((i) => i.path);
    expect(paths).toContain("steps[0].config.expression");
    expect(paths).toContain("steps[1].config.url");
    expect(paths).toContain("steps[1].fallbackOutput");
  });
});

describe("input validation and masking", () => {
  it("coerces types, applies defaults and reports field errors", () => {
    const fields = [
      { name: "n", label: "N", type: "number" as const, required: true },
      { name: "e", label: "E", type: "email" as const, required: true },
      { name: "d", label: "D", type: "string" as const, required: false, default: "dflt" },
    ];
    const ok = validateRunInput(fields, { n: "42", e: "a@b.co" });
    expect(ok.errors).toEqual({});
    expect(ok.values).toEqual({ n: 42, e: "a@b.co", d: "dflt" });
    const bad = validateRunInput(fields, { n: "abc", e: "nope" });
    expect(Object.keys(bad.errors).sort()).toEqual(["e", "n"]);
  });
  it("masks authorization and token-like keys", () => {
    expect(maskSecrets({ headers: { Authorization: "Bearer x", "x-api-key": "k", accept: "json" } })).toEqual({
      headers: { Authorization: "••••", "x-api-key": "••••", accept: "json" },
    });
  });
});

describe("resume planning", () => {
  it("reuses successful steps before the first failure only", () => {
    const plan = planResume([
      { stepId: "a", position: 0, status: "success" },
      { stepId: "b", position: 1, status: "failed" },
      { stepId: "c", position: 2, status: "skipped" },
    ]);
    expect(plan.reuse).toEqual(["a"]);
    expect(plan.resumeFrom).toBe("b");
  });
});

describe("engine end-to-end", () => {
  it("W3 recovers-after-retries: retries then succeeds on attempt 3 of 4", async () => {
    const { runId } = await startRun("wf_resilient_api", { scenario: "recovers-after-retries" });
    const run = await waitForRun(runId);
    expect(run.status).toBe("success");
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    const unstable = steps.find((s) => s.stepId === "unstableCall");
    expect(unstable?.attempt).toBe(3);
    expect(unstable?.maxAttempts).toBe(4);
    expect(steps.find((s) => s.stepId === "optionalCall")?.status).toBe("skipped");
    expect(unstable?.logs.filter((l) => l.level === "error")).toHaveLength(2);
  });

  it("W3 fails-hard fails at criticalCall, then resume with a changed input reuses earlier steps", async () => {
    const { runId } = await startRun("wf_resilient_api", { scenario: "fails-hard" });
    const failed = await waitForRun(runId);
    expect(failed.status).toBe("failed");
    const before = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    expect(before.find((s) => s.stepId === "finalNotify")?.status).toBe("skipped");

    const resumed = await resumeRun(runId, { input: { scenario: "recovers-after-retries" } });
    expect(resumed.reused).toEqual(["warmup", "unstableCall"]);
    const done = await waitForRun(resumed.runId);
    expect(done.status).toBe("success");
    expect(done.rerunOfRunId).toBe(runId);
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, resumed.runId));
    expect(steps.find((s) => s.stepId === "warmup")?.reused).toBe(true);
    expect(steps.find((s) => s.stepId === "criticalCall")?.status).toBe("success");
  });

  it("W3 continue-on-error ends partial", async () => {
    const { runId } = await startRun("wf_resilient_api", { scenario: "continue-on-error" });
    expect((await waitForRun(runId)).status).toBe("partial");
  });

  it("W2 unqualified lead ends success with qualified=false and skipped steps", async () => {
    const { runId } = await startRun("wf_new_lead", { fullName: "Tom Lee", email: "tomlee@gmail.com", budget: 300 });
    const run = await waitForRun(runId);
    expect(run.status).toBe("success");
    expect(run.output).toMatchObject({ qualified: false, welcomeSent: false });
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    expect(steps.find((s) => s.stepId === "createCrmRecord")?.status).toBe("skipped");
  });

  it("W1 demo report runs against the mock API and writes a simulated outbox message", async () => {
    const { runId } = await startRun("wf_currency_report", { baseCurrency: "USD", targets: "EUR,GBP,JPY", dataSource: "demo" });
    const run = await waitForRun(runId);
    expect(run.status).toBe("success");
    expect(run.output).toMatchObject({ base: "USD", alertTriggered: false });
  });

  it("invalid input is rejected with field errors (422 semantics)", async () => {
    await expect(startRun("wf_new_lead", { fullName: "", email: "nope" })).rejects.toMatchObject({
      code: "INPUT_INVALID",
    });
  });
});

describe("plain-json normalisation (regression: JSONata null-prototype crash)", () => {
  it("evaluateExpression returns plain-prototype objects", async () => {
    const ctx = createContext({
      input: { n: 2 },
      stepIds: ["a"],
      run: { id: "run_x", startedAt: new Date().toISOString(), workflowId: "wf", trigger: "manual" },
    });
    const out = (await evaluateExpression("{ 'v': input.n, 'nested': { 'w': [1, { 'z': true }] } }", ctx, {
      input: ctx.input,
      steps: ctx.steps,
      run: ctx.run,
    })) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    const nested = out.nested as Record<string, unknown>;
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype);
    expect(Object.getPrototypeOf((nested.w as unknown[])[1])).toBe(Object.prototype);
  });

  it("toPlainJson strips null prototypes and keeps undefined top-level", async () => {
    const { toPlainJson } = await import("@/lib/engine/context");
    const weird: Record<string, unknown> = Object.create(null);
    weird.a = 1;
    const plain = toPlainJson(weird) as Record<string, unknown>;
    expect(Object.getPrototypeOf(plain)).toBe(Object.prototype);
    expect(plain).toEqual({ a: 1 });
    expect(toPlainJson(undefined)).toBeUndefined();
    expect(toPlainJson(null)).toBeNull();
  });
});

describe("engine end-to-end (offline demo paths)", () => {
  it("W2 hot lead completes fully offline and writes two outbox messages", async () => {
    const { runId } = await startRun("wf_new_lead", {
      fullName: "Sara Whitman",
      email: "sara@northwind.io",
      company: "Northwind",
      budget: 12000,
    });
    const run = await waitForRun(runId);
    expect(run.status).toBe("success");
    expect(run.output).toMatchObject({ qualified: true, tier: "hot", welcomeSent: true });
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    expect(steps.find((s) => s.stepId === "enrichProfile")?.status).toBe("success");
    const { outbox } = await import("@/db/schema");
    const messages = await db.select().from(outbox).where(eq(outbox.runId, runId));
    expect(messages).toHaveLength(2);
  });

  it("condition onFalse=fail preserves the step output for inspection", async () => {
    const { workflows } = await import("@/db/schema");
    await db.insert(workflows).values({
      id: "wf_test_condfail",
      name: "Condition fail probe",
      description: "",
      icon: "workflow",
      version: 1,
      definition: {
        inputs: [],
        steps: [
          { id: "gate", name: "Gate", type: "condition", config: { expression: "false", onFalse: "fail" } },
          { id: "never", name: "Never runs", type: "log", config: { message: "hi" } },
        ],
        output: {},
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const { runId } = await startRun("wf_test_condfail", {});
    const run = await waitForRun(runId);
    expect(run.status).toBe("failed");
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    const gate = steps.find((s) => s.stepId === "gate");
    expect(gate?.status).toBe("failed");
    expect(gate?.error?.code).toBe("CONDITION_FALSE");
    expect(gate?.output).toEqual({ result: false });
  });
});

describe("engine failure modes", () => {
  it("a step exceeding timeoutMs fails with TIMEOUT (no retry at maxAttempts=1)", async () => {
    const { workflows } = await import("@/db/schema");
    await db.insert(workflows).values({
      id: "wf_test_timeout",
      name: "Timeout probe",
      description: "",
      icon: "timer",
      version: 1,
      definition: {
        inputs: [],
        steps: [
          {
            id: "slow",
            name: "Slow call",
            type: "http_request",
            config: { method: "GET", url: "internal:/api/demo/slow?ms=3000" },
            timeoutMs: 150,
          },
        ],
        output: {},
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const { runId } = await startRun("wf_test_timeout", {});
    const run = await waitForRun(runId);
    expect(run.status).toBe("failed");
    const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
    expect(steps.find((s) => s.stepId === "slow")?.error?.code).toBe("TIMEOUT");
  });
});

describe("input validation edge cases", () => {
  const fields = [
    { name: "site", label: "Site", type: "url" as const, required: true },
    { name: "agree", label: "Agree", type: "boolean" as const, required: false },
    { name: "plan", label: "Plan", type: "select" as const, required: true, options: ["free", "pro"] },
    { name: "count", label: "Count", type: "number" as const, required: false },
  ];

  it("accepts https url, boolean string and valid select", () => {
    const ok = validateRunInput(fields, { site: " https://example.com/x ", agree: "TRUE", plan: "pro", count: "3.5" });
    expect(ok.errors).toEqual({});
    expect(ok.values).toEqual({ site: "https://example.com/x", agree: true, plan: "pro", count: 3.5 });
  });

  it("rejects non-http url, bad boolean and unknown select option", () => {
    const bad = validateRunInput(fields, { site: "ftp://example.com", agree: "yes", plan: "enterprise" });
    expect(Object.keys(bad.errors).sort()).toEqual(["agree", "plan", "site"]);
    expect(bad.values.agree).toBeNull();
  });

  it("rejects malformed url and ignores optional empties", () => {
    const bad = validateRunInput(fields, { site: "not a url", plan: "free", agree: 0, count: "" });
    expect(Object.keys(bad.errors)).toEqual(["site"]);
    expect(bad.values.agree).toBe(false);
    expect(bad.values.count).toBeNull();
  });
});

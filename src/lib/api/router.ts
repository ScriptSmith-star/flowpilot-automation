import { and, count, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db } from "@/db";
import { ensureSchema } from "@/db/bootstrap";
import { outbox, runs, stepRuns, workflows } from "@/db/schema";
import { cancelRun, EngineError, listStepTypes, rerunRun, resumeRun, startRun } from "@/lib/engine";
import { handleDemoRequest } from "@/lib/demo/handlers";
import { seedDemoData, DEFAULT_WORKFLOWS } from "@/lib/seed/demo";
import { validateDefinition, workflowMetaSchema } from "@/lib/validation";
import { RUN_STATUSES, type WorkflowDefinition } from "@/lib/engine/types";

const MAX_BODY_BYTES = 1_000_000;

export function errorResponse(code: string, message: string, status: number, details?: unknown): Response {
  return Response.json({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, { status });
}

function statusFor(err: unknown): Response {
  if (err instanceof EngineError) {
    const map: Record<string, number> = { NOT_FOUND: 404, CONFLICT: 409, INPUT_INVALID: 422, SSRF_BLOCKED: 422 };
    return errorResponse(err.code, err.message, map[err.code] ?? 400, err.details);
  }
  console.error(err);
  return errorResponse("INTERNAL", "Unexpected server error", 500);
}

async function readJson(req: Request): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) {
    return { ok: false, res: errorResponse("PAYLOAD_TOO_LARGE", "Request body exceeds 1 MB", 413) };
  }
  if (text.trim() === "") return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: errorResponse("BAD_JSON", "Request body is not valid JSON", 400) };
  }
}

const inputRecord = z.record(z.string(), z.any()).optional();

function workflowDto(w: typeof workflows.$inferSelect) {
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    icon: w.icon,
    version: w.version,
    stepCount: w.definition.steps.length,
    definition: w.definition,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  };
}

async function lastRunOf(workflowId: string) {
  const [row] = await db
    .select({ id: runs.id, status: runs.status, createdAt: runs.createdAt })
    .from(runs)
    .where(eq(runs.workflowId, workflowId))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  return row ?? null;
}

export async function runDetail(runId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) return null;
  const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId)).orderBy(stepRuns.position);
  const outboxItems = await db.select().from(outbox).where(eq(outbox.runId, runId)).orderBy(outbox.createdAt);
  return { ...run, steps, outbox: outboxItems };
}

const dayStart = (ms: number) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

const FINISHED = ["success", "failed", "partial", "cancelled"];

async function handleStats(range: string) {
  const days = range === "30d" ? 30 : range === "1d" ? 1 : 7;
  const now = Date.now();
  const from = now - days * 86400000;
  const prevFrom = from - days * 86400000;
  const current = await db
    .select({ status: runs.status, durationMs: runs.durationMs, createdAt: runs.createdAt })
    .from(runs)
    .where(gte(runs.createdAt, from));
  const previous = await db
    .select({ status: runs.status, durationMs: runs.durationMs })
    .from(runs)
    .where(and(gte(runs.createdAt, prevFrom), lte(runs.createdAt, from)));

  const successRate = (list: { status: string }[]) => {
    const finished = list.filter((r) => FINISHED.includes(r.status));
    if (finished.length === 0) return 0;
    return finished.filter((r) => r.status === "success" || r.status === "partial").length / finished.length;
  };
  const avgDuration = (list: { durationMs: number | null }[]) => {
    const d = list.map((r) => r.durationMs).filter((x): x is number => typeof x === "number");
    return d.length ? Math.round(d.reduce((a, b) => a + b, 0) / d.length) : 0;
  };
  const attention = (list: { status: string }[]) =>
    list.filter((r) => r.status === "failed" || r.status === "partial").length;

  const series: Record<string, number>[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const start = dayStart(now - i * 86400000);
    const row: Record<string, number> = { day: start };
    for (const s of RUN_STATUSES) row[s] = 0;
    for (const r of current) if (dayStart(r.createdAt) === start) row[r.status] = (row[r.status] ?? 0) + 1;
    series.push(row);
  }

  const attentionList = await db
    .select({ id: runs.id, workflowName: runs.workflowName, status: runs.status, createdAt: runs.createdAt })
    .from(runs)
    .where(and(gte(runs.createdAt, from), inArray(runs.status, ["failed", "partial"])))
    .orderBy(desc(runs.createdAt))
    .limit(8);

  const byStatus: Record<string, number> = {};
  for (const s of RUN_STATUSES) byStatus[s] = current.filter((r) => r.status === s).length;

  const cur = successRate(current);
  return {
    range: `${days}d`,
    kpis: {
      runs: current.length,
      runsDelta: current.length - previous.length,
      successRate: cur,
      successRateDelta: cur - successRate(previous),
      avgDurationMs: avgDuration(current),
      avgDurationDeltaMs: avgDuration(current) - avgDuration(previous),
      attention: attention(current),
      attentionDelta: attention(current) - attention(previous),
    },
    byStatus,
    series,
    attention: attentionList,
  };
}

async function listRuns(url: URL) {
  const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get("pageSize") ?? 20) || 20));
  const conditions = [];
  const statusParam = url.searchParams.get("status");
  if (statusParam) {
    const statuses = statusParam
      .split(",")
      .filter((s): s is (typeof RUN_STATUSES)[number] => (RUN_STATUSES as readonly string[]).includes(s));
    if (statuses.length) conditions.push(inArray(runs.status, statuses));
  }
  const workflowId = url.searchParams.get("workflowId");
  if (workflowId) conditions.push(eq(runs.workflowId, workflowId));
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    // Escape LIKE wildcards (with an explicit ESCAPE clause) so a search for
    // "%" or "_" matches literally instead of matching everything.
    const pattern = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    conditions.push(
      or(sql`${runs.id} LIKE ${pattern} ESCAPE '\\'`, sql`${runs.workflowName} LIKE ${pattern} ESCAPE '\\'`),
    );
  }
  const from = Number(url.searchParams.get("from"));
  if (Number.isFinite(from) && from > 0) conditions.push(gte(runs.createdAt, from));
  const to = Number(url.searchParams.get("to"));
  if (Number.isFinite(to) && to > 0) conditions.push(lte(runs.createdAt, to));
  const where = conditions.length ? and(...conditions) : undefined;

  const [{ total }] = await db.select({ total: count() }).from(runs).where(where);
  const items = await db
    .select({
      id: runs.id,
      workflowId: runs.workflowId,
      workflowName: runs.workflowName,
      status: runs.status,
      trigger: runs.trigger,
      rerunOfRunId: runs.rerunOfRunId,
      createdAt: runs.createdAt,
      startedAt: runs.startedAt,
      finishedAt: runs.finishedAt,
      durationMs: runs.durationMs,
    })
    .from(runs)
    .where(where)
    .orderBy(desc(runs.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { items, total, page, pageSize };
}

async function route(method: string, seg: string[], url: URL, req: Request): Promise<Response> {
  const [root, a, b] = seg;

  if (root === "demo") return handleDemoRequest(req, seg.slice(1));

  if (root === "health" && method === "GET") {
    await db.select({ c: count() }).from(workflows);
    return Response.json({ ok: true, ts: Date.now() });
  }

  if (root === "workflows") {
    if (!a && method === "GET") {
      const rows = await db.select().from(workflows).orderBy(workflows.name);
      const items = await Promise.all(rows.map(async (w) => ({ ...workflowDto(w), lastRun: await lastRunOf(w.id) })));
      return Response.json({ items });
    }
    if (!a && method === "POST") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const bodyObj = (body.body ?? {}) as Record<string, unknown>;
      const meta = workflowMetaSchema.safeParse(bodyObj);
      if (!meta.success) return errorResponse("VALIDATION", "Invalid workflow metadata", 422, meta.error.issues);
      const result = validateDefinition(bodyObj.definition);
      if (!result.valid) return errorResponse("VALIDATION", "Workflow definition is invalid", 422, result.issues);
      const now = Date.now();
      const id = `wf_${nanoid(10)}`;
      await db.insert(workflows).values({
        id,
        name: meta.data.name,
        description: meta.data.description,
        icon: meta.data.icon,
        version: 1,
        definition: bodyObj.definition as WorkflowDefinition,
        createdAt: now,
        updatedAt: now,
      });
      const [row] = await db.select().from(workflows).where(eq(workflows.id, id)).limit(1);
      return Response.json(workflowDto(row), { status: 201 });
    }
    if (a === "validate" && method === "POST") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      return Response.json(validateDefinition((body.body as Record<string, unknown>)?.definition));
    }
    if (a && !b && (method === "GET" || method === "PUT" || method === "DELETE")) {
      const [row] = await db.select().from(workflows).where(eq(workflows.id, a)).limit(1);
      if (!row) return errorResponse("NOT_FOUND", "Workflow not found", 404);
      if (method === "GET") return Response.json({ ...workflowDto(row), lastRun: await lastRunOf(a) });
      if (method === "DELETE") {
        // Runs keep their own snapshot, so history survives deletion.
        await db.delete(workflows).where(eq(workflows.id, a));
        return Response.json({ ok: true });
      }
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const bodyObj = (body.body ?? {}) as Record<string, unknown>;
      const meta = workflowMetaSchema.safeParse(bodyObj);
      if (!meta.success) return errorResponse("VALIDATION", "Invalid workflow metadata", 422, meta.error.issues);
      const result = validateDefinition(bodyObj.definition);
      if (!result.valid) return errorResponse("VALIDATION", "Workflow definition is invalid", 422, result.issues);
      const newDef = bodyObj.definition as WorkflowDefinition;
      const changed = JSON.stringify(newDef) !== JSON.stringify(row.definition);
      await db
        .update(workflows)
        .set({
          name: meta.data.name,
          description: meta.data.description,
          icon: meta.data.icon,
          definition: newDef,
          version: changed ? row.version + 1 : row.version,
          updatedAt: Date.now(),
        })
        .where(eq(workflows.id, a));
      const [updated] = await db.select().from(workflows).where(eq(workflows.id, a)).limit(1);
      return Response.json(workflowDto(updated));
    }
    if (a && b === "run" && method === "POST") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const parsed = z.object({ input: inputRecord }).safeParse(body.body);
      if (!parsed.success) return errorResponse("VALIDATION", "Invalid request", 422, parsed.error.issues);
      const { runId } = await startRun(a, parsed.data.input ?? {}, { trigger: "manual" });
      return Response.json({ runId }, { status: 202 });
    }
  }

  if (root === "runs") {
    if (!a && method === "GET") return Response.json(await listRuns(url));
    if (a && !b && method === "GET") {
      const detail = await runDetail(a);
      if (!detail) return errorResponse("NOT_FOUND", "Run not found", 404);
      return Response.json(detail);
    }
    if (a && b === "rerun" && method === "POST") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const parsed = z.object({ input: inputRecord, useLatest: z.boolean().optional() }).safeParse(body.body);
      if (!parsed.success) return errorResponse("VALIDATION", "Invalid request", 422, parsed.error.issues);
      return Response.json(await rerunRun(a, { input: parsed.data.input, useLatest: parsed.data.useLatest }), { status: 202 });
    }
    if (a && b === "resume" && method === "POST") {
      const body = await readJson(req);
      if (!body.ok) return body.res;
      const parsed = z.object({ input: inputRecord }).safeParse(body.body);
      if (!parsed.success) return errorResponse("VALIDATION", "Invalid request", 422, parsed.error.issues);
      return Response.json(await resumeRun(a, { input: parsed.data.input }), { status: 202 });
    }
    if (a && b === "cancel" && method === "POST") {
      return Response.json(await cancelRun(a), { status: 202 });
    }
  }

  if (root === "outbox" && method === "GET") {
    const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
    const pageSize = 20;
    const [{ total }] = await db.select({ total: count() }).from(outbox);
    const items = await db.select().from(outbox).orderBy(desc(outbox.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
    return Response.json({ items, total, page, pageSize });
  }

  if (root === "stats" && method === "GET") {
    return Response.json(await handleStats(url.searchParams.get("range") ?? "7d"));
  }

  if (root === "step-types" && method === "GET") {
    return Response.json({
      items: listStepTypes().map((s) => ({ type: s.type, label: s.label, icon: s.icon, description: s.description })),
    });
  }

  if (root === "admin" && a === "reset-demo" && method === "POST") {
    if (process.env.DEMO_MODE !== "true") {
      return errorResponse("FORBIDDEN", "Demo reset is only available when DEMO_MODE=true", 403);
    }
    await seedDemoData();
    return Response.json({ ok: true, workflows: DEFAULT_WORKFLOWS.length });
  }

  return errorResponse("NOT_FOUND", "No such endpoint", 404);
}

type Params = Promise<Record<string, string>>;

/** Shared handler set for the dynamic API route files. `pick` maps route params to path segments. */
export function apiHandlers(pick: (params: Record<string, string>) => string[]) {
  const handle = async (req: Request, ctx: { params: Params }): Promise<Response> => {
    try {
      await ensureSchema();
      const seg = pick(await ctx.params).filter((s): s is string => Boolean(s));
      return await route(req.method, seg, new URL(req.url), req);
    } catch (err) {
      return statusFor(err);
    }
  };
  return {
    GET: handle,
    POST: handle,
    PUT: handle,
    DELETE: handle,
  };
}

import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { runs, stepRuns } from "@/db/schema";
import { createContext, jsonSize, maskSecrets, toPlainJson } from "./context";
import { truthy } from "./expression";
import { getStepType, type StepHelpers } from "./registry";
import { evaluateStrict, resolveTemplates } from "./template";
import { runWithRetry } from "./retry";
import "./steps";
import {
  EngineError,
  toStepError,
  type EngineContext,
  type LogEntry,
  type OnError,
  type RunError,
  type RunStatus,
  type StepCtx,
  type StepDef,
  type StepError,
} from "./types";

export const DEFAULT_TIMEOUT_MS = 15000;
export const MAX_OUTPUT_BYTES = 1_000_000;

type StepRunRow = typeof stepRuns.$inferSelect;
type StepPatch = Partial<typeof stepRuns.$inferInsert>;
type RunPatch = Partial<typeof runs.$inferInsert>;

/* ---------- process-wide registries (globalThis survives HMR) ---------- */

interface ActiveEntry {
  controller: AbortController;
}
interface QueueState {
  pending: string[];
  active: number;
}
const g = globalThis as typeof globalThis & {
  __flowpilotActive?: Map<string, ActiveEntry>;
  __flowpilotQueue?: QueueState;
};

export function activeRuns(): Map<string, ActiveEntry> {
  if (!g.__flowpilotActive) g.__flowpilotActive = new Map();
  return g.__flowpilotActive;
}

function queueState(): QueueState {
  if (!g.__flowpilotQueue) g.__flowpilotQueue = { pending: [], active: 0 };
  return g.__flowpilotQueue;
}

export function maxConcurrentRuns(): number {
  const n = Number(process.env.MAX_CONCURRENT_RUNS ?? 20);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 20;
}

export function queuedRunIds(): string[] {
  return [...queueState().pending];
}

/* ---------- persistence helpers ---------- */

async function patchRun(runId: string, patch: RunPatch): Promise<void> {
  await db.update(runs).set(patch).where(eq(runs.id, runId));
}

async function patchStep(stepRowId: string, patch: StepPatch): Promise<void> {
  await db.update(stepRuns).set(patch).where(eq(stepRuns.id, stepRowId));
}

export async function isCancelRequested(runId: string): Promise<boolean> {
  const [row] = await db.select({ flag: runs.cancelRequested }).from(runs).where(eq(runs.id, runId)).limit(1);
  return Boolean(row?.flag);
}

/** Marks every unfinished step and the run itself as failed/skipped. Used for crashes and restarts. */
export async function closeOpenRun(runId: string, error: RunError): Promise<void> {
  const now = Date.now();
  const steps = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId));
  for (const s of steps) {
    if (s.status === "running" || s.status === "retrying") {
      await patchStep(s.id, {
        status: "failed",
        error: { code: error.code, message: error.message },
        nextRetryAt: null,
        finishedAt: now,
      });
    } else if (s.status === "pending") {
      await patchStep(s.id, { status: "skipped", skipReason: error.message, finishedAt: now, durationMs: 0 });
    }
  }
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) return;
  await patchRun(runId, {
    status: "failed",
    error,
    finishedAt: now,
    durationMs: run.startedAt ? now - run.startedAt : 0,
  });
}

async function failRunUnexpectedly(runId: string, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[flowpilot] run ${runId} crashed:`, err);
  try {
    await closeOpenRun(runId, { code: "INTERNAL", message: `Run crashed: ${message}` });
  } catch (closeErr) {
    console.error(`[flowpilot] could not close run ${runId}:`, closeErr);
  }
}

/* ---------- queue (FIFO, MAX_CONCURRENT_RUNS) ---------- */

export function enqueueRun(runId: string): void {
  queueState().pending.push(runId);
  pump();
}

/** Removes a queued (not yet started) run. Returns true when it was waiting in the queue. */
export function dequeueRun(runId: string): boolean {
  const q = queueState().pending;
  const idx = q.indexOf(runId);
  if (idx >= 0) {
    q.splice(idx, 1);
    return true;
  }
  return false;
}

function pump(): void {
  const st = queueState();
  while (st.active < maxConcurrentRuns() && st.pending.length > 0) {
    const runId = st.pending.shift() as string;
    st.active++;
    setImmediate(() => {
      executeRun(runId)
        .catch((err: unknown) => failRunUnexpectedly(runId, err))
        .finally(() => {
          st.active--;
          pump();
        });
    });
  }
}

/* ---------- step execution ---------- */

type StepOutcome =
  | { kind: "success" }
  | { kind: "skipped" }
  | { kind: "flow-skip"; reason: string }
  | { kind: "failed"; policy: OnError; error: StepError }
  | { kind: "cancelled" };

async function skipStep(row: StepRunRow, reason: string, ctx: EngineContext): Promise<void> {
  const now = Date.now();
  await patchStep(row.id, {
    status: "skipped",
    skipReason: reason,
    output: null,
    nextRetryAt: null,
    finishedAt: now,
    durationMs: 0,
  });
  ctx.steps[row.stepId] = { output: null, status: "skipped", attempts: 0, error: null };
}

async function runStep(
  step: StepDef,
  row: StepRunRow,
  ctx: EngineContext,
  runSignal: AbortSignal,
  runId: string,
): Promise<StepOutcome> {
  const onError: OnError = step.onError ?? "stop";
  const logs: LogEntry[] = [];
  let writeChain: Promise<void> = Promise.resolve();
  const flush = (patch: StepPatch = {}) => {
    writeChain = writeChain
      .then(() => patchStep(row.id, { logs: [...logs], ...patch }))
      .catch((err: unknown) => console.error("[flowpilot] log flush failed", err));
    return writeChain;
  };

  const failStep = async (
    error: StepError,
    attempts: number,
    startMs: number,
    actualOutput?: unknown,
  ): Promise<StepOutcome> => {
    await writeChain;
    // A `decide()` failure (e.g. condition=false with onFalse:"fail") keeps the
    // step's real output for inspection instead of discarding it for a fallback.
    const fallback =
      actualOutput !== undefined ? toPlainJson(actualOutput) : onError === "fallback" ? toPlainJson(step.fallbackOutput ?? null) : null;
    const now = Date.now();
    await patchStep(row.id, {
      status: "failed",
      error,
      output: fallback,
      attempt: attempts,
      nextRetryAt: null,
      startedAt: row.startedAt ?? startMs,
      finishedAt: now,
      durationMs: now - startMs,
      logs: [...logs],
    });
    ctx.steps[step.id] = { output: fallback, status: "failed", attempts, error };
    return { kind: "failed", policy: onError, error };
  };

  // c) optional guard
  if (step.when) {
    let guard: boolean;
    try {
      guard = truthy(await evaluateStrict(step.when, ctx));
    } catch (err) {
      return failStep(toStepError(err), 0, Date.now());
    }
    if (!guard) {
      await patchStep(row.id, {
        status: "skipped",
        skipReason: "when condition was false",
        finishedAt: Date.now(),
        durationMs: 0,
      });
      ctx.steps[step.id] = { output: null, status: "skipped", attempts: 0, error: null };
      return { kind: "skipped" };
    }
  }

  const stepType = getStepType(step.type);
  const startMs = Date.now();
  if (!stepType) {
    return failStep({ code: "UNKNOWN_STEP_TYPE", message: `Unknown step type "${step.type}"` }, 0, startMs);
  }

  // d) resolve + validate configuration (strict templates, no retries)
  let resolved: unknown;
  let config: unknown;
  try {
    resolved = await resolveTemplates(step.config, ctx, "strict");
    const parsed = stepType.configSchema.safeParse(resolved);
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => `${i.path.join(".") || "config"}: ${i.message}`).join("; ");
      throw new EngineError("CONFIG_INVALID", `Invalid step configuration — ${details}`, { retryable: false });
    }
    config = parsed.data;
  } catch (err) {
    const failure = await failStepEarly(row, step, ctx, toStepError(err), resolved, startMs);
    return failure;
  }

  const maxAttempts = step.retry?.maxAttempts ?? 1;
  const timeoutMs = step.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  await patchStep(row.id, {
    status: "running",
    startedAt: startMs,
    finishedAt: null,
    durationMs: null,
    input: maskSecrets(resolved),
    maxAttempts,
    attempt: 0,
    output: null,
    error: null,
    nextRetryAt: null,
    logs: [],
  });
  ctx.steps[step.id] = { output: null, status: "running", attempts: 0, error: null };

  let attemptsMade = 0;
  let output: unknown;
  try {
    output = await runWithRetry({
      maxAttempts,
      policy: step.retry,
      signal: runSignal,
      fn: async (attempt) => {
        attemptsMade = attempt;
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = AbortSignal.any([runSignal, timeoutSignal]);
        const helpers: StepHelpers = {
          runId,
          stepId: step.id,
          attempt,
          signal,
          log: (level, message) => {
            logs.push({ ts: Date.now(), level, message, attempt });
            void flush();
          },
        };
        try {
          return await stepType.execute(ctx, config, helpers);
        } catch (err) {
          if (runSignal.aborted) throw new EngineError("CANCELLED", "Run was cancelled", { retryable: false });
          if (timeoutSignal.aborted) throw new EngineError("TIMEOUT", `Step exceeded its timeout of ${timeoutMs} ms`);
          throw err;
        }
      },
      onAttemptStart: async (attempt) => {
        ctx.steps[step.id] = { ...ctx.steps[step.id], status: "running", attempts: attempt };
        await flush({ status: "running", attempt, nextRetryAt: null });
      },
      onAttemptFailed: async (attempt, err, nextDelay) => {
        const e = toStepError(err);
        logs.push({ ts: Date.now(), level: "error", message: `Attempt ${attempt} failed: ${e.message}`, attempt });
        if (nextDelay !== null) {
          logs.push({ ts: Date.now(), level: "warn", message: `Retrying in ${nextDelay} ms`, attempt });
          ctx.steps[step.id] = { ...ctx.steps[step.id], status: "retrying", attempts: attempt, error: e };
        }
        await flush({
          status: nextDelay !== null ? "retrying" : "running",
          attempt,
          nextRetryAt: nextDelay !== null ? Date.now() + nextDelay : null,
        });
      },
    });
    // Defence in depth: never persist or hand downstream a non-plain value
    // (e.g. a null-prototype object from an expression) — Drizzle chokes on those.
    output = toPlainJson(output) ?? null;
    const size = jsonSize(output);
    if (size > MAX_OUTPUT_BYTES) {
      throw new EngineError("OUTPUT_TOO_LARGE", `Step output is ${size} bytes; the limit is ${MAX_OUTPUT_BYTES}`, {
        retryable: false,
      });
    }
  } catch (err) {
    await writeChain;
    const cancelled = runSignal.aborted || (err instanceof EngineError && err.code === "CANCELLED");
    if (cancelled) {
      const now = Date.now();
      await patchStep(row.id, {
        status: "skipped",
        skipReason: "cancelled",
        output: null,
        nextRetryAt: null,
        attempt: attemptsMade,
        finishedAt: now,
        durationMs: now - startMs,
        logs: [...logs],
      });
      ctx.steps[step.id] = { output: null, status: "skipped", attempts: attemptsMade, error: null };
      return { kind: "cancelled" };
    }
    return failStep(toStepError(err), attemptsMade, startMs);
  }

  // success
  await writeChain;
  const finished = Date.now();
  await patchStep(row.id, {
    status: "success",
    output,
    attempt: attemptsMade,
    error: null,
    nextRetryAt: null,
    finishedAt: finished,
    durationMs: finished - startMs,
    logs: [...logs],
  });
  ctx.steps[step.id] = { output, status: "success", attempts: attemptsMade, error: null };

  const decision = stepType.decide ? stepType.decide(config, output, step.name) : { flow: "continue" as const };
  if (decision.flow === "continue") return { kind: "success" };
  if (decision.flow === "skip_remaining") return { kind: "flow-skip", reason: decision.reason };
  return failStep({ code: decision.code, message: decision.reason }, attemptsMade, startMs, output);
}

/** Failure before the step started running (config/template errors). Persists the attempted input. */
async function failStepEarly(
  row: StepRunRow,
  step: StepDef,
  ctx: EngineContext,
  error: StepError,
  resolved: unknown,
  startMs: number,
): Promise<StepOutcome> {
  const onError: OnError = step.onError ?? "stop";
  const fallback = onError === "fallback" ? toPlainJson(step.fallbackOutput ?? null) : null;
  const now = Date.now();
  await patchStep(row.id, {
    status: "failed",
    error,
    output: fallback,
    attempt: 0,
    input: resolved === undefined ? null : maskSecrets(resolved),
    startedAt: startMs,
    finishedAt: now,
    durationMs: now - startMs,
    nextRetryAt: null,
  });
  ctx.steps[step.id] = { output: fallback, status: "failed", attempts: 0, error };
  return { kind: "failed", policy: onError, error };
}

/* ---------- run execution ---------- */

function seededContext(rows: StepRunRow[]): Record<string, StepCtx> {
  const seeded: Record<string, StepCtx> = {};
  for (const r of rows) {
    if (r.reused) {
      seeded[r.stepId] = { output: r.output ?? null, status: "success", attempts: r.attempt, error: null };
    }
  }
  return seeded;
}

export async function resolveOutput(map: Record<string, string>, ctx: EngineContext): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, template] of Object.entries(map)) {
    try {
      out[key] = toPlainJson(await resolveTemplates(template, ctx, "lenient")) ?? null;
    } catch {
      out[key] = null;
    }
  }
  return out;
}

/** Executes a queued run to completion. Persists every state change immediately. */
export async function executeRun(runId: string): Promise<void> {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run || run.status !== "queued") return;

  const def = run.workflowSnapshot.definition;
  const rows = await db.select().from(stepRuns).where(eq(stepRuns.runId, runId)).orderBy(asc(stepRuns.position));
  const rowByStep = new Map(rows.map((r) => [r.stepId, r]));

  const controller = new AbortController();
  activeRuns().set(runId, { controller });
  const startedMs = Date.now();
  const ctx = createContext({
    input: run.input,
    stepIds: def.steps.map((s) => s.id),
    run: {
      id: runId,
      startedAt: new Date(startedMs).toISOString(),
      workflowId: run.workflowId,
      trigger: run.trigger,
    },
    seeded: seededContext(rows),
  });

  let cancelled = false;
  let partial = false;
  let failure: RunError | null = null;
  let haltReason: string | null = null;

  try {
    await patchRun(runId, { status: "running", startedAt: startedMs, finishedAt: null, durationMs: null });

    // Cancelled while queued (e.g. dequeued by pump() but not yet executing):
    // skip everything up-front instead of running steps just to stop after the first.
    if (await isCancelRequested(runId)) {
      controller.abort();
      cancelled = true;
      haltReason = "cancelled";
    }

    for (const step of def.steps) {
      const row = rowByStep.get(step.id);
      if (!row) throw new EngineError("INTERNAL", `Missing step row for "${step.id}"`);
      if (row.reused) continue;

      if (haltReason !== null) {
        await skipStep(row, haltReason, ctx);
        continue;
      }
      if (controller.signal.aborted || (await isCancelRequested(runId))) {
        controller.abort();
        cancelled = true;
        await skipStep(row, "cancelled", ctx);
        haltReason = "cancelled";
        continue;
      }

      const outcome = await runStep(step, row, ctx, controller.signal, runId);
      switch (outcome.kind) {
        case "success":
        case "skipped":
          break;
        case "flow-skip":
          haltReason = outcome.reason;
          break;
        case "failed":
          if (outcome.policy === "stop") {
            failure = { code: outcome.error.code, message: outcome.error.message, stepId: step.id };
            haltReason = "previous step failed";
          } else {
            partial = true;
          }
          break;
        case "cancelled":
          cancelled = true;
          haltReason = "cancelled";
          break;
      }
    }

    const status: RunStatus = cancelled ? "cancelled" : failure ? "failed" : partial ? "partial" : "success";
    const output = status === "cancelled" ? null : await resolveOutput(def.output, ctx);
    const finished = Date.now();
    await patchRun(runId, {
      status,
      output,
      error: status === "failed" ? failure : null,
      finishedAt: finished,
      durationMs: finished - startedMs,
    });
  } catch (err) {
    await failRunUnexpectedly(runId, err);
  } finally {
    activeRuns().delete(runId);
  }
}

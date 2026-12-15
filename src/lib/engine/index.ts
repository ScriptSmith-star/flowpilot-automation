import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/db";
import { runs, stepRuns, workflows } from "@/db/schema";
import { validateRunInput } from "./context";
import { planResume } from "./resume-plan";
import { activeRuns, closeOpenRun, dequeueRun, enqueueRun, isCancelRequested } from "./runner";
import { EngineError, type Trigger, type WorkflowSnapshot } from "./types";

export { executeRun, enqueueRun, resolveOutput, maxConcurrentRuns, queuedRunIds } from "./runner";
export { planResume } from "./resume-plan";
export { EngineError } from "./types";
export { registerStep, getStepType, listStepTypes } from "./registry";
export { evaluateExpression, analyzeExpression, truthy } from "./expression";
export { parseTemplate, resolveTemplates } from "./template";
export { validateRunInput } from "./context";

type WorkflowRow = typeof workflows.$inferSelect;
type StepRunRow = typeof stepRuns.$inferSelect;

export function snapshotOf(row: WorkflowRow): WorkflowSnapshot {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    version: row.version,
    definition: row.definition,
  };
}

interface CreateRunArgs {
  snapshot: WorkflowSnapshot;
  rawInput: Record<string, unknown>;
  trigger: Trigger;
  rerunOfRunId: string | null;
  reuse?: { stepIds: Set<string>; rowsByStep: Map<string, StepRunRow> };
}

async function createRun(args: CreateRunArgs): Promise<{ runId: string }> {
  const { values, errors } = validateRunInput(args.snapshot.definition.inputs, args.rawInput);
  if (Object.keys(errors).length > 0) {
    throw new EngineError("INPUT_INVALID", "Run input is invalid", {
      retryable: false,
      details: { fieldErrors: errors },
    });
  }

  const runId = `run_${nanoid(10)}`;
  const now = Date.now();
  await db.insert(runs).values({
    id: runId,
    workflowId: args.snapshot.id,
    workflowName: args.snapshot.name,
    workflowVersion: args.snapshot.version,
    workflowSnapshot: args.snapshot,
    status: "queued",
    input: values,
    output: null,
    error: null,
    trigger: args.trigger,
    rerunOfRunId: args.rerunOfRunId,
    cancelRequested: false,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    createdAt: now,
  });

  // Every step gets a StepRun up-front so the UI shows the full pipeline immediately.
  const rows = args.snapshot.definition.steps.map((step, position) => {
    const original = args.reuse?.rowsByStep.get(step.id);
    const reused = Boolean(original && args.reuse?.stepIds.has(step.id));
    return {
      id: `step_${nanoid(10)}`,
      runId,
      stepId: step.id,
      position,
      name: step.name,
      type: step.type,
      status: reused ? ("success" as const) : ("pending" as const),
      reused,
      skipReason: null,
      attempt: reused && original ? original.attempt : 0,
      maxAttempts: step.retry?.maxAttempts ?? 1,
      input: reused && original ? original.input : null,
      output: reused && original ? original.output : null,
      error: null,
      logs: reused && original ? original.logs : [],
      nextRetryAt: null,
      startedAt: reused && original ? original.startedAt : null,
      finishedAt: reused && original ? original.finishedAt : null,
      durationMs: reused && original ? original.durationMs : null,
    };
  });
  await db.insert(stepRuns).values(rows);

  enqueueRun(runId);
  return { runId };
}

/** Starts a new run of a workflow. Throws INPUT_INVALID (422) with per-field messages. */
export async function startRun(
  workflowId: string,
  rawInput: Record<string, unknown>,
  opts: { trigger?: Trigger } = {},
): Promise<{ runId: string }> {
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, workflowId)).limit(1);
  if (!wf) throw new EngineError("NOT_FOUND", "Workflow not found", { retryable: false });
  return createRun({
    snapshot: snapshotOf(wf),
    rawInput,
    trigger: opts.trigger ?? "manual",
    rerunOfRunId: null,
  });
}

async function loadRun(runId: string) {
  const [run] = await db.select().from(runs).where(eq(runs.id, runId)).limit(1);
  if (!run) throw new EngineError("NOT_FOUND", "Run not found", { retryable: false });
  return run;
}

/** Re-runs a run with the same input (or an override). Uses the original snapshot unless useLatest. */
export async function rerunRun(
  runId: string,
  opts: { input?: Record<string, unknown>; useLatest?: boolean } = {},
): Promise<{ runId: string }> {
  const orig = await loadRun(runId);
  let snapshot = orig.workflowSnapshot;
  if (opts.useLatest) {
    const [wf] = await db.select().from(workflows).where(eq(workflows.id, orig.workflowId)).limit(1);
    if (!wf) throw new EngineError("CONFLICT", "The workflow was deleted; re-run with its original snapshot instead", { retryable: false });
    snapshot = snapshotOf(wf);
  }
  return createRun({
    snapshot,
    rawInput: opts.input ?? orig.input,
    trigger: "rerun",
    rerunOfRunId: orig.id,
  });
}

/** Resumes a failed/partial run: reuses successful outputs before the first failed step and executes the rest. */
export async function resumeRun(
  runId: string,
  opts: { input?: Record<string, unknown> } = {},
): Promise<{ runId: string; reused: string[]; execute: string[] }> {
  const orig = await loadRun(runId);
  if (orig.status !== "failed" && orig.status !== "partial") {
    throw new EngineError("CONFLICT", `Only failed or partial runs can be resumed (this run is ${orig.status})`, {
      retryable: false,
    });
  }
  const rows = await db
    .select()
    .from(stepRuns)
    .where(eq(stepRuns.runId, runId))
    .orderBy(asc(stepRuns.position));
  const plan = planResume(rows.map((r) => ({ stepId: r.stepId, position: r.position, status: r.status, reused: r.reused })));
  if (!plan.resumeFrom) {
    throw new EngineError("CONFLICT", "This run has no failed step to resume from", { retryable: false });
  }
  const result = await createRun({
    snapshot: orig.workflowSnapshot,
    rawInput: opts.input ?? orig.input,
    trigger: "resume",
    rerunOfRunId: orig.id,
    reuse: {
      stepIds: new Set(plan.reuse),
      rowsByStep: new Map(rows.map((r) => [r.stepId, r])),
    },
  });
  return { ...result, reused: plan.reuse, execute: plan.execute };
}

/** Cancels a queued or running run. Queued runs are cancelled immediately; running ones stop at the next checkpoint or interrupt the in-flight step. */
export async function cancelRun(runId: string): Promise<{ status: "cancelled" | "cancelling" }> {
  const run = await loadRun(runId);
  if (["success", "failed", "partial", "cancelled"].includes(run.status)) {
    throw new EngineError("CONFLICT", `Run already finished (${run.status})`, { retryable: false });
  }
  if (run.status === "queued" && dequeueRun(runId)) {
    const now = Date.now();
    await db
      .update(stepRuns)
      .set({ status: "skipped", skipReason: "cancelled", finishedAt: now, durationMs: 0 })
      .where(and(eq(stepRuns.runId, runId), eq(stepRuns.status, "pending")));
    await db
      .update(runs)
      .set({ status: "cancelled", cancelRequested: true, finishedAt: now, durationMs: 0, output: null, error: null })
      .where(eq(runs.id, runId));
    return { status: "cancelled" };
  }
  await db.update(runs).set({ cancelRequested: true }).where(eq(runs.id, runId));
  activeRuns().get(runId)?.controller.abort();
  return { status: "cancelling" };
}

export { isCancelRequested, closeOpenRun };


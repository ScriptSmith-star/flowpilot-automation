import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type {
  LogEntry,
  RunError,
  RunStatus,
  StepError,
  StepRunStatus,
  Trigger,
  WorkflowDefinition,
  WorkflowSnapshot,
} from "@/lib/engine/types";

export const workflows = sqliteTable("workflows", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  icon: text("icon").notNull().default("workflow"),
  version: integer("version").notNull().default(1),
  definition: text("definition", { mode: "json" }).notNull().$type<WorkflowDefinition>(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    workflowId: text("workflow_id").notNull(),
    workflowName: text("workflow_name").notNull(),
    workflowVersion: integer("workflow_version").notNull(),
    workflowSnapshot: text("workflow_snapshot", { mode: "json" }).notNull().$type<WorkflowSnapshot>(),
    status: text("status").notNull().$type<RunStatus>(),
    input: text("input", { mode: "json" }).notNull().$type<Record<string, unknown>>(),
    output: text("output", { mode: "json" }).$type<unknown>(),
    error: text("error", { mode: "json" }).$type<RunError | null>(),
    trigger: text("trigger").notNull().$type<Trigger>(),
    rerunOfRunId: text("rerun_of_run_id"),
    cancelRequested: integer("cancel_requested", { mode: "boolean" }).notNull().default(false),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    durationMs: integer("duration_ms"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("runs_workflow_created_idx").on(t.workflowId, t.createdAt),
    index("runs_status_idx").on(t.status),
    index("runs_created_idx").on(t.createdAt),
  ],
);

export const stepRuns = sqliteTable(
  "step_runs",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    stepId: text("step_id").notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().$type<StepRunStatus>(),
    reused: integer("reused", { mode: "boolean" }).notNull().default(false),
    skipReason: text("skip_reason"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(1),
    input: text("input", { mode: "json" }).$type<unknown>(),
    output: text("output", { mode: "json" }).$type<unknown>(),
    error: text("error", { mode: "json" }).$type<StepError | null>(),
    logs: text("logs", { mode: "json" }).notNull().$type<LogEntry[]>(),
    nextRetryAt: integer("next_retry_at"),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
    durationMs: integer("duration_ms"),
  },
  (t) => [index("step_runs_run_position_idx").on(t.runId, t.position)],
);

export const outbox = sqliteTable(
  "outbox",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    stepId: text("step_id").notNull(),
    channel: text("channel").notNull().$type<"email" | "slack">(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("outbox_created_idx").on(t.createdAt)],
);

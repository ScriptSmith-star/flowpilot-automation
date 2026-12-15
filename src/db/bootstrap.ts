import { client } from "./index";

// Idempotent schema bootstrap. Mirrors src/db/schema.ts so the app works
// zero-config (no migration step needed) in dev, tests and Docker.
const STATEMENTS = [
  "PRAGMA journal_mode = WAL",
  "PRAGMA busy_timeout = 5000",
  "PRAGMA foreign_keys = ON",
  `CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'workflow',
    version INTEGER NOT NULL DEFAULT 1,
    definition TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY NOT NULL,
    workflow_id TEXT NOT NULL,
    workflow_name TEXT NOT NULL,
    workflow_version INTEGER NOT NULL,
    workflow_snapshot TEXT NOT NULL,
    status TEXT NOT NULL,
    input TEXT NOT NULL,
    output TEXT,
    error TEXT,
    trigger TEXT NOT NULL,
    rerun_of_run_id TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    finished_at INTEGER,
    duration_ms INTEGER,
    created_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS runs_workflow_created_idx ON runs (workflow_id, created_at)",
  "CREATE INDEX IF NOT EXISTS runs_status_idx ON runs (status)",
  "CREATE INDEX IF NOT EXISTS runs_created_idx ON runs (created_at)",
  `CREATE TABLE IF NOT EXISTS step_runs (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    reused INTEGER NOT NULL DEFAULT 0,
    skip_reason TEXT,
    attempt INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    input TEXT,
    output TEXT,
    error TEXT,
    logs TEXT NOT NULL DEFAULT '[]',
    next_retry_at INTEGER,
    started_at INTEGER,
    finished_at INTEGER,
    duration_ms INTEGER
  )`,
  "CREATE INDEX IF NOT EXISTS step_runs_run_position_idx ON step_runs (run_id, position)",
  `CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    channel TEXT NOT NULL,
    "to" TEXT NOT NULL,
    subject TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS outbox_created_idx ON outbox (created_at)",
];

const g = globalThis as typeof globalThis & { __flowpilotSchemaReady?: Promise<void> };

/** Creates tables and indexes if missing. Safe to call many times. */
export function ensureSchema(): Promise<void> {
  if (!g.__flowpilotSchemaReady) {
    g.__flowpilotSchemaReady = (async () => {
      for (const sql of STATEMENTS) {
        await client.execute(sql);
      }
    })().catch((err: unknown) => {
      g.__flowpilotSchemaReady = undefined;
      throw err;
    });
  }
  return g.__flowpilotSchemaReady;
}

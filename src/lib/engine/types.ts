export const RUN_STATUSES = ["queued", "running", "success", "failed", "partial", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const STEP_STATUSES = ["pending", "running", "retrying", "success", "failed", "skipped"] as const;
export type StepRunStatus = (typeof STEP_STATUSES)[number];

export type Trigger = "manual" | "rerun" | "resume";

export const INPUT_TYPES = ["string", "number", "boolean", "select", "email", "url"] as const;
export type InputType = (typeof INPUT_TYPES)[number];

export interface InputField {
  name: string;
  label: string;
  type: InputType;
  required: boolean;
  default?: string | number | boolean | null;
  options?: string[];
  help?: string;
}

export interface SampleInput {
  label: string;
  input: Record<string, unknown>;
}

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  backoff: "fixed" | "exponential";
}

export type OnError = "stop" | "continue" | "fallback";

export interface StepDef {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  when?: string;
  retry?: RetryPolicy;
  timeoutMs?: number;
  onError?: OnError;
  fallbackOutput?: unknown;
}

export interface WorkflowDefinition {
  inputs: InputField[];
  samples?: SampleInput[];
  steps: StepDef[];
  output: Record<string, string>;
}

export interface WorkflowSnapshot {
  id: string;
  name: string;
  description: string;
  icon: string;
  version: number;
  definition: WorkflowDefinition;
}

export interface LogEntry {
  ts: number;
  level: "info" | "warn" | "error";
  message: string;
  attempt?: number;
}

export interface StepError {
  code: string;
  message: string;
  stack?: string;
}

export interface RunError {
  code: string;
  message: string;
  stepId?: string;
}

export interface StepCtx {
  output: unknown;
  status: StepRunStatus;
  attempts: number;
  error?: StepError | null;
}

export interface EngineContext {
  input: Record<string, unknown>;
  steps: Record<string, StepCtx>;
  run: {
    id: string;
    startedAt: string;
    workflowId: string;
    trigger: Trigger;
  };
}

/** Error with a stable machine-readable code. `retryable: false` skips retry policies. */
export class EngineError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: unknown;

  constructor(code: string, message: string, opts: { retryable?: boolean; details?: unknown } = {}) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.retryable = opts.retryable ?? true;
    this.details = opts.details;
  }
}

export function toStepError(err: unknown): StepError {
  if (err instanceof EngineError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof Error) {
    return { code: "INTERNAL", message: err.message || "Unexpected error", stack: err.stack };
  }
  return { code: "INTERNAL", message: String(err) };
}

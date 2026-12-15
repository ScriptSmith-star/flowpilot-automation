import type { z } from "zod";
import type { EngineContext } from "./types";

export interface StepHelpers {
  runId: string;
  stepId: string;
  attempt: number;
  signal: AbortSignal;
  log: (level: "info" | "warn" | "error", message: string) => void;
}

export type FlowDecision =
  | { flow: "continue" }
  | { flow: "skip_remaining"; reason: string }
  | { flow: "fail"; reason: string; code: string };

export interface StepTypeDef<TConfig> {
  type: string;
  label: string;
  icon: string;
  description: string;
  configSchema: z.ZodType<TConfig, z.ZodTypeDef, unknown>;
  execute(ctx: EngineContext, config: TConfig, helpers: StepHelpers): Promise<unknown>;
  /** Optional flow control applied after a successful execution (used by `condition`). */
  decide?(config: TConfig, output: unknown, stepName: string): FlowDecision;
}

type AnyStepType = StepTypeDef<unknown>;

const g = globalThis as typeof globalThis & { __flowpilotStepTypes?: Map<string, AnyStepType> };

function registry(): Map<string, AnyStepType> {
  if (!g.__flowpilotStepTypes) g.__flowpilotStepTypes = new Map();
  return g.__flowpilotStepTypes;
}

/** Registers a step type. Adding a new step = one file that calls registerStep + one import line. */
export function registerStep<TConfig>(def: StepTypeDef<TConfig>): void {
  registry().set(def.type, def as unknown as AnyStepType);
}

export function getStepType(type: string): AnyStepType | undefined {
  return registry().get(type);
}

export function listStepTypes(): AnyStepType[] {
  return [...registry().values()];
}

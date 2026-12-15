import { z } from "zod";
import "@/lib/engine/steps";
import { getStepType } from "@/lib/engine/registry";
import { analyzeExpression, type ReferenceScope } from "@/lib/engine/expression";
import { parseTemplate } from "@/lib/engine/template";
import { INPUT_TYPES } from "@/lib/engine/types";

export const MAX_STEPS = 30;
export const MAX_DEFINITION_BYTES = 200_000;

export interface ValidationIssue {
  path: string;
  message: string;
  severity: "error" | "warning";
}

export interface ValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

const INPUT_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const STEP_ID_RE = /^[a-z][a-zA-Z0-9_]*$/;

const inputFieldSchema = z.object({
  name: z.string().regex(INPUT_NAME_RE, "Use letters, digits and underscores; must not start with a digit"),
  label: z.string().min(1, "Label is required").max(120),
  type: z.enum(INPUT_TYPES),
  required: z.boolean().default(false),
  default: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  options: z.array(z.string().min(1)).optional(),
  help: z.string().max(400).optional(),
});

const retrySchema = z.object({
  maxAttempts: z.number().int().min(1).max(5),
  backoffMs: z.number().int().min(0).max(30000),
  backoff: z.enum(["fixed", "exponential"]),
});

const stepSchema = z.object({
  id: z.string().regex(STEP_ID_RE, "Step id must be a lowerCamel slug starting with a letter"),
  name: z.string().min(1, "Name is required").max(120),
  type: z.string().min(1, "Step type is required"),
  config: z.record(z.string(), z.any()).default({}),
  when: z.string().max(5000).optional(),
  retry: retrySchema.optional(),
  timeoutMs: z.number().int().min(100).max(60000).optional(),
  onError: z.enum(["stop", "continue", "fallback"]).optional(),
  fallbackOutput: z.any().optional(),
});

export const workflowDefinitionSchema = z.object({
  inputs: z.array(inputFieldSchema),
  samples: z.array(z.object({ label: z.string().min(1), input: z.record(z.string(), z.any()) })).optional(),
  steps: z.array(stepSchema).min(1, "At least one step is required").max(MAX_STEPS, `At most ${MAX_STEPS} steps`),
  output: z.record(z.string(), z.string()).default({}),
});

export const workflowMetaSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  description: z.string().max(500).default(""),
  icon: z.string().max(40).default("workflow"),
});

function pathToString(path: (string | number)[]): string {
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += out ? `.${seg}` : seg;
  }
  return out;
}

function valueAt(root: unknown, path: (string | number)[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

export function checkUrl(path: string, url: string, issues: ValidationIssue[]): void {
  if (url.startsWith("internal:")) {
    if (!url.startsWith("internal:/api/demo/")) {
      issues.push({ path, severity: "error", message: 'internal: URLs may only point to /api/demo/… endpoints' });
    }
    return;
  }
  if (url.includes("{{")) return;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      issues.push({ path, severity: "error", message: "URL must use http or https" });
    }
  } catch {
    issues.push({ path, severity: "error", message: "Invalid URL" });
  }
}

/** Full semantic validation of a workflow definition: schema, step types, expressions, references. */
export function validateDefinition(input: unknown): ValidationResult {
  const issues: ValidationIssue[] = [];
  const size = Buffer.byteLength(JSON.stringify(input ?? null), "utf8");
  if (size > MAX_DEFINITION_BYTES) {
    issues.push({ path: "", severity: "error", message: `Definition is ${size} bytes; the limit is ${MAX_DEFINITION_BYTES}` });
    return { valid: false, issues };
  }

  const parsed = workflowDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({ path: pathToString(issue.path), severity: "error", message: issue.message });
    }
    return { valid: false, issues };
  }
  const def = parsed.data;

  // inputs
  const inputNames: string[] = [];
  def.inputs.forEach((f, i) => {
    const base = `inputs[${i}]`;
    if (inputNames.includes(f.name)) {
      issues.push({ path: `${base}.name`, severity: "error", message: `Duplicate input name "${f.name}"` });
    }
    inputNames.push(f.name);
    if (f.type === "select" && (!f.options || f.options.length === 0)) {
      issues.push({ path: `${base}.options`, severity: "error", message: "Select inputs need at least one option" });
    }
    if (f.default !== undefined && f.default !== null) {
      const d = f.default;
      const okType =
        f.type === "number" ? typeof d === "number" : f.type === "boolean" ? typeof d === "boolean" : typeof d === "string";
      if (!okType) {
        issues.push({ path: `${base}.default`, severity: "error", message: `Default must be a ${f.type === "number" ? "number" : f.type === "boolean" ? "boolean" : "string"}` });
      } else if (f.type === "select" && !(f.options ?? []).includes(String(d))) {
        issues.push({ path: `${base}.default`, severity: "error", message: "Default must be one of the options" });
      }
    }
  });

  // step ids
  const stepIds = def.steps.map((s) => s.id);
  def.steps.forEach((s, i) => {
    if (stepIds.indexOf(s.id) !== i) {
      issues.push({ path: `steps[${i}].id`, severity: "error", message: `Duplicate step id "${s.id}"` });
    }
  });

  const checkExpression = (path: string, expr: string, scope: ReferenceScope) => {
    for (const problem of analyzeExpression(expr, scope)) {
      const at = problem.position !== undefined ? ` (position ${problem.position})` : "";
      issues.push({ path, severity: "error", message: `${problem.message}${problem.kind === "syntax" ? at : ""}` });
    }
  };

  const walkTemplates = (value: unknown, path: string, scope: ReferenceScope) => {
    if (typeof value === "string") {
      if (!value.includes("{{")) return;
      try {
        for (const seg of parseTemplate(value)) {
          if (seg.kind === "expr") checkExpression(path, seg.expr, scope);
        }
      } catch (err) {
        issues.push({ path, severity: "error", message: err instanceof Error ? err.message : "Invalid template" });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walkTemplates(v, `${path}[${i}]`, scope));
      return;
    }
    if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        walkTemplates(v, `${path}.${k}`, scope);
      }
    }
  };

  def.steps.forEach((step, i) => {
    const base = `steps[${i}]`;
    const stepType = getStepType(step.type);
    const allowed = stepIds.slice(0, i);
    const scope: ReferenceScope = { inputNames, allStepIds: stepIds, allowedStepIds: allowed };

    if (!stepType) {
      issues.push({ path: `${base}.type`, severity: "error", message: `Unknown step type "${step.type}"` });
    } else {
      const result = stepType.configSchema.safeParse(step.config);
      if (!result.success) {
        for (const issue of result.error.issues) {
          const at = valueAt(step.config, issue.path);
          if (typeof at === "string" && at.includes("{{")) continue; // templated values are checked at run time
          const suffix = issue.path.length ? `.${pathToString(issue.path)}` : "";
          issues.push({ path: `${base}.config${suffix}`, severity: "error", message: issue.message });
        }
      }
    }

    if (step.onError === "fallback" && step.fallbackOutput === undefined) {
      issues.push({ path: `${base}.fallbackOutput`, severity: "error", message: 'fallbackOutput is required when onError is "fallback"' });
    }
    if (step.retry && step.retry.maxAttempts === 1) {
      issues.push({ path: `${base}.retry`, severity: "warning", message: "maxAttempts 1 means no retries; backoff has no effect" });
    }

    if (step.type === "http_request" && typeof step.config.url === "string") {
      checkUrl(`${base}.config.url`, step.config.url, issues);
    }
    if ((step.type === "transform" || step.type === "condition") && typeof step.config.expression === "string") {
      checkExpression(`${base}.config.expression`, step.config.expression, scope);
    }
    if (step.when) checkExpression(`${base}.when`, step.when, scope);
    walkTemplates(step.config, `${base}.config`, scope);
  });

  const outputScope: ReferenceScope = { inputNames, allStepIds: stepIds, allowedStepIds: stepIds };
  for (const [key, template] of Object.entries(def.output)) {
    walkTemplates(template, `output.${key}`, outputScope);
  }

  // samples should satisfy the inputs
  (def.samples ?? []).forEach((sample, i) => {
    for (const f of def.inputs) {
      if (f.required && sample.input[f.name] === undefined && f.default === undefined) {
        issues.push({ path: `samples[${i}].input.${f.name}`, severity: "warning", message: `Sample misses required input "${f.name}"` });
      }
    }
  });

  return { valid: !issues.some((i) => i.severity === "error"), issues };
}

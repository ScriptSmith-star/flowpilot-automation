import jsonata from "jsonata";
import { toPlainJson } from "./context";
import { EngineError } from "./types";

export const MAX_EXPRESSION_LENGTH = 5000;
export const EXPRESSION_TIMEOUT_MS = 5000;

type CompiledExpression = ReturnType<typeof jsonata>;

/** Compiles a JSONata expression; syntax errors become EngineError with the source position. */
export function compileExpression(expr: string): CompiledExpression {
  if (expr.length > MAX_EXPRESSION_LENGTH) {
    throw new EngineError(
      "EXPRESSION_TOO_LONG",
      `Expression is ${expr.length} characters; the limit is ${MAX_EXPRESSION_LENGTH}`,
      { retryable: false },
    );
  }
  try {
    return jsonata(expr);
  } catch (err) {
    throw syntaxError(err);
  }
}

export function syntaxError(err: unknown): EngineError {
  const e = err as { message?: string; position?: number };
  const position = typeof e.position === "number" ? e.position : undefined;
  const message = position !== undefined ? `${e.message ?? "Syntax error"} (at position ${position})` : (e.message ?? "Syntax error");
  return new EngineError("EXPRESSION_SYNTAX", message, { retryable: false, details: { position } });
}

/** Evaluates a JSONata expression (async in jsonata v2) with a 5 s guard. */
export async function evaluateExpression(
  expr: string,
  data: unknown,
  bindings?: Record<string, unknown>,
): Promise<unknown> {
  const compiled = compileExpression(expr);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new EngineError("EXPRESSION_TIMEOUT", `Expression timed out after ${EXPRESSION_TIMEOUT_MS} ms`, { retryable: false })),
      EXPRESSION_TIMEOUT_MS,
    );
  });
  try {
    // JSONata hands back null-prototype objects; normalise once here so every
    // consumer (templates, transform/condition steps, persistence) sees plain data.
    return toPlainJson(await Promise.race([compiled.evaluate(data, bindings), timeout]));
  } catch (err) {
    if (err instanceof EngineError) throw err;
    throw syntaxError(err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** JSONata-compatible truthiness used for `when` guards and condition steps. */
export function truthy(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.some(truthy);
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

export interface ExpressionIssue {
  kind: "syntax" | "unknown-input" | "unknown-step" | "forward-step";
  message: string;
  position?: number;
  ref?: string;
}

export interface ReferenceScope {
  inputNames: string[];
  /** Step ids that exist anywhere in the workflow. */
  allStepIds: string[];
  /** Step ids that are allowed to be referenced from this location (before the current step). */
  allowedStepIds: string[];
}

type AstNode = { type?: string; value?: unknown; steps?: unknown[]; position?: number; [k: string]: unknown };

/** Parses an expression and reports syntax errors plus unknown/forward references. Best-effort for nested contexts. */
export function analyzeExpression(expr: string, scope: ReferenceScope): ExpressionIssue[] {
  const issues: ExpressionIssue[] = [];
  let ast: AstNode;
  try {
    if (expr.length > MAX_EXPRESSION_LENGTH) {
      return [{ kind: "syntax", message: `Expression is longer than ${MAX_EXPRESSION_LENGTH} characters` }];
    }
    ast = jsonata(expr).ast() as AstNode;
  } catch (err) {
    const e = err as { message?: string; position?: number };
    return [{ kind: "syntax", message: e.message ?? "Syntax error", position: e.position }];
  }

  const checkStep = (name: string, position?: number) => {
    if (!scope.allStepIds.includes(name)) {
      issues.push({ kind: "unknown-step", message: `Unknown step "${name}"`, ref: name, position });
    } else if (!scope.allowedStepIds.includes(name)) {
      issues.push({
        kind: "forward-step",
        message: `Step "${name}" is not available here (it runs later or is the current step)`,
        ref: name,
        position,
      });
    }
  };
  const checkInput = (name: string, position?: number) => {
    if (!scope.inputNames.includes(name)) {
      issues.push({ kind: "unknown-input", message: `Unknown input "${name}"`, ref: name, position });
    }
  };

  const walk = (node: unknown, nested: boolean): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, nested);
      return;
    }
    const n = node as AstNode;
    if (n.type === "path" && Array.isArray(n.steps) && n.steps.length > 0) {
      const head = n.steps[0] as AstNode;
      const second = n.steps[1] as AstNode | undefined;
      const headIsVar = head?.type === "variable";
      const headIsName = head?.type === "name";
      const secondName = second?.type === "name" && typeof second.value === "string" ? second.value : undefined;
      if (headIsVar && head.value === "input" && secondName) checkInput(secondName, n.position);
      if (headIsVar && head.value === "steps" && secondName) checkStep(secondName, n.position);
      if (headIsName && !nested && head.value === "input" && secondName) checkInput(secondName, n.position);
      if (headIsName && !nested && head.value === "steps" && secondName) checkStep(secondName, n.position);
      // Anything after the first step may be evaluated against a different context item.
      for (let i = 0; i < n.steps.length; i++) {
        if (i === 0 && (headIsName || headIsVar)) continue;
        walk(n.steps[i], true);
      }
      return;
    }
    for (const [key, value] of Object.entries(n)) {
      if (key === "position" || key === "token") continue;
      walk(value, nested || key === "predicate" || key === "stages");
    }
  };

  walk(ast, false);
  return issues;
}

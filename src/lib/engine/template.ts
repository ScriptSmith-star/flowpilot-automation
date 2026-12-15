import { evaluateExpression } from "./expression";
import { contextBindings } from "./context";
import { EngineError, type EngineContext } from "./types";

/**
 * Template syntax: {{ <jsonata> }}
 * - exactly one template in a string  -> raw typed value
 * - mixed text + templates            -> interpolated string
 * - strict mode: undefined -> UNKNOWN_REFERENCE error (step errors)
 * - lenient mode: undefined -> null (workflow output mapping)
 */
export type ResolveMode = "strict" | "lenient";

export type Segment = { kind: "text"; value: string } | { kind: "expr"; expr: string; start: number };

export function hasTemplate(src: string): boolean {
  return src.includes("{{");
}

/** Returns index of the `}}` that closes a template, honouring quotes and object-literal braces. */
function findTemplateEnd(src: string, from: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (quote) {
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") {
      depth++;
      continue;
    }
    if (c === "}") {
      if (depth === 0 && src[j + 1] === "}") return j;
      if (depth > 0) depth--;
    }
  }
  return -1;
}

export function parseTemplate(src: string): Segment[] {
  const out: Segment[] = [];
  let textStart = 0;
  let i = 0;
  while (i < src.length) {
    if (src[i] === "{" && src[i + 1] === "{") {
      if (i > textStart) out.push({ kind: "text", value: src.slice(textStart, i) });
      const exprStart = i + 2;
      const end = findTemplateEnd(src, exprStart);
      if (end < 0) {
        throw new EngineError("TEMPLATE_SYNTAX", `Unclosed template "{{" at position ${i}`, { retryable: false });
      }
      out.push({ kind: "expr", expr: src.slice(exprStart, end).trim(), start: i });
      i = end + 2;
      textStart = i;
      continue;
    }
    i++;
  }
  if (textStart < src.length) out.push({ kind: "text", value: src.slice(textStart) });
  return out;
}

export function stringifyForTemplate(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

async function evaluateTemplate(expr: string, ctx: EngineContext, mode: ResolveMode): Promise<unknown> {
  const value = await evaluateExpression(expr, ctx, contextBindings(ctx));
  if (value === undefined) {
    if (mode === "strict") {
      throw new EngineError("UNKNOWN_REFERENCE", `Unknown reference: ${expr}`, { retryable: false });
    }
    return null;
  }
  return value;
}

async function resolveString(src: string, ctx: EngineContext, mode: ResolveMode): Promise<unknown> {
  if (!hasTemplate(src)) return src;
  const segments = parseTemplate(src);
  if (segments.length === 1 && segments[0].kind === "expr") {
    return evaluateTemplate(segments[0].expr, ctx, mode);
  }
  let out = "";
  for (const seg of segments) {
    if (seg.kind === "text") {
      out += seg.value;
    } else {
      out += stringifyForTemplate(await evaluateTemplate(seg.expr, ctx, mode));
    }
  }
  return out;
}

/** Recursively resolves templates inside strings, arrays and objects. */
export async function resolveTemplates(value: unknown, ctx: EngineContext, mode: ResolveMode): Promise<unknown> {
  if (typeof value === "string") return resolveString(value, ctx, mode);
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveTemplates(item, ctx, mode));
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = await resolveTemplates(v, ctx, mode);
    }
    return out;
  }
  return value;
}

/** Evaluates a bare expression (not wrapped in {{ }}) in strict mode, e.g. a `when` guard. */
export async function evaluateStrict(expr: string, ctx: EngineContext): Promise<unknown> {
  return evaluateTemplate(expr, ctx, "strict");
}

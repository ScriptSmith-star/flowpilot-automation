import type { InputField } from "./types";
import type { EngineContext, StepCtx } from "./types";

export function createContext(args: {
  input: Record<string, unknown>;
  stepIds: string[];
  run: EngineContext["run"];
  seeded?: Record<string, StepCtx>;
}): EngineContext {
  const steps: Record<string, StepCtx> = {};
  for (const id of args.stepIds) {
    steps[id] = args.seeded?.[id] ?? { output: null, status: "pending", attempts: 0, error: null };
  }
  return { input: args.input, steps, run: args.run };
}

/** `$input`, `$steps`, `$run` bindings (same objects as the context). */
export function contextBindings(ctx: EngineContext): Record<string, unknown> {
  return { input: ctx.input, steps: ctx.steps, run: ctx.run };
}

export interface InputValidation {
  values: Record<string, unknown>;
  errors: Record<string, string>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmptyValue(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "");
}

/** Validates and type-coerces run inputs. Missing optional inputs become null. */
export function validateRunInput(fields: InputField[], raw: Record<string, unknown> | null | undefined): InputValidation {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  const source = raw ?? {};

  for (const field of fields) {
    const label = field.label || field.name;
    let v: unknown = source[field.name];
    if (isEmptyValue(v)) {
      if (field.default !== undefined && field.default !== null) {
        v = field.default;
      } else {
        if (field.required) errors[field.name] = `${label} is required`;
        values[field.name] = null;
        continue;
      }
    }

    switch (field.type) {
      case "string": {
        values[field.name] = typeof v === "string" ? v.trim() : String(v);
        break;
      }
      case "number": {
        const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.trim()) : NaN;
        if (!Number.isFinite(n)) {
          errors[field.name] = `${label} must be a number`;
          values[field.name] = null;
        } else {
          values[field.name] = n;
        }
        break;
      }
      case "boolean": {
        const s = typeof v === "string" ? v.trim().toLowerCase() : v;
        if (s === true || s === "true" || s === "1" || s === 1) values[field.name] = true;
        else if (s === false || s === "false" || s === "0" || s === 0) values[field.name] = false;
        else {
          errors[field.name] = `${label} must be true or false`;
          values[field.name] = null;
        }
        break;
      }
      case "select": {
        const s = String(v);
        const options = field.options ?? [];
        if (!options.includes(s)) {
          errors[field.name] = `${label} must be one of: ${options.join(", ")}`;
          values[field.name] = null;
        } else {
          values[field.name] = s;
        }
        break;
      }
      case "email": {
        const s = String(v).trim();
        if (!EMAIL_RE.test(s)) {
          errors[field.name] = `${label} must be a valid email address`;
          values[field.name] = null;
        } else {
          values[field.name] = s;
        }
        break;
      }
      case "url": {
        const s = String(v).trim();
        let ok = false;
        try {
          const u = new URL(s);
          ok = u.protocol === "http:" || u.protocol === "https:";
        } catch {
          ok = false;
        }
        if (!ok) {
          errors[field.name] = `${label} must be a valid http(s) URL`;
          values[field.name] = null;
        } else {
          values[field.name] = s;
        }
        break;
      }
    }
  }
  return { values, errors };
}

const SECRET_KEY_RE = /^(authorization|cookie|x-api-key)$/i;
const TOKEN_KEY_RE = /token|secret/i;
export const MASK = "••••";

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key) || TOKEN_KEY_RE.test(key);
}

/** Deep-copies a value replacing secret-looking keys with a mask. Used before persisting or showing data. */
export function maskSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v)) as unknown as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) && v !== null && v !== undefined && v !== "" ? MASK : maskSecrets(v);
    }
    return out as T;
  }
  return value;
}

export function jsonSize(value: unknown): number {
  const json = JSON.stringify(value ?? null);
  return Buffer.byteLength(json ?? "null", "utf8");
}

/**
 * Deep-copies a value into plain JSON-shaped data (normal prototypes, no
 * functions/undefined/cycles). This is load-bearing: JSONata returns
 * null-prototype objects, and passing those straight to Drizzle crashes in
 * its entity-type check (`Object.getPrototypeOf(v).constructor` on a null
 * prototype). Normalising at the engine boundary keeps every persisted or
 * returned value a boring plain object.
 */
export function toPlainJson(value: unknown): unknown {
  // Top-level undefined stays undefined: template resolution relies on it to
  // distinguish "unknown reference" (strict error) from an explicit null.
  // Nested undefined values are dropped by the JSON round-trip below.
  if (value === undefined) return undefined;
  if (value === null) return null;
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    // Circular structures / BigInts: rebuild by hand instead of throwing.
    const seen = new WeakMap<object, unknown>();
    const rebuild = (v: unknown): unknown => {
      if (v === null || v === undefined) return null;
      if (typeof v === "bigint") return v.toString();
      if (typeof v === "function" || typeof v === "symbol") return null;
      if (typeof v !== "object") return v;
      if (v instanceof Date) return v.toISOString();
      const hit = seen.get(v);
      if (hit !== undefined) return hit;
      if (Array.isArray(v)) {
        const out: unknown[] = [];
        seen.set(v, out);
        for (const item of v) out.push(rebuild(item));
        return out;
      }
      const out: Record<string, unknown> = {};
      seen.set(v, out);
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) out[k] = rebuild(item);
      return out;
    };
    return rebuild(value);
  }
}

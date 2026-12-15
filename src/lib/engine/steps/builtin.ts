import { nanoid } from "nanoid";
import { z } from "zod";
import { db } from "@/db";
import { outbox } from "@/db/schema";
import { contextBindings, maskSecrets } from "../context";
import { evaluateExpression, truthy } from "../expression";
import { registerStep } from "../registry";
import { sleep } from "../retry";
import { safeFetch } from "../ssrf";
import { EngineError } from "../types";

/* ---------- helpers ---------- */

function displayUrl(url: string): string {
  return url.replace(/([?&][^=&]*(token|key|secret|password|auth)[^=&]*=)[^&]*/gi, "$1••••");
}

function toHeaderRecord(headers: Record<string, string | number | boolean> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) out[k] = String(v);
  return out;
}

function parseBody(text: string, contentType: string, mode: "auto" | "json" | "text"): unknown {
  if (mode === "text") return text;
  if (mode === "json" || (mode === "auto" && contentType.includes("json"))) {
    if (text.trim() === "") return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      if (mode === "json") throw new EngineError("INVALID_JSON", "Response body is not valid JSON");
      return text;
    }
  }
  return text;
}

/* ---------- http_request ---------- */

const httpConfig = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
  url: z.string().min(1).max(2000),
  headers: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  body: z.any().optional(),
  parse: z.enum(["auto", "json", "text"]).default("auto"),
});

registerStep({
  type: "http_request",
  label: "HTTP request",
  icon: "globe",
  description: "Call an HTTP(S) endpoint. Non-2xx responses fail with HTTP_<status>.",
  configSchema: httpConfig,
  async execute(_ctx, config, { signal, log }) {
    const headers = toHeaderRecord(config.headers);
    let body: string | undefined;
    if (config.body !== undefined && config.body !== null && config.method !== "GET") {
      if (typeof config.body === "string") {
        body = config.body;
      } else {
        body = JSON.stringify(config.body);
        const hasType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
        if (!hasType) headers["content-type"] = "application/json";
      }
    }
    log("info", `${config.method} ${displayUrl(config.url)}`);
    const res = await safeFetch(config.url, { method: config.method, headers, body, signal });
    if (res.status < 200 || res.status > 299) {
      const statusText = res.statusText ? ` ${res.statusText}` : "";
      throw new EngineError(`HTTP_${res.status}`, `HTTP ${res.status}${statusText}: ${res.text.slice(0, 200)}`);
    }
    log("info", `Received HTTP ${res.status}`);
    return {
      status: res.status,
      headers: maskSecrets(res.headers),
      data: parseBody(res.text, res.headers["content-type"] ?? "", config.parse),
    };
  },
});

/* ---------- transform ---------- */

registerStep({
  type: "transform",
  label: "Transform",
  icon: "wand",
  description: "Reshape data with a JSONata expression. Its result becomes the step output.",
  configSchema: z.object({ expression: z.string().min(1).max(5000) }),
  async execute(ctx, config) {
    const result = await evaluateExpression(config.expression, ctx, contextBindings(ctx));
    return result === undefined ? null : result;
  },
});

/* ---------- condition ---------- */

registerStep({
  type: "condition",
  label: "Condition",
  icon: "git-branch",
  description: "Evaluate a JSONata boolean. When false, onFalse decides what happens next.",
  configSchema: z.object({
    expression: z.string().min(1).max(5000),
    onFalse: z.enum(["skip_remaining", "continue", "fail"]).default("continue"),
  }),
  async execute(ctx, config) {
    const value = await evaluateExpression(config.expression, ctx, contextBindings(ctx));
    return { result: truthy(value) };
  },
  decide(config, output, stepName) {
    const result = (output as { result?: boolean } | null)?.result === true;
    if (result) return { flow: "continue" };
    if (config.onFalse === "skip_remaining") {
      return { flow: "skip_remaining", reason: `condition '${stepName}' was false` };
    }
    if (config.onFalse === "fail") {
      return { flow: "fail", code: "CONDITION_FALSE", reason: `Condition '${stepName}' evaluated to false` };
    }
    return { flow: "continue" };
  },
});

/* ---------- delay ---------- */

registerStep({
  type: "delay",
  label: "Delay",
  icon: "timer",
  description: "Wait for a fixed time (max 10 s). Cancelling the run interrupts the wait.",
  configSchema: z.object({ ms: z.number().int().min(0).max(10000) }),
  async execute(_ctx, config, { signal }) {
    await sleep(config.ms, signal);
    return { waitedMs: config.ms };
  },
});

/* ---------- notify (simulated outbox) ---------- */

registerStep({
  type: "notify",
  label: "Notify (simulated)",
  icon: "mail",
  description: "Writes a message to the Outbox. Delivery is simulated — no real messages are sent.",
  configSchema: z.object({
    channel: z.enum(["email", "slack"]).default("email"),
    to: z.string().min(1).max(300),
    subject: z.string().min(1).max(300),
    body: z.string().max(20000),
  }),
  async execute(_ctx, config, { runId, stepId }) {
    const messageId = `msg_${nanoid(10)}`;
    await db.insert(outbox).values({
      id: messageId,
      runId,
      stepId,
      channel: config.channel,
      to: config.to,
      subject: config.subject,
      body: config.body,
      createdAt: Date.now(),
    });
    return { messageId, to: config.to, simulated: true };
  },
});

/* ---------- log ---------- */

registerStep({
  type: "log",
  label: "Log message",
  icon: "scroll-text",
  description: "Writes a message into the step log and the run activity log.",
  configSchema: z.object({
    message: z.string().min(1).max(2000),
    level: z.enum(["info", "warn", "error"]).default("info"),
  }),
  async execute(_ctx, config, { log }) {
    log(config.level, config.message);
    return { message: config.message };
  },
});

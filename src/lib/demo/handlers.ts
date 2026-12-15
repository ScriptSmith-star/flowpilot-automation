import { nanoid } from "nanoid";

// Built-in demo endpoints used by seed workflows. Logic lives here so tests can reuse it.

const USD_TABLE: Record<string, number> = {
  USD: 1, EUR: 0.92, GBP: 0.79, JPY: 151.2, IRR: 42100, CAD: 1.36, AUD: 1.52, CHF: 0.88, CNY: 7.24,
  INR: 83.4, SEK: 10.45, NOK: 10.6, DKK: 6.87, PLN: 3.98, TRY: 32.1, BRL: 5.0, MXN: 17.1, KRW: 1335,
  SGD: 1.34, AED: 3.67, ZAR: 18.6,
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

const flakyCounters = (): Map<string, number> => {
  const g = globalThis as typeof globalThis & { __flowpilotFlaky?: Map<string, number> };
  if (!g.__flowpilotFlaky) g.__flowpilotFlaky = new Map();
  return g.__flowpilotFlaky;
};

/** Deterministic tiny jitter (±0.05%) seeded by the UTC date and currency code. */
function jitter(seed: string): number {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 1 + ((h % 1000) - 500) / 1_000_000;
}

function utcDateSeed(now: Date): { day: string; midnight: Date } {
  const day = now.toISOString().slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  return { day, midnight };
}

export function ratesFor(base: string, now: Date = new Date()): Record<string, number> | null {
  const baseRate = USD_TABLE[base];
  if (baseRate === undefined) return null;
  const { day } = utcDateSeed(now);
  const out: Record<string, number> = {};
  for (const [code, usd] of Object.entries(USD_TABLE)) {
    const raw = (usd / baseRate) * jitter(`${day}:${code}`);
    out[code] = Number(raw.toFixed(code === "IRR" ? 2 : 4));
  }
  return out;
}

export async function handleDemoRequest(req: Request, segments: string[]): Promise<Response> {
  const url = new URL(req.url);
  const endpoint = segments.join("/");

  switch (endpoint) {
    case "ok": {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      return json({ ok: true, ts: Date.now() });
    }
    case "flaky": {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const key = url.searchParams.get("key") ?? "default";
      const failTimes = Math.min(Math.max(Number(url.searchParams.get("failTimes") ?? 0) || 0, 0), 100);
      const counters = flakyCounters();
      const call = (counters.get(key) ?? 0) + 1;
      counters.set(key, call);
      if (call <= failTimes) return json({ error: "temporarily unavailable", call }, 503);
      return json({ ok: true, calls: call });
    }
    case "always-fail": {
      return json({ error: "simulated permanent failure" }, 500);
    }
    case "profile": {
      // Deterministic stand-in for an enrichment API (keeps the lead workflow
      // fully offline). Seed chosen by the `seed` query param, like the real thing.
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const seed = url.searchParams.get("seed") ?? "demo";
      let h = 0;
      for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      const cities = [
        ["Seattle", "United States"],
        ["Austin", "United States"],
        ["Berlin", "Germany"],
        ["Toronto", "Canada"],
        ["Amsterdam", "Netherlands"],
        ["London", "United Kingdom"],
      ] as const;
      const [city, country] = cities[h % cities.length];
      return json({ seed, results: [{ location: { city, country } }] });
    }
    case "echo": {
      if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
      const body: unknown = await req.json().catch(() => null);
      return json({ id: `echo_${nanoid(10)}`, receivedAt: new Date().toISOString(), body });
    }
    case "slow": {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const ms = Math.min(Math.max(Number(url.searchParams.get("ms") ?? 3000) || 0, 0), 10000);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return json({ ok: true, waitedMs: ms });
    }
    case "rates": {
      if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
      const base = (url.searchParams.get("base") ?? "USD").toUpperCase();
      const rates = ratesFor(base);
      if (!rates) return json({ result: "error", "error-type": "unsupported-code" }, 404);
      const { midnight } = utcDateSeed(new Date());
      return json({
        result: "success",
        provider: "FlowPilot demo rates (offline)",
        base_code: base,
        time_last_update_utc: midnight.toUTCString(),
        rates,
      });
    }
    default:
      return json({ error: "not found" }, 404);
  }
}

import dns from "node:dns/promises";
import net from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { EngineError } from "./types";

export const MAX_RESPONSE_BYTES = 1_000_000;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const INTERNAL_PREFIX = "internal:";
const INTERNAL_ALLOWED = "/api/demo/";

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

export function isBlockedIPv4(ip: string): boolean {
  const p = ipv4Parts(ip);
  if (!p) return true;
  const [a, b] = p;
  return (
    a === 0 || // 0.0.0.0/8 incl. unspecified
    a === 10 || // private
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local (incl. cloud metadata)
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    a >= 224 // multicast / reserved
  );
}

/** Expands an IPv6 literal (with optional embedded IPv4 tail) into eight 16-bit groups. */
function expandIPv6(input: string): number[] | null {
  let s = input.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4Parts(tail);
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const groups = [...head, ...Array<string>(Math.max(missing, 0)).fill("0"), ...rest].map((h) => parseInt(h, 16));
  if (groups.length !== 8 || groups.some((x) => Number.isNaN(x) || x < 0 || x > 0xffff)) return null;
  return groups;
}

export function isBlockedIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    // IPv4-mapped (::ffff:a.b.c.d) -> judge the embedded IPv4 address
    return isBlockedIPv4(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g.slice(0, 6).every((x) => x === 0)) return true; // ::/96 incl. ::1 and ::
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

export function isBlockedAddress(address: string): boolean {
  if (net.isIPv4(address)) return isBlockedIPv4(address);
  if (net.isIPv6(address)) return isBlockedIPv6(address);
  return true;
}

function blocked(message: string): EngineError {
  return new EngineError("SSRF_BLOCKED", message, { retryable: false });
}

export interface OutboundTarget {
  url: URL;
  internal: boolean;
  /** Validated IP the connection is pinned to (undefined for internal:/api/demo rewrites). */
  address?: string;
}

export function internalBaseUrl(): string {
  const base = process.env.INTERNAL_BASE_URL?.trim();
  if (base) return base.replace(/\/+$/, "");
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}

/** Rewrites `internal:/api/demo/...` to the local server. Any other internal: path is rejected. */
export function resolveInternalUrl(raw: string): URL {
  const rest = raw.slice(INTERNAL_PREFIX.length);
  if (!rest.startsWith(INTERNAL_ALLOWED)) {
    throw blocked(`Only internal:${INTERNAL_ALLOWED}… URLs are allowed (got "${raw.slice(0, 80)}")`);
  }
  const url = new URL(internalBaseUrl() + rest);
  if (!url.pathname.startsWith(INTERNAL_ALLOWED)) {
    throw blocked("internal: URL escapes the demo API prefix");
  }
  return url;
}

/** Resolves all addresses of a hostname and rejects if ANY of them is non-public. */
export async function resolvePublicAddresses(hostname: string): Promise<string[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw blocked("Requests to localhost are not allowed");
  }
  let addresses: string[];
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    try {
      const records = await dns.lookup(host, { all: true, verbatim: true });
      addresses = records.map((r) => r.address);
    } catch {
      throw new EngineError("DNS_ERROR", `Could not resolve host "${host}"`, { retryable: true });
    }
    if (addresses.length === 0) throw new EngineError("DNS_ERROR", `Could not resolve host "${host}"`);
  }
  for (const addr of addresses) {
    if (isBlockedAddress(addr)) {
      throw blocked(`Host "${host}" resolves to a non-public address (${addr})`);
    }
  }
  return addresses;
}

export async function resolveOutboundTarget(raw: string): Promise<OutboundTarget> {
  if (raw.startsWith(INTERNAL_PREFIX)) {
    return { url: resolveInternalUrl(raw), internal: true };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EngineError("INVALID_URL", `Invalid URL: ${raw.slice(0, 120)}`, { retryable: false });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw blocked(`Only http and https URLs are allowed (got ${url.protocol})`);
  }
  const addresses = await resolvePublicAddresses(url.hostname);
  return { url, internal: false, address: addresses[0] };
}

function pinnedDispatcher(address: string): Agent {
  const family = address.includes(":") ? 6 : 4;
  // Connect only to the address we validated, preventing DNS rebinding between check and connect.
  const lookup = (_host: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
    if (options?.all) cb(null, [{ address, family }]);
    else cb(null, address, family);
  };
  return new Agent({ connect: { lookup: lookup as never } });
}

export interface SafeFetchInit {
  method: string;
  headers?: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}

export interface SafeFetchResult {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  text: string;
  finalUrl: string;
}

async function readLimited(res: { body: ReadableStream<Uint8Array> | null }): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new EngineError("RESPONSE_TOO_LARGE", `Response exceeds ${MAX_RESPONSE_BYTES} bytes`, { retryable: false });
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * SSRF-safe HTTP client: validates every hop (including redirects), pins the connection to the
 * validated IP, follows at most `maxRedirects` redirects and caps the response size.
 */
export async function safeFetch(
  rawUrl: string,
  init: SafeFetchInit,
  opts: { maxRedirects?: number } = {},
): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 3;
  let current = rawUrl;
  let method = init.method;
  let body = init.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const target = await resolveOutboundTarget(current);
    const headers = init.headers;
    const reqBody = method === "GET" || method === "HEAD" ? undefined : body;
    let res: Response;
    let agent: Agent | undefined;
    try {
      if (target.internal || !target.address) {
        res = await fetch(target.url, { method, headers, body: reqBody, redirect: "manual", signal: init.signal });
      } else {
        agent = pinnedDispatcher(target.address);
        res = (await undiciFetch(target.url.toString(), {
          method,
          headers,
          body: reqBody,
          redirect: "manual",
          signal: init.signal,
          dispatcher: agent,
        } as never)) as unknown as Response;
      }
    } catch (err) {
      await agent?.close();
      if (init.signal.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new EngineError("NETWORK_ERROR", `Network error calling ${target.url.host}: ${message}`);
    }

    try {
      if (REDIRECT_CODES.has(res.status)) {
        const location = res.headers.get("location");
        if (location) {
          await res.body?.cancel();
          current = new URL(location, target.url).toString();
          if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
            method = "GET";
            body = undefined;
          }
          continue;
        }
      }
      const text = await readLimited(res as unknown as { body: ReadableStream<Uint8Array> | null });
      const outHeaders: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        outHeaders[key.toLowerCase()] = value;
      });
      return { status: res.status, statusText: res.statusText, headers: outHeaders, text, finalUrl: target.url.toString() };
    } finally {
      await agent?.close();
    }
  }
  throw new EngineError("TOO_MANY_REDIRECTS", `More than ${maxRedirects} redirects`, { retryable: false });
}

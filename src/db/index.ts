import { mkdirSync } from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema";

export const DEFAULT_DATABASE_URL = "file:./data/flowpilot.db";

/** Resolves DATABASE_URL and creates the ./data directory for local files. */
export function resolveDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL?.trim() || DEFAULT_DATABASE_URL;
  if (raw.startsWith("file:")) {
    // libsql resolves relative file: paths against the process cwd itself;
    // we only need to make sure the directory exists. (Avoiding
    // path.resolve(process.cwd(), …) also keeps Turbopack from tracing the
    // whole project into the standalone output.)
    const rel = raw.slice("file:".length);
    const dir = path.dirname(rel);
    if (dir && dir !== ".") mkdirSync(dir, { recursive: true });
    return raw;
  }
  return raw;
}

type Store = {
  url: string;
  client: Client;
  db: ReturnType<typeof drizzle<typeof schema>>;
};

// Stored on globalThis so Next.js dev HMR does not open duplicate connections.
const g = globalThis as typeof globalThis & { __flowpilotDb?: Store };

function createStore(url: string): Store {
  const client = createClient({
    url,
    authToken: process.env.DATABASE_AUTH_TOKEN || undefined,
  });
  return { url, client, db: drizzle(client, { schema }) };
}

function getStore(): Store {
  const url = resolveDatabaseUrl();
  if (!g.__flowpilotDb || g.__flowpilotDb.url !== url) {
    g.__flowpilotDb = createStore(url);
  }
  return g.__flowpilotDb;
}

const store = getStore();

export const client = store.client;
export const db = store.db;
export { schema };

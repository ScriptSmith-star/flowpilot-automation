import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Every test file gets its own temporary SQLite database.
const dir = mkdtempSync(path.join(os.tmpdir(), "flowpilot-test-"));
process.env.DATABASE_URL = `file:${path.join(dir, "test.db")}`;
process.env.MAX_CONCURRENT_RUNS = "20";
delete process.env.INTERNAL_BASE_URL;

// Runs once when the Node.js server starts (Next.js instrumentation hook).
// 1) ensures the SQLite schema exists, 2) marks runs left in-flight by a previous
// process as failed so the UI never shows phantom "running" executions.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const g = globalThis as typeof globalThis & { __flowpilotBooted?: boolean };
  if (g.__flowpilotBooted) return;
  g.__flowpilotBooted = true;

  const { ensureSchema } = await import("@/db/bootstrap");
  const { recoverStuckRuns } = await import("@/lib/engine/recovery");
  await ensureSchema();
  const recovered = await recoverStuckRuns();
  if (recovered > 0) {
    console.warn(`[flowpilot] recovered ${recovered} run(s) left in-flight by a previous process`);
  }
}

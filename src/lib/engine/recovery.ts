import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { runs } from "@/db/schema";
import { closeOpenRun } from "./runner";

/**
 * Runs at server start. Any run still queued/running belonged to a process that died,
 * so it is closed as failed (SERVER_RESTARTED) with its unfinished steps failed/skipped.
 */
export async function recoverStuckRuns(): Promise<number> {
  const stuck = await db.select({ id: runs.id }).from(runs).where(inArray(runs.status, ["queued", "running"]));
  for (const { id } of stuck) {
    await closeOpenRun(id, { code: "SERVER_RESTARTED", message: "Server restarted during execution" });
  }
  return stuck.length;
}

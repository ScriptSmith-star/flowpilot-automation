export interface PlanStepRun {
  stepId: string;
  position: number;
  status: string;
  reused?: boolean;
}

export interface ResumePlan {
  /** Step ids whose successful outputs are reused. */
  reuse: string[];
  /** Step ids that will be executed again (first failed step onwards, plus skipped steps before it). */
  execute: string[];
  /** The first failed step, or null when there is nothing to resume from. */
  resumeFrom: string | null;
}

/**
 * Resume rule: find the first failed StepRun (by position). Every step before it that finished with
 * success (or was itself reused) keeps its output. Everything else is executed again.
 */
export function planResume(stepRuns: PlanStepRun[]): ResumePlan {
  const ordered = [...stepRuns].sort((a, b) => a.position - b.position);
  const firstFailedIndex = ordered.findIndex((s) => s.status === "failed");
  if (firstFailedIndex < 0) return { reuse: [], execute: ordered.map((s) => s.stepId), resumeFrom: null };
  const reuse: string[] = [];
  const execute: string[] = [];
  ordered.forEach((s, idx) => {
    if (idx < firstFailedIndex && s.status === "success") reuse.push(s.stepId);
    else execute.push(s.stepId);
  });
  return { reuse, execute, resumeFrom: ordered[firstFailedIndex].stepId };
}

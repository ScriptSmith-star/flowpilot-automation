import { EngineError, type RetryPolicy } from "./types";

export const MAX_BACKOFF_MS = 30000;

/** fixed: backoffMs; exponential: backoffMs * 2^(attempt-1), capped at 30 s. `attempt` is the attempt that just failed (1-based). */
export function computeBackoffMs(policy: Pick<RetryPolicy, "backoff" | "backoffMs">, failedAttempt: number): number {
  const raw = policy.backoff === "exponential" ? policy.backoffMs * 2 ** (failedAttempt - 1) : policy.backoffMs;
  return Math.min(Math.max(0, raw), MAX_BACKOFF_MS);
}

export function isRetryable(err: unknown): boolean {
  return err instanceof EngineError ? err.retryable : true;
}

/** Abortable sleep. Rejects with CANCELLED when the signal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new EngineError("CANCELLED", "Run was cancelled", { retryable: false }));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new EngineError("CANCELLED", "Run was cancelled", { retryable: false }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface RetryOptions<T> {
  maxAttempts: number;
  policy?: Pick<RetryPolicy, "backoff" | "backoffMs">;
  signal?: AbortSignal;
  fn: (attempt: number) => Promise<T>;
  onAttemptStart?: (attempt: number) => Promise<void> | void;
  /** nextDelayMs is null when no further attempt will be made. */
  onAttemptFailed?: (attempt: number, err: unknown, nextDelayMs: number | null) => Promise<void> | void;
}

/** Runs `fn` up to maxAttempts times with fixed/exponential backoff. Non-retryable errors and aborts stop immediately. */
export async function runWithRetry<T>(opts: RetryOptions<T>): Promise<T> {
  const maxAttempts = Math.max(1, opts.maxAttempts);
  for (let attempt = 1; ; attempt++) {
    if (opts.signal?.aborted) {
      throw new EngineError("CANCELLED", "Run was cancelled", { retryable: false });
    }
    await opts.onAttemptStart?.(attempt);
    try {
      return await opts.fn(attempt);
    } catch (err) {
      const canRetry = isRetryable(err) && !opts.signal?.aborted && attempt < maxAttempts;
      if (!canRetry) {
        await opts.onAttemptFailed?.(attempt, err, null);
        throw err;
      }
      const delay = opts.policy ? computeBackoffMs(opts.policy, attempt) : 0;
      await opts.onAttemptFailed?.(attempt, err, delay);
      await sleep(delay, opts.signal);
    }
  }
}

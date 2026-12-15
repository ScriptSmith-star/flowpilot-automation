"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import useSWR from "swr";
import { planResume } from "@/lib/engine/resume-plan";
import {
  ACTIVE_RUN_STATUSES,
  Card,
  Countdown,
  GhostButton,
  PrimaryButton,
  StatusBadge,
  StepIcon,
  copyText,
  fetcher,
  fmtDuration,
  fmtTime,
  postJson,
  useNow,
} from "@/components/shared";

type StepRow = {
  id: string;
  stepId: string;
  position: number;
  name: string;
  type: string;
  status: string;
  reused: boolean;
  skipReason: string | null;
  attempt: number;
  maxAttempts: number;
  input: unknown;
  output: unknown;
  error: { code: string; message: string; stack?: string } | null;
  logs: { ts: number; level: string; message: string; attempt?: number }[];
  nextRetryAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
};

type RunDetail = {
  id: string;
  workflowId: string;
  workflowName: string;
  status: string;
  trigger: string;
  rerunOfRunId: string | null;
  input: Record<string, unknown>;
  output: unknown;
  error: { code: string; message: string; stepId?: string } | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  steps: StepRow[];
  outbox: { id: string; stepId: string; channel: string; to: string; subject: string; body: string }[];
};

function Json({ value }: { value: unknown }) {
  return (
    <pre className="max-h-96 overflow-auto rounded-xl bg-[#0F1222] p-4 font-mono text-xs leading-relaxed text-[#EDEFF7]">
      {JSON.stringify(value ?? null, null, 2)}
    </pre>
  );
}

function Elapsed({ since }: { since: number | null }) {
  const now = useNow(Boolean(since));
  if (!since) return <span>—</span>;
  return <span className="tabular-nums">{fmtDuration(now - since)}</span>;
}

export default function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [tab, setTab] = useState<"timeline" | "activity" | "input" | "output">("timeline");
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "rerun" | "resume">(null);
  const [inputText, setInputText] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  const { data: run, error, isLoading } = useSWR<RunDetail>(`/api/runs/${id}`, fetcher, {
    refreshInterval: (latest) => {
      if (!latest) return 1000;
      const active = ACTIVE_RUN_STATUSES.includes(latest.status) || latest.steps.some((s) => s.status === "retrying");
      return active ? 1000 : 0;
    },
    onErrorRetry: (_err, _key, _cfg, revalidate, opts) => setTimeout(() => revalidate({ retryCount: opts.retryCount }), 2000),
  });

  const isActive = run ? ACTIVE_RUN_STATUSES.includes(run.status) : false;
  const canResume = run ? run.status === "failed" || run.status === "partial" : false;
  const plan = run ? planResume(run.steps) : null;
  const failedStep = run?.steps.find((s) => s.status === "failed") ?? null;
  const selected = run?.steps.find((s) => s.stepId === selectedStep) ?? null;

  async function act(fn: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      setMessage(success);
      setPanel(null);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function navigateTo(fn: () => Promise<{ runId: string }>) {
    const res = await fn();
    router.push(`/runs/${res.runId}`);
  }

  function openPanel(kind: "rerun" | "resume") {
    if (!run) return;
    setInputText(JSON.stringify(run.input, null, 2));
    setPanel(kind);
    setMessage(null);
  }

  function parseInput(): Record<string, unknown> | null {
    try {
      const parsed = JSON.parse(inputText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setMessage("Input must be a JSON object");
        return null;
      }
      return parsed as Record<string, unknown>;
    } catch {
      setMessage("Input is not valid JSON");
      return null;
    }
  }

  if (error && !run) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold">Run not found</h1>
        <p className="text-sm text-[#6B7189]">{error.status === 404 ? "No run with this id exists." : "Connection lost — retrying…"}</p>
        <Link href="/runs" className="text-[#6366F1] hover:underline">
          Back to runs
        </Link>
      </div>
    );
  }
  if (isLoading || !run) {
    return <div className="h-64 animate-pulse rounded-2xl bg-[#E7E9F2] dark:bg-[#23283F]" aria-label="Loading run" />;
  }

  return (
    <div className="space-y-6">
      {error && <div className="rounded-xl bg-amber-500/10 p-3 text-sm text-amber-700">Connection lost — retrying…</div>}

      <header className="space-y-3">
        <p className="text-sm text-[#6B7189]">
          <Link href="/workflows" className="hover:underline">Workflows</Link> / {run.workflowName}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{run.workflowName}</h1>
          <StatusBadge status={run.status} />
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-[#6B7189]">
          <span className="font-mono">{run.id}</span>
          <button
            className="text-[#6366F1] hover:underline"
            onClick={async () => setMessage((await copyText(run.id)) ? "Run id copied." : "Copy failed — clipboard unavailable here.")}
          >
            Copy id
          </button>
          <span>Trigger: {run.trigger}</span>
          {run.rerunOfRunId && (
            <Link href={`/runs/${run.rerunOfRunId}`} className="text-[#6366F1] hover:underline">
              ↺ rerun of {run.rerunOfRunId}
            </Link>
          )}
          <span>Started {fmtTime(run.startedAt ?? run.createdAt)}</span>
          <span>
            Duration: {isActive ? <Elapsed since={run.startedAt} /> : fmtDuration(run.durationMs)}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrimaryButton disabled={busy} onClick={() => act(() => navigateTo(() => postJson(`/api/runs/${run.id}/rerun`, {})), "Re-run started")}>
            Run again
          </PrimaryButton>
          <GhostButton disabled={busy} onClick={() => openPanel("rerun")}>Edit input &amp; re-run</GhostButton>
          {canResume && (
            <GhostButton disabled={busy} onClick={() => openPanel("resume")}>Resume from failed step</GhostButton>
          )}
          {isActive && (
            <GhostButton disabled={busy} onClick={() => act(() => postJson(`/api/runs/${run.id}/cancel`), "Cancel requested")}>
              Cancel run
            </GhostButton>
          )}
          <GhostButton
            onClick={async () =>
              setMessage((await copyText(JSON.stringify(run, null, 2))) ? "Run copied as JSON." : "Copy failed — clipboard unavailable here.")
            }
          >
            Copy run as JSON
          </GhostButton>
        </div>
        {message && (
          <p role="status" className="text-sm text-[#6366F1]">
            {message}
          </p>
        )}
      </header>

      {run.status === "failed" && run.error && (
        <Card className="border-red-200 bg-red-50 dark:bg-red-950/30">
          <p className="font-semibold text-red-700 dark:text-red-400">
            Step “{run.steps.find((s) => s.stepId === run.error?.stepId)?.name ?? run.error.stepId}” failed: {run.error.message}
          </p>
          <p className="mt-1 text-sm text-red-700/80 dark:text-red-300">
            Fix the cause, then resume from the failed step (earlier outputs are reused) or edit the input and re-run.
          </p>
        </Card>
      )}
      {run.status === "partial" && (
        <Card className="border-orange-200 bg-orange-50 dark:bg-orange-950/30">
          <p className="text-sm text-orange-800 dark:text-orange-300">
            Completed with errors: a step failed but the workflow continued (onError continue/fallback).
          </p>
        </Card>
      )}

      {panel && (
        <Card>
          <h2 className="mb-2 font-semibold">{panel === "rerun" ? "Edit input and re-run" : "Resume from failed step"}</h2>
          <label className="block text-sm">
            <span className="mb-1 block text-[#6B7189]">Input (JSON)</span>
            <textarea
              aria-label="Run input JSON"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              rows={8}
              className="w-full rounded-xl border border-[#E7E9F2] bg-white p-3 font-mono text-xs dark:border-[#23283F] dark:bg-[#0B0D17]"
            />
          </label>
          {panel === "resume" && plan && (
            <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
              <div>
                <p className="font-medium">Reused (not executed again)</p>
                <ul className="mt-1 list-inside list-disc text-[#6B7189]">
                  {plan.reuse.length ? plan.reuse.map((s) => <li key={s}>{run.steps.find((x) => x.stepId === s)?.name ?? s}</li>) : <li>none</li>}
                </ul>
              </div>
              <div>
                <p className="font-medium">Will execute</p>
                <ul className="mt-1 list-inside list-disc text-[#6B7189]">
                  {plan.execute.map((s) => <li key={s}>{run.steps.find((x) => x.stepId === s)?.name ?? s}</li>)}
                </ul>
              </div>
            </div>
          )}
          <div className="mt-4 flex gap-2">
            <PrimaryButton
              disabled={busy}
              onClick={() => {
                const input = parseInput();
                if (!input) return;
                void act(
                  () =>
                    navigateTo(() =>
                      panel === "rerun"
                        ? postJson(`/api/runs/${run.id}/rerun`, { input })
                        : postJson(`/api/runs/${run.id}/resume`, { input }),
                    ),
                  "Starting…",
                );
              }}
            >
              {panel === "rerun" ? "Re-run" : "Resume"}
            </PrimaryButton>
            <GhostButton onClick={() => setPanel(null)}>Close</GhostButton>
          </div>
        </Card>
      )}

      <nav className="flex gap-1 border-b border-[#E7E9F2] dark:border-[#23283F]" role="tablist" aria-label="Run views">
        {(["timeline", "activity", "input", "output"] as const).map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm capitalize ${tab === t ? "border-[#6366F1] font-medium text-[#6366F1]" : "border-transparent text-[#6B7189]"}`}
          >
            {t}
          </button>
        ))}
      </nav>

      {tab === "timeline" && (
        <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
          <ol className="space-y-0">
            {run.steps.map((s, idx) => {
              const last = idx === run.steps.length - 1;
              return (
                <li key={s.id} className="relative flex gap-4 pb-4">
                  {!last && <span className="absolute left-[10px] top-7 h-full w-px bg-[#E7E9F2] dark:bg-[#23283F]" aria-hidden />}
                  <div className="relative z-10 mt-1 bg-[#F6F7FB] dark:bg-[#0B0D17]">
                    <StepIcon status={s.status} />
                  </div>
                  <button
                    onClick={() => setSelectedStep(s.stepId)}
                    className={`flex-1 rounded-2xl border p-4 text-left transition hover:border-[#6366F1] ${
                      selectedStep === s.stepId ? "border-[#6366F1] bg-[#6366F1]/5" : "border-[#E7E9F2] bg-white dark:border-[#23283F] dark:bg-[#12152A]"
                    } ${s.status === "running" ? "shadow-[0_0_0_3px_rgba(59,130,246,0.15)]" : ""}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{s.name}</span>
                      <span className="rounded-md bg-[#6366F1]/10 px-1.5 py-0.5 font-mono text-[11px] text-[#6366F1]">{s.type}</span>
                      <span className="text-xs capitalize text-[#6B7189]">{s.status}</span>
                      {s.reused && <span className="rounded-md bg-violet-500/10 px-1.5 py-0.5 text-[11px] text-violet-700">Reused</span>}
                      {s.maxAttempts > 1 && s.attempt > 0 && (
                        <span className="text-xs text-[#6B7189]">attempt {s.attempt}/{s.maxAttempts}</span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-[#6B7189]">
                      <span>{s.stepId}</span>
                      {s.status === "retrying" && (
                        <span className="text-amber-600">
                          <Countdown until={s.nextRetryAt} />
                        </span>
                      )}
                      {s.status === "running" && <span className="text-blue-600">running · <Elapsed since={s.startedAt} /></span>}
                      {s.durationMs !== null && s.status !== "running" && s.status !== "skipped" && <span>{fmtDuration(s.durationMs)}</span>}
                      {s.skipReason && <span>skipped: {s.skipReason}</span>}
                      {s.error && <span className="text-red-600">{s.error.code}: {s.error.message.slice(0, 120)}</span>}
                    </div>
                  </button>
                </li>
              );
            })}
          </ol>

          <aside className="space-y-4" aria-label="Step details">
            {!selected && (
              <Card>
                <p className="text-sm text-[#6B7189]">Select a step to inspect its input, output, error and attempts.</p>
              </Card>
            )}
            {selected && (
              <Card className="space-y-4">
                <div>
                  <h2 className="font-semibold">{selected.name}</h2>
                  <p className="text-xs text-[#6B7189]">
                    {selected.status} · started {fmtTime(selected.startedAt)} · {fmtDuration(selected.durationMs)}
                  </p>
                </div>
                {selected.skipReason && <p className="text-sm">Skip reason: {selected.skipReason}</p>}
                {selected.error && (
                  <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300">
                    <p className="font-mono text-xs">{selected.error.code}</p>
                    <p>{selected.error.message}</p>
                    {selected.error.stack && (
                      <details className="mt-2">
                        <summary className="cursor-pointer text-xs">Stack trace</summary>
                        <pre className="mt-1 whitespace-pre-wrap text-[10px]">{selected.error.stack}</pre>
                      </details>
                    )}
                  </div>
                )}
                <div>
                  <p className="mb-1 text-sm font-medium">Resolved input</p>
                  <Json value={selected.input} />
                </div>
                <div>
                  <p className="mb-1 text-sm font-medium">Output</p>
                  <Json value={selected.output} />
                </div>
                <div>
                  <p className="mb-1 text-sm font-medium">Attempts &amp; logs</p>
                  <ul className="space-y-1 text-xs">
                    {selected.logs.length === 0 && <li className="text-[#6B7189]">No log entries.</li>}
                    {selected.logs.map((l, i) => (
                      <li key={i} className="font-mono">
                        <span className={l.level === "error" ? "text-red-600" : l.level === "warn" ? "text-amber-600" : "text-[#6B7189]"}>
                          [{l.level}]
                        </span>{" "}
                        {l.attempt ? `#${l.attempt} ` : ""}
                        {l.message}
                      </li>
                    ))}
                  </ul>
                </div>
                {selected.type === "notify" && selected.output !== null && (
                  <Link href="/outbox" className="text-sm text-[#6366F1] hover:underline">
                    View in Outbox (simulated) →
                  </Link>
                )}
              </Card>
            )}
          </aside>
        </div>
      )}

      {tab === "activity" && (
        <Card>
          <ul className="space-y-2 font-mono text-xs">
            {run.steps
              .flatMap((s) => s.logs.map((l) => ({ ...l, step: s.name })))
              .sort((a, b) => a.ts - b.ts)
              .map((l, i) => (
                <li key={i}>
                  <span className="text-[#6B7189]">{new Date(l.ts).toLocaleTimeString()}</span> [{l.level}] <strong>{l.step}</strong> — {l.message}
                </li>
              ))}
            {run.steps.every((s) => s.logs.length === 0) && <li className="text-[#6B7189]">No activity recorded yet.</li>}
          </ul>
        </Card>
      )}
      {tab === "input" && <Json value={run.input} />}
      {tab === "output" && (
        <div className="space-y-4">
          {run.error && <p className="text-sm text-red-600">{run.error.code}: {run.error.message}</p>}
          <Json value={run.output} />
          {run.outbox.length > 0 && (
            <Card>
              <h2 className="mb-2 font-semibold">Outbox (simulated delivery — no real messages are sent)</h2>
              <ul className="space-y-2 text-sm">
                {run.outbox.map((m) => (
                  <li key={m.id}>
                    <span className="font-medium">{m.subject}</span> → {m.to}
                    <p className="whitespace-pre-wrap text-xs text-[#6B7189]">{m.body}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {failedStep && <p className="text-sm text-[#6B7189]">First failed step: {failedStep.name}</p>}
        </div>
      )}
    </div>
  );
}

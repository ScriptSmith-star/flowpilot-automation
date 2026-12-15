"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import { AlertTriangle, ArrowRight, CheckCircle2, Play, Timer, X } from "lucide-react";
import { RunsChart, SERIES_COLORS } from "@/components/RunsChart";
import {
  Card,
  EmptyState,
  PageHeader,
  Skeleton,
  StatusBadge,
  WorkflowIcon,
  fetcher,
  fmtDuration,
  timeAgo,
} from "@/components/shared";

type Kpis = {
  runs: number;
  runsDelta: number;
  successRate: number;
  successRateDelta: number;
  avgDurationMs: number;
  avgDurationDeltaMs: number;
  attention: number;
  attentionDelta: number;
};

type Stats = {
  range: string;
  kpis: Kpis;
  byStatus: Record<string, number>;
  series: Record<string, number>[];
  attention: { id: string; workflowName: string; status: string; createdAt: number }[];
};

type RunList = {
  items: { id: string; workflowName: string; status: string; trigger: string; createdAt: number; durationMs: number | null }[];
};

type WorkflowList = { items: { id: string; name: string; description: string; icon: string; stepCount: number; version: number }[] };

function Delta({ value, suffix = "", invert = false }: { value: number; suffix?: string; invert?: boolean }) {
  if (!value) return <span className="text-[#6B7189] dark:text-[#8A90AB]">no change vs previous period</span>;
  const good = invert ? value < 0 : value > 0;
  return (
    <span className={good ? "text-green-600 dark:text-green-400" : "text-red-600 dark:text-red-400"}>
      {value > 0 ? "▲" : "▼"} {Math.abs(Math.round(value * 10) / 10)}
      {suffix} vs previous period
    </span>
  );
}

const ONBOARD_KEY = "flowpilot-onboard-dismissed";

function subscribeStorage(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function OnboardingCard({ workflows }: { workflows: WorkflowList["items"] | undefined }) {
  const [dismissedNow, setDismissedNow] = useState(false);
  const storedDismissed = useSyncExternalStore(
    subscribeStorage,
    () => {
      try {
        return localStorage.getItem(ONBOARD_KEY) === "1";
      } catch {
        return false;
      }
    },
    () => true, // hidden during SSR, then reconciled on the client
  );
  const dismissed = dismissedNow || storedDismissed;
  if (dismissed) return null;
  const first = workflows?.[0];
  const steps = [
    {
      title: "Run the resilient-API demo",
      text: "Watch a flaky call retry with backoff, then succeed.",
      href: "/workflows?run=wf_resilient_api",
    },
    {
      title: "Inspect and resume",
      text: "Open a failed run and resume from the failed step.",
      href: "/runs?status=failed",
    },
    {
      title: "Build your own",
      text: "Copy an example from Docs into the JSON editor.",
      href: "/docs",
    },
  ];
  return (
    <Card className="animate-rise border-[#6366F1]/30 bg-gradient-to-br from-[#6366F1]/[0.07] to-[#8B5CF6]/[0.07]">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold">New here? Three minutes to a first run</h2>
          <p className="mt-0.5 text-sm text-[#6B7189] dark:text-[#8A90AB]">
            Everything runs offline against built-in demo endpoints — nothing leaves this server.
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss getting-started card"
          onClick={() => {
            setDismissedNow(true);
            try {
              localStorage.setItem(ONBOARD_KEY, "1");
            } catch {
              /* ignore */
            }
          }}
          className="rounded-lg p-1 text-[#6B7189] transition hover:text-[#0F1222] dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <ol className="mt-4 grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title}>
            <Link
              href={s.href}
              className="card-lift group block h-full rounded-xl border border-[#E7E9F2] bg-white p-4 dark:border-[#23283F] dark:bg-[#12152A]"
            >
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-[#6366F1] to-[#8B5CF6] text-xs font-bold text-white">
                {i + 1}
              </span>
              <p className="mt-2.5 flex items-center gap-1 font-medium">
                {s.title}
                <ArrowRight className="h-3.5 w-3.5 text-[#6366F1] transition-transform group-hover:translate-x-0.5" aria-hidden />
              </p>
              <p className="mt-1 text-sm text-[#6B7189] dark:text-[#8A90AB]">{s.text}</p>
            </Link>
          </li>
        ))}
      </ol>
      {first && (
        <p className="mt-3 text-xs text-[#6B7189] dark:text-[#8A90AB]">
          Tip: <Link href={`/workflows?run=${first.id}`} className="text-[#6366F1] hover:underline">start with “{first.name}”</Link> — sample inputs are one click away.
        </p>
      )}
    </Card>
  );
}

export default function DashboardPage() {
  const [range, setRange] = useState<"7d" | "30d">("7d");
  const { data: stats, error: statsErr } = useSWR<Stats>(`/api/stats?range=${range}`, fetcher);
  const { data: runs } = useSWR<RunList>("/api/runs?pageSize=8", fetcher, { refreshInterval: 5000 });
  const { data: workflows } = useSWR<WorkflowList>("/api/workflows", fetcher);

  const k = stats?.kpis;
  const kpiCards = [
    { label: `Runs (${range === "7d" ? "7d" : "30d"})`, icon: Play, value: k?.runs, delta: k && <Delta value={k.runsDelta} /> },
    {
      label: "Success rate",
      icon: CheckCircle2,
      value: k ? `${Math.round(k.successRate * 100)}%` : undefined,
      delta: k && <Delta value={k.successRateDelta * 100} suffix=" pts" />,
    },
    {
      label: "Avg duration",
      icon: Timer,
      value: k ? fmtDuration(k.avgDurationMs) : undefined,
      delta: k && <Delta value={k.avgDurationDeltaMs} suffix=" ms" invert />,
    },
    {
      label: "Needs attention",
      icon: AlertTriangle,
      value: k?.attention,
      delta: k && <Delta value={k.attentionDelta} invert />,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader title="Dashboard" subtitle={`Last ${range === "7d" ? "7" : "30"} days of workflow activity.`}>
        <div className="flex rounded-xl border border-[#E7E9F2] bg-white p-1 dark:border-[#23283F] dark:bg-[#12152A]" role="tablist" aria-label="Stats range">
          {(["7d", "30d"] as const).map((r) => (
            <button
              key={r}
              role="tab"
              aria-selected={range === r}
              onClick={() => setRange(r)}
              className={`rounded-lg px-3 py-1 text-sm transition ${range === r ? "bg-[#6366F1] font-medium text-white" : "text-[#6B7189] hover:text-[#0F1222] dark:text-[#8A90AB] dark:hover:text-white"}`}
            >
              {r}
            </button>
          ))}
        </div>
      </PageHeader>

      <OnboardingCard workflows={workflows?.items} />

      {statsErr && <p className="text-sm text-red-600" role="alert">Could not load statistics: {statsErr.message}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpiCards.map((c) => (
          <Card key={c.label} className="card-lift">
            <div className="flex items-center justify-between">
              <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">{c.label}</p>
              <c.icon className="h-4 w-4 text-[#6366F1]" aria-hidden />
            </div>
            {c.value === undefined ? (
              <Skeleton className="mt-3 h-9 w-20" />
            ) : (
              <p className="mt-2 text-3xl font-semibold tabular-nums">{c.value}</p>
            )}
            <p className="mt-1 text-xs">{c.value !== undefined && c.delta}</p>
          </Card>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Runs per day</h2>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[#6B7189] dark:text-[#8A90AB]" aria-label="Status totals">
              {Object.entries(stats?.byStatus ?? {}).map(([s, n]) => (
                <li key={s} className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: SERIES_COLORS[s] ?? "#94A3B8" }} aria-hidden />
                  {s} <span className="tabular-nums font-medium text-inherit">{n}</span>
                </li>
              ))}
            </ul>
          </div>
          {stats ? (
            <RunsChart series={stats.series} />
          ) : (
            <Skeleton className="h-64" />
          )}
        </Card>

        <Card>
          <h2 className="font-semibold">Needs attention</h2>
          <p className="mt-0.5 text-sm text-[#6B7189] dark:text-[#8A90AB]">Failed or partial runs in this period — click to inspect or resume.</p>
          <ul className="mt-3 space-y-2">
            {stats?.attention.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/runs/${r.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[#E7E9F2] p-3 transition hover:border-[#6366F1] dark:border-[#23283F]"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.workflowName}</span>
                    <span className="font-mono text-xs text-[#6B7189] dark:text-[#8A90AB]">{r.id} · {timeAgo(r.createdAt)}</span>
                  </span>
                  <StatusBadge status={r.status} />
                </Link>
              </li>
            ))}
            {stats && stats.attention.length === 0 && (
              <li className="py-6 text-center text-sm text-[#6B7189] dark:text-[#8A90AB]">
                Nothing needs attention. <CheckCircle2 className="inline h-4 w-4 text-green-500" aria-hidden />
              </li>
            )}
            {!stats && <Skeleton className="h-40" />}
          </ul>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">Recent runs</h2>
            <Link href="/runs" className="text-sm text-[#6366F1] hover:underline">
              View all
            </Link>
          </div>
          {runs && runs.items.length === 0 && (
            <EmptyState
              title="No runs yet"
              text="Pick a workflow and click Run — the full pipeline, retries and outputs will appear here."
            >
              <Link href="/workflows" className="mt-2 inline-flex items-center gap-1.5 text-sm text-[#6366F1] hover:underline">
                <Play className="h-3.5 w-3.5" aria-hidden /> Browse workflows
              </Link>
            </EmptyState>
          )}
          {!runs && <Skeleton className="h-48" />}
          <ul className="divide-y divide-[#E7E9F2] dark:divide-[#23283F]">
            {runs?.items.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <Link href={`/runs/${r.id}`} className="block truncate font-medium hover:underline">
                    {r.workflowName}
                  </Link>
                  <p className="font-mono text-xs text-[#6B7189] dark:text-[#8A90AB]">{r.id} · {r.trigger}</p>
                </div>
                <div className="flex items-center gap-4 text-sm">
                  <span className="tabular-nums text-[#6B7189] dark:text-[#8A90AB]">{fmtDuration(r.durationMs)}</span>
                  <span className="hidden w-20 text-right text-[#6B7189] dark:text-[#8A90AB] sm:inline">{timeAgo(r.createdAt)}</span>
                  <StatusBadge status={r.status} />
                </div>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">Workflows</h2>
            <Link href="/workflows/new" className="text-sm text-[#6366F1] hover:underline">
              + New
            </Link>
          </div>
          <ul className="space-y-3">
            {workflows?.items.map((w) => (
              <li key={w.id}>
                <Link href={`/workflows?run=${w.id}`} className="card-lift flex items-start gap-3 rounded-xl border border-[#E7E9F2] p-3 dark:border-[#23283F]">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#6366F1]/10 text-[#6366F1]">
                    <WorkflowIcon icon={w.icon} className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{w.name}</span>
                    <span className="text-xs text-[#6B7189] dark:text-[#8A90AB]">
                      {w.stepCount} steps · v{w.version}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {!workflows && <Skeleton className="h-32" />}
          <Link href="/docs" className="mt-4 block text-sm text-[#6366F1] hover:underline">
            Add your own workflow →
          </Link>
        </Card>
      </div>
    </div>
  );
}

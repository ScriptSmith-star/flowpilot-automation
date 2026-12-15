"use client";

import Link from "next/link";
import useSWR from "swr";
import { Card, StatusBadge, fetcher, fmtDuration, timeAgo } from "@/components/shared";

type Stats = {
  kpis: {
    runs: number;
    runsDelta: number;
    successRate: number;
    successRateDelta: number;
    avgDurationMs: number;
    avgDurationDeltaMs: number;
    attention: number;
    attentionDelta: number;
  };
  byStatus: Record<string, number>;
};

type RunList = {
  items: { id: string; workflowName: string; status: string; trigger: string; createdAt: number; durationMs: number | null }[];
};

type WorkflowList = { items: { id: string; name: string; description: string; icon: string; stepCount: number; version: number }[] };

function Delta({ value, suffix = "", invert = false }: { value: number; suffix?: string; invert?: boolean }) {
  if (!value) return <span className="text-[#6B7189]">no change</span>;
  const good = invert ? value < 0 : value > 0;
  return (
    <span className={good ? "text-green-600" : "text-red-600"}>
      {value > 0 ? "▲" : "▼"} {Math.abs(Math.round(value * 10) / 10)}
      {suffix} vs previous 7d
    </span>
  );
}

export default function DashboardPage() {
  const { data: stats, error: statsErr } = useSWR<Stats>("/api/stats?range=7d", fetcher);
  const { data: runs } = useSWR<RunList>("/api/runs?pageSize=8", fetcher, { refreshInterval: 5000 });
  const { data: workflows } = useSWR<WorkflowList>("/api/workflows", fetcher);

  const k = stats?.kpis;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Dashboard</h1>
        <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">Last 7 days of workflow activity.</p>
      </div>

      {statsErr && <p className="text-sm text-red-600">Could not load statistics: {statsErr.message}</p>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">Runs (7d)</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{k?.runs ?? "—"}</p>
          <p className="mt-1 text-xs">{k && <Delta value={k.runsDelta} />}</p>
        </Card>
        <Card>
          <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">Success rate</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{k ? `${Math.round(k.successRate * 100)}%` : "—"}</p>
          <p className="mt-1 text-xs">{k && <Delta value={k.successRateDelta * 100} suffix=" pts" />}</p>
        </Card>
        <Card>
          <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">Avg duration</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{k ? fmtDuration(k.avgDurationMs) : "—"}</p>
          <p className="mt-1 text-xs">{k && <Delta value={k.avgDurationDeltaMs} suffix=" ms" invert />}</p>
        </Card>
        <Card>
          <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">Needs attention</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">{k?.attention ?? "—"}</p>
          <p className="mt-1 text-xs">{k && <Delta value={k.attentionDelta} invert />}</p>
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
            <p className="text-sm text-[#6B7189]">No runs yet. Pick a workflow below and click Run.</p>
          )}
          <ul className="divide-y divide-[#E7E9F2] dark:divide-[#23283F]">
            {runs?.items.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <Link href={`/runs/${r.id}`} className="block truncate font-medium hover:underline">
                    {r.workflowName}
                  </Link>
                  <p className="font-mono text-xs text-[#6B7189]">{r.id} · {r.trigger}</p>
                </div>
                <div className="flex items-center gap-4 text-sm">
                  <span className="tabular-nums text-[#6B7189]">{fmtDuration(r.durationMs)}</span>
                  <span className="hidden w-20 text-right text-[#6B7189] sm:inline">{timeAgo(r.createdAt)}</span>
                  <StatusBadge status={r.status} />
                </div>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <h2 className="mb-4 font-semibold">Workflows</h2>
          <ul className="space-y-3">
            {workflows?.items.map((w) => (
              <li key={w.id}>
                <Link href={`/workflows?run=${w.id}`} className="block rounded-xl border border-[#E7E9F2] p-3 transition hover:border-[#6366F1] dark:border-[#23283F]">
                  <p className="font-medium">{w.name}</p>
                  <p className="text-xs text-[#6B7189]">
                    {w.stepCount} steps · v{w.version}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/docs" className="mt-4 block text-sm text-[#6366F1] hover:underline">
            Add your own workflow →
          </Link>
        </Card>
      </div>
    </div>
  );
}

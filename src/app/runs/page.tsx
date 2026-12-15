"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Card, StatusBadge, fetcher, fmtDuration, fmtTime } from "@/components/shared";

type RunRow = {
  id: string;
  workflowName: string;
  status: string;
  trigger: string;
  rerunOfRunId: string | null;
  createdAt: number;
  durationMs: number | null;
};

const STATUSES = ["success", "partial", "failed", "running", "queued", "cancelled"];

export default function RunsPage() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const qs = new URLSearchParams({ page: String(page), pageSize: "20" });
  if (status) qs.set("status", status);
  if (q.trim()) qs.set("q", q.trim());
  const { data, error, isLoading } = useSWR<{ items: RunRow[]; total: number; pageSize: number }>(`/api/runs?${qs}`, fetcher, {
    refreshInterval: 4000,
  });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Runs</h1>
        <p className="text-sm text-[#6B7189]">Every execution is stored with its inputs, steps and outputs.</p>
      </div>
      <Card className="flex flex-wrap items-end gap-4">
        <label className="text-sm">
          <span className="mb-1 block text-[#6B7189]">Status</span>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} className="rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 dark:border-[#23283F] dark:bg-[#0B0D17]">
            <option value="">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
        <label className="flex-1 text-sm">
          <span className="mb-1 block text-[#6B7189]">Search run id or workflow</span>
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="run_… or workflow name" className="w-full rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 dark:border-[#23283F] dark:bg-[#0B0D17]" />
        </label>
      </Card>

      {error && <p className="text-sm text-red-600">Could not load runs: {error.message}</p>}
      <Card className="overflow-x-auto p-0">
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b border-[#E7E9F2] text-xs uppercase tracking-wide text-[#6B7189] dark:border-[#23283F]">
            <tr>
              <th className="px-4 py-3">Run ID</th>
              <th className="px-4 py-3">Workflow</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Trigger</th>
              <th className="px-4 py-3">Started</th>
              <th className="px-4 py-3">Duration</th>
              <th className="px-4 py-3"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-[#6B7189]">Loading…</td></tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center">
                  <p className="font-medium">No runs match these filters.</p>
                  <Link href="/workflows" className="mt-2 inline-block text-[#6366F1] hover:underline">Run a workflow →</Link>
                </td>
              </tr>
            )}
            {data?.items.map((r) => (
              <tr key={r.id} className="border-b border-[#E7E9F2] last:border-0 dark:border-[#23283F]">
                <td className="px-4 py-3 font-mono text-xs">{r.id}</td>
                <td className="px-4 py-3">{r.workflowName}</td>
                <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                <td className="px-4 py-3 text-[#6B7189]">
                  {r.trigger}
                  {r.rerunOfRunId && (
                    <Link href={`/runs/${r.rerunOfRunId}`} className="ml-2 text-[#6366F1] hover:underline">↺ parent</Link>
                  )}
                </td>
                <td className="px-4 py-3 text-[#6B7189]" title={fmtTime(r.createdAt)}>{fmtTime(r.createdAt)}</td>
                <td className="px-4 py-3 tabular-nums">{fmtDuration(r.durationMs)}</td>
                <td className="px-4 py-3 text-right">
                  <Link href={`/runs/${r.id}`} className="text-[#6366F1] hover:underline">Open</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="flex items-center justify-end gap-3 text-sm">
        <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-xl border border-[#E7E9F2] px-3 py-1.5 disabled:opacity-40 dark:border-[#23283F]">Previous</button>
        <span className="text-[#6B7189]">Page {page} of {pages}</span>
        <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="rounded-xl border border-[#E7E9F2] px-3 py-1.5 disabled:opacity-40 dark:border-[#23283F]">Next</button>
      </div>
    </div>
  );
}

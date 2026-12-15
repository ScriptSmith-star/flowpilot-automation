"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Mail, MessageSquare } from "lucide-react";
import { Card, EmptyState, PageHeader, Skeleton, fetcher, fmtTime } from "@/components/shared";

type OutboxItem = {
  id: string;
  runId: string;
  stepId: string;
  channel: string;
  to: string;
  subject: string;
  body: string;
  createdAt: number;
};

type OutboxPage = { items: OutboxItem[]; total: number; page: number; pageSize: number };

export default function OutboxPage() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const { data, error, isLoading } = useSWR<OutboxPage>(`/api/outbox?page=${page}`, fetcher);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const items = (data?.items ?? []).filter((m) =>
    `${m.to} ${m.subject} ${m.body}`.toLowerCase().includes(q.trim().toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Outbox"
        subtitle="Simulated delivery — notify steps write here instead of sending real email or Slack messages."
      >
        <input
          aria-label="Filter messages on this page"
          placeholder="Filter recipient, subject…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="w-64 rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#12152A]"
        />
      </PageHeader>

      {error && <p className="text-sm text-red-600" role="alert">Could not load the outbox: {error.message}</p>}

      {isLoading && <Skeleton className="h-64" />}

      {data && items.length === 0 && (
        <Card>
          <EmptyState
            title={data.total === 0 ? "Outbox is empty" : "No messages match your filter"}
            text={
              data.total === 0
                ? "Run a workflow with a notify step (try “Daily Currency Report”) and the simulated message lands here."
                : "The filter only applies to the current page — clear it or page through."
            }
          >
            {data.total === 0 && (
              <Link href="/workflows" className="mt-2 text-sm text-[#6366F1] hover:underline">
                Run a workflow →
              </Link>
            )}
          </EmptyState>
        </Card>
      )}

      <div className="space-y-3">
        {items.map((m) => (
          <Card key={m.id} className="card-lift">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#6366F1]/10 text-[#6366F1]">
                  {m.channel === "slack" ? <MessageSquare className="h-4 w-4" aria-hidden /> : <Mail className="h-4 w-4" aria-hidden />}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium">{m.subject}</p>
                  <p className="text-sm text-[#6B7189] dark:text-[#8A90AB]">
                    to <span className="font-medium text-inherit">{m.to}</span> · {m.channel} · {fmtTime(m.createdAt)}
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                simulated
              </span>
            </div>
            <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-[#F6F7FB] p-3 font-mono text-xs leading-relaxed dark:bg-[#0B0D17]">{m.body}</pre>
            <p className="mt-2 text-xs text-[#6B7189] dark:text-[#8A90AB]">
              from run{" "}
              <Link href={`/runs/${m.runId}`} className="font-mono text-[#6366F1] hover:underline">
                {m.runId}
              </Link>{" "}
              · step <span className="font-mono">{m.stepId}</span> · message <span className="font-mono">{m.id}</span>
            </p>
          </Card>
        ))}
      </div>

      {data && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-[#6B7189] dark:text-[#8A90AB]">
            {data.total} message{data.total === 1 ? "" : "s"} total
          </span>
          <div className="flex items-center gap-3">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
              className="rounded-xl border border-[#E7E9F2] bg-white px-3 py-1.5 disabled:opacity-40 dark:border-[#23283F] dark:bg-[#12152A]"
            >
              Previous
            </button>
            <span className="text-[#6B7189] dark:text-[#8A90AB]">Page {page} of {pages}</span>
            <button
              disabled={page >= pages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-xl border border-[#E7E9F2] bg-white px-3 py-1.5 disabled:opacity-40 dark:border-[#23283F] dark:bg-[#12152A]"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

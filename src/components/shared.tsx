"use client";

import {
  Banknote,
  Ban,
  CheckCircle2,
  Circle,
  Inbox,
  Loader2,
  RotateCw,
  ShieldCheck,
  SkipForward,
  UserPlus,
  Workflow,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from "react";

export class ApiRequestError extends Error {
  status: number;
  details: unknown;
  constructor(message: string, status: number, details: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function fetcher<T = unknown>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; details?: unknown } };
  if (!res.ok) throw new ApiRequestError(body.error?.message ?? `Request failed (${res.status})`, res.status, body.error?.details);
  return body as T;
}

async function sendJson<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; details?: unknown } } & T;
  if (!res.ok) throw new ApiRequestError(json.error?.message ?? `Request failed (${res.status})`, res.status, json.error?.details);
  return json;
}

export function postJson<T = unknown>(url: string, body?: unknown): Promise<T> {
  return sendJson<T>("POST", url, body);
}

export function putJson<T = unknown>(url: string, body?: unknown): Promise<T> {
  return sendJson<T>("PUT", url, body);
}

export async function deleteJson<T = unknown>(url: string): Promise<T> {
  const res = await fetch(url, { method: "DELETE" });
  const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; details?: unknown } } & T;
  if (!res.ok) throw new ApiRequestError(json.error?.message ?? `Request failed (${res.status})`, res.status, json.error?.details);
  return json;
}

/** Copy helper with an honest result (clipboard is unavailable in some contexts). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

export const STATUS_META: Record<string, { label: string; cls: string; dot: string }> = {
  success: { label: "Success", cls: "bg-green-500/10 text-green-700 dark:text-green-400", dot: "bg-green-600" },
  running: { label: "Running", cls: "bg-blue-500/10 text-blue-700 dark:text-blue-400", dot: "bg-blue-500 animate-pulse" },
  retrying: { label: "Retrying", cls: "bg-amber-500/10 text-amber-700 dark:text-amber-400", dot: "bg-amber-500" },
  failed: { label: "Failed", cls: "bg-red-500/10 text-red-700 dark:text-red-400", dot: "bg-red-500" },
  skipped: { label: "Skipped", cls: "bg-slate-400/10 text-slate-600 dark:text-slate-300", dot: "bg-slate-400" },
  partial: { label: "Partial", cls: "bg-orange-500/10 text-orange-700 dark:text-orange-400", dot: "bg-orange-500" },
  queued: { label: "Queued", cls: "bg-violet-500/10 text-violet-700 dark:text-violet-400", dot: "bg-violet-400" },
  cancelled: { label: "Cancelled", cls: "bg-slate-500/10 text-slate-600 dark:text-slate-300", dot: "bg-slate-500" },
  pending: { label: "Pending", cls: "bg-slate-400/10 text-slate-600 dark:text-slate-300", dot: "bg-slate-300" },
};

export function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? STATUS_META.pending;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${meta.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden />
      {meta.label}
    </span>
  );
}

export function StepIcon({ status }: { status: string }) {
  const cls = "h-5 w-5";
  switch (status) {
    case "success":
      return <CheckCircle2 className={`${cls} text-green-600`} aria-label="success" />;
    case "failed":
      return <XCircle className={`${cls} text-red-500`} aria-label="failed" />;
    case "running":
      return <Loader2 className={`${cls} animate-spin text-blue-500`} aria-label="running" />;
    case "retrying":
      return <RotateCw className={`${cls} text-amber-500`} aria-label="retrying" />;
    case "skipped":
      return <SkipForward className={`${cls} text-slate-400`} aria-label="skipped" />;
    case "cancelled":
      return <Ban className={`${cls} text-slate-500`} aria-label="cancelled" />;
    default:
      return <Circle className={`${cls} text-slate-300`} aria-label="pending" />;
  }
}

export function fmtDuration(ms?: number | null): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function fmtTime(ms?: number | null): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString();
}

export function timeAgo(ms?: number | null): string {
  if (!ms) return "—";
  const diff = Date.now() - ms;
  const abs = Math.abs(diff);
  const suffix = diff < 0 ? "from now" : "ago";
  if (abs < 45000) return "just now";
  if (abs < 3600000) {
    const n = Math.floor(abs / 60000);
    return `${n} min ${suffix}`;
  }
  if (abs < 86400000) {
    const n = Math.floor(abs / 3600000);
    return `${n} h ${suffix}`;
  }
  const n = Math.floor(abs / 86400000);
  return `${n} d ${suffix}`;
}

const WORKFLOW_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  banknote: Banknote,
  "user-plus": UserPlus,
  "shield-check": ShieldCheck,
  workflow: Workflow,
};

export function WorkflowIcon({ icon, className = "h-5 w-5" }: { icon: string; className?: string }) {
  const Icon = WORKFLOW_ICONS[icon] ?? Workflow;
  return <Icon className={className} aria-hidden />;
}

export function PageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-[#6B7189] dark:text-[#8A90AB]">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function EmptyState({
  title,
  text,
  children,
}: {
  title: string;
  text?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#6366F1]/10 text-[#6366F1]">
        <Inbox className="h-6 w-6" aria-hidden />
      </span>
      <p className="mt-1 font-medium">{title}</p>
      {text && <p className="max-w-sm text-sm text-[#6B7189] dark:text-[#8A90AB]">{text}</p>}
      {children}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-2xl bg-[#E7E9F2] dark:bg-[#23283F] ${className}`} aria-hidden />;
}

/** Current time that re-renders every 250 ms while `active` (for live timers). */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-[#E7E9F2] bg-white p-5 shadow-sm dark:border-[#23283F] dark:bg-[#12152A] ${className}`}>
      {children}
    </div>
  );
}

export function PrimaryButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { className = "", ...rest } = props;
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6366F1] focus-visible:ring-offset-2 disabled:opacity-50 ${className}`}
    />
  );
}

export function GhostButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { className = "", ...rest } = props;
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-2 rounded-xl border border-[#E7E9F2] bg-white px-3.5 py-2 text-sm font-medium transition hover:bg-[#6366F1]/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6366F1] disabled:opacity-50 dark:border-[#23283F] dark:bg-[#12152A] ${className}`}
    />
  );
}

/** Live "retrying in 1.2s" countdown driven by nextRetryAt. */
export function Countdown({ until }: { until: number | null | undefined }) {
  const now = useNow(Boolean(until));
  if (!until) return null;
  const remaining = Math.max(0, until - now);
  return <span className="tabular-nums">retrying in {(remaining / 1000).toFixed(1)}s</span>;
}

export const ACTIVE_RUN_STATUSES = ["queued", "running"];

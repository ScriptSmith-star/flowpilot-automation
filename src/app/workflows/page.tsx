"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { Trash2 } from "lucide-react";
import {
  Card,
  EmptyState,
  GhostButton,
  PageHeader,
  PrimaryButton,
  Skeleton,
  StatusBadge,
  WorkflowIcon,
  deleteJson,
  fetcher,
  postJson,
  timeAgo,
} from "@/components/shared";

type InputField = {
  name: string;
  label: string;
  type: "string" | "number" | "boolean" | "select" | "email" | "url";
  required: boolean;
  default?: string | number | boolean | null;
  options?: string[];
  help?: string;
};

type Workflow = {
  id: string;
  name: string;
  description: string;
  icon: string;
  version: number;
  stepCount: number;
  definition: { inputs: InputField[]; samples?: { label: string; input: Record<string, unknown> }[] };
  lastRun: { id: string; status: string; createdAt: number } | null;
};

function RunForm({ wf, onClose }: { wf: Workflow; onClose: () => void }) {
  const router = useRouter();
  const initial = Object.fromEntries(
    wf.definition.inputs.map((f) => [f.name, f.default ?? (f.type === "boolean" ? false : "")]),
  ) as Record<string, string | number | boolean>;
  const [values, setValues] = useState<Record<string, string | number | boolean>>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setServerError(null);
    const localErrors: Record<string, string> = {};
    for (const f of wf.definition.inputs) {
      const v = values[f.name];
      if (f.required && (v === "" || v === undefined || v === null)) localErrors[f.name] = `${f.label} is required`;
    }
    setErrors(localErrors);
    if (Object.keys(localErrors).length) return;
    setSubmitting(true);
    try {
      // Number inputs are kept as text while typing; coerce by declared type on submit.
      const input: Record<string, unknown> = {};
      for (const f of wf.definition.inputs) {
        const v = values[f.name];
        input[f.name] = f.type === "number" && v !== "" && v !== undefined ? Number(v) : v;
      }
      const { runId } = await postJson<{ runId: string }>(`/api/workflows/${wf.id}/run`, { input });
      router.push(`/runs/${runId}`);
    } catch (err) {
      const e = err as Error & { details?: unknown };
      const fieldErrors = (e.details as { fieldErrors?: Record<string, string> } | undefined)?.fieldErrors;
      if (fieldErrors) setErrors(fieldErrors);
      setServerError(e.message);
      setSubmitting(false);
    }
  }

  return (
    <div className="mt-4 space-y-3 border-t border-[#E7E9F2] pt-4 dark:border-[#23283F]">
      {wf.definition.samples && wf.definition.samples.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {wf.definition.samples.map((s) => (
            <GhostButton key={s.label} className="!px-2.5 !py-1 text-xs" onClick={() => setValues({ ...initial, ...(s.input as Record<string, string | number | boolean>) })}>
              Use sample: {s.label}
            </GhostButton>
          ))}
        </div>
      )}
      {wf.definition.inputs.map((f) => {
        const id = `${wf.id}-${f.name}`;
        const v = values[f.name];
        return (
          <div key={f.name}>
            <label htmlFor={id} className="mb-1 block text-sm font-medium">
              {f.label}
              {f.required && <span className="text-red-500"> *</span>}
            </label>
            {f.type === "select" ? (
              <select id={id} value={String(v)} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} className="w-full rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#0B0D17]">
                {f.options?.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : f.type === "boolean" ? (
              <button
                id={id}
                type="button"
                role="switch"
                aria-checked={Boolean(v)}
                onClick={() => setValues({ ...values, [f.name]: !v })}
                className={`relative h-6 w-11 shrink-0 rounded-full transition ${Boolean(v) ? "bg-[#6366F1]" : "bg-[#C6CADB] dark:bg-[#2A2F47]"}`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${Boolean(v) ? "left-[22px]" : "left-0.5"}`}
                  aria-hidden
                />
              </button>
            ) : (
              <input
                id={id}
                type={f.type === "number" ? "number" : f.type === "email" ? "email" : f.type === "url" ? "url" : "text"}
                value={String(v ?? "")}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                aria-invalid={Boolean(errors[f.name])}
                className="w-full rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#0B0D17]"
              />
            )}
            {f.help && <p className="mt-1 text-xs text-[#6B7189]">{f.help}</p>}
            {errors[f.name] && <p className="mt-1 text-xs text-red-600">{errors[f.name]}</p>}
          </div>
        );
      })}
      {serverError && <p className="text-sm text-red-600" role="alert">{serverError}</p>}
      <div className="flex gap-2">
        <PrimaryButton disabled={submitting} onClick={submit}>
          {submitting ? "Starting…" : "Run workflow"}
        </PrimaryButton>
        <GhostButton onClick={onClose}>Cancel</GhostButton>
      </div>
    </div>
  );
}

function WorkflowsInner() {
  const params = useSearchParams();
  const [openId, setOpenId] = useState<string | null>(params.get("run"));
  const [query, setQuery] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { data, error, isLoading, mutate } = useSWR<{ items: Workflow[] }>("/api/workflows", fetcher);

  const items = (data?.items ?? []).filter((w) => `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()));

  async function removeWorkflow(id: string) {
    setDeleteError(null);
    try {
      await deleteJson(`/api/workflows/${id}`);
      setConfirmDeleteId(null);
      await mutate();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete workflow");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Workflows" subtitle="Pick a workflow, fill the generated form and run it.">
        <input
          aria-label="Search workflows"
          placeholder="Search workflows…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-56 rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#12152A]"
        />
        <Link href="/workflows/new" className="rounded-xl bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:opacity-90">
          + New workflow
        </Link>
      </PageHeader>

      {error && <p className="text-sm text-red-600" role="alert">Could not load workflows: {error.message}</p>}
      {deleteError && <p className="text-sm text-red-600" role="alert">{deleteError}</p>}
      {isLoading && (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-44" />
          ))}
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {items.map((w) => (
          <Card key={w.id} className="card-lift flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#6366F1]/10 text-[#6366F1]">
                  <WorkflowIcon icon={w.icon} className="h-4.5 w-4.5" />
                </span>
                <div className="min-w-0">
                  <h2 className="truncate font-semibold">{w.name}</h2>
                  <p className="mt-1 text-sm text-[#6B7189] dark:text-[#8A90AB]">{w.description}</p>
                </div>
              </div>
              <span className="shrink-0 rounded-md bg-[#6366F1]/10 px-2 py-0.5 text-xs text-[#6366F1]">v{w.version}</span>
            </div>
            <p className="mt-3 text-xs text-[#6B7189] dark:text-[#8A90AB]">{w.stepCount} steps · {w.definition.inputs.length} inputs</p>
            <div className="mt-3 flex items-center gap-2 text-xs text-[#6B7189] dark:text-[#8A90AB]">
              Last run: {w.lastRun ? <><StatusBadge status={w.lastRun.status} /> {timeAgo(w.lastRun.createdAt)}</> : "never"}
            </div>
            <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
              <PrimaryButton onClick={() => setOpenId(openId === w.id ? null : w.id)} aria-expanded={openId === w.id}>
                Run
              </PrimaryButton>
              <Link href={`/workflows/${w.id}/edit`} className="inline-flex items-center rounded-xl border border-[#E7E9F2] px-3.5 py-2 text-sm transition hover:border-[#6366F1] dark:border-[#23283F]">
                Edit
              </Link>
              {confirmDeleteId === w.id ? (
                <span className="inline-flex items-center gap-1.5 text-sm">
                  <span className="text-red-600">Delete?</span>
                  <button type="button" onClick={() => void removeWorkflow(w.id)} className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-500">
                    Yes, delete
                  </button>
                  <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-lg border border-[#E7E9F2] px-2.5 py-1.5 text-xs dark:border-[#23283F]">
                    Keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`Delete workflow ${w.name}`}
                  title="Delete workflow (run history is kept)"
                  onClick={() => setConfirmDeleteId(w.id)}
                  className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E7E9F2] text-[#6B7189] transition hover:border-red-300 hover:text-red-600 dark:border-[#23283F] dark:text-[#8A90AB]"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
            {openId === w.id && <RunForm wf={w} onClose={() => setOpenId(null)} />}
          </Card>
        ))}
      </div>
      {data && items.length === 0 && (
        <Card>
          <EmptyState
            title={query ? "No workflows match your search" : "No workflows yet"}
            text={query ? "Try a different search term." : "Create your first workflow in the JSON editor — validation runs as you type."}
          >
            {!query && (
              <Link href="/workflows/new" className="mt-2 text-sm text-[#6366F1] hover:underline">
                Create a workflow →
              </Link>
            )}
          </EmptyState>
        </Card>
      )}
    </div>
  );
}

export default function WorkflowsPage() {
  return (
    <Suspense fallback={<div className="h-40 animate-pulse rounded-2xl bg-[#E7E9F2]" />}>
      <WorkflowsInner />
    </Suspense>
  );
}

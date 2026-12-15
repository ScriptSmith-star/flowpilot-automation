"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { Card, GhostButton, PrimaryButton, StatusBadge, fetcher, postJson, timeAgo } from "@/components/shared";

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
      const { runId } = await postJson<{ runId: string }>(`/api/workflows/${wf.id}/run`, { input: values });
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
              <input id={id} type="checkbox" checked={Boolean(v)} onChange={(e) => setValues({ ...values, [f.name]: e.target.checked })} />
            ) : (
              <input
                id={id}
                type={f.type === "number" ? "number" : f.type === "email" ? "email" : f.type === "url" ? "url" : "text"}
                value={String(v ?? "")}
                onChange={(e) => setValues({ ...values, [f.name]: f.type === "number" ? e.target.value : e.target.value })}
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
  const { data, error, isLoading } = useSWR<{ items: Workflow[] }>("/api/workflows", fetcher);

  const items = (data?.items ?? []).filter((w) => `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Workflows</h1>
          <p className="text-sm text-[#6B7189]">Pick a workflow, fill the generated form and run it.</p>
        </div>
        <div className="flex items-center gap-2">
          <input
            aria-label="Search workflows"
            placeholder="Search workflows…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-56 rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#12152A]"
          />
          <Link href="/workflows/new" className="rounded-xl bg-gradient-to-r from-[#6366F1] to-[#8B5CF6] px-4 py-2 text-sm font-medium text-white">
            New workflow
          </Link>
        </div>
      </div>

      {error && <p className="text-sm text-red-600">Could not load workflows: {error.message}</p>}
      {isLoading && <div className="h-40 animate-pulse rounded-2xl bg-[#E7E9F2] dark:bg-[#23283F]" />}

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {items.map((w) => (
          <Card key={w.id} className="flex flex-col">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-semibold">{w.name}</h2>
                <p className="mt-1 text-sm text-[#6B7189]">{w.description}</p>
              </div>
              <span className="shrink-0 rounded-md bg-[#6366F1]/10 px-2 py-0.5 text-xs text-[#6366F1]">v{w.version}</span>
            </div>
            <p className="mt-3 text-xs text-[#6B7189]">{w.stepCount} steps · {w.definition.inputs.length} inputs</p>
            <div className="mt-3 flex items-center gap-2 text-xs text-[#6B7189]">
              Last run: {w.lastRun ? <><StatusBadge status={w.lastRun.status} /> {timeAgo(w.lastRun.createdAt)}</> : "never"}
            </div>
            <div className="mt-auto flex flex-wrap gap-2 pt-4">
              <PrimaryButton onClick={() => setOpenId(openId === w.id ? null : w.id)} aria-expanded={openId === w.id}>
                Run
              </PrimaryButton>
              <Link href={`/workflows/${w.id}/edit`} className="inline-flex items-center rounded-xl border border-[#E7E9F2] px-3.5 py-2 text-sm dark:border-[#23283F]">
                Edit
              </Link>
            </div>
            {openId === w.id && <RunForm wf={w} onClose={() => setOpenId(null)} />}
          </Card>
        ))}
      </div>
      {data && items.length === 0 && <p className="text-sm text-[#6B7189]">No workflows match your search.</p>}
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

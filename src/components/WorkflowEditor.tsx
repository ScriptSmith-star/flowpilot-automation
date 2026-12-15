"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser";
import { AlertTriangle, CheckCircle2, Copy, FileJson2, Wand2 } from "lucide-react";
import {
  Card,
  GhostButton,
  PageHeader,
  PrimaryButton,
  copyText,
  fetcher,
  postJson,
  putJson,
} from "./shared";

const CodeMirror = dynamic(
  () => import("@uiw/react-codemirror").then((m) => m.default),
  {
    ssr: false,
    loading: () => (
      <textarea
        aria-label="Workflow definition JSON"
        className="h-[420px] w-full rounded-xl border border-[#E7E9F2] bg-white p-3 font-mono text-xs dark:border-[#23283F] dark:bg-[#0B0D17]"
        placeholder="Loading editor…"
        readOnly
      />
    ),
  },
);

type Issue = { path: string; message: string; severity: "error" | "warning" };
type StepTypeInfo = { type: string; label: string; icon: string; description: string };

const ICON_OPTIONS = ["workflow", "banknote", "user-plus", "shield-check", "mail", "globe", "zap", "timer"];

const TEMPLATES: Record<string, { label: string; name: string; definition: unknown }> = {
  minimal: {
    label: "Minimal — log + notify",
    name: "My first workflow",
    definition: {
      inputs: [{ name: "message", label: "Message", type: "string", required: true, default: "Hello from FlowPilot" }],
      steps: [
        { id: "say", name: "Say the message", type: "log", config: { message: "{{ input.message }}" } },
        {
          id: "tellOps",
          name: "Tell ops",
          type: "notify",
          config: { channel: "email", to: "ops@acme.example", subject: "Workflow ran", body: "{{ steps.say.output.message }}" },
        },
      ],
      output: { message: "{{ steps.say.output.message }}" },
    },
  },
  httpRetry: {
    label: "HTTP call with retry",
    name: "Call an endpoint",
    definition: {
      inputs: [{ name: "url", label: "URL", type: "url", required: true, default: "internal:/api/demo/ok" }],
      steps: [
        {
          id: "call",
          name: "Call endpoint",
          type: "http_request",
          config: { method: "GET", url: "{{ input.url }}" },
          retry: { maxAttempts: 3, backoffMs: 500, backoff: "exponential" },
          timeoutMs: 10000,
          onError: "stop",
        },
      ],
      output: { status: "{{ steps.call.output.status }}", data: "{{ steps.call.output.data }}" },
    },
  },
  transformCondition: {
    label: "Transform + condition gate",
    name: "Score and gate",
    definition: {
      inputs: [{ name: "amount", label: "Amount", type: "number", required: true, default: 12000 }],
      steps: [
        {
          id: "score",
          name: "Score amount",
          type: "transform",
          config: { expression: "{ 'tier': input.amount >= 10000 ? 'hot' : 'cold', 'amount': input.amount }" },
        },
        {
          id: "isHot",
          name: "Hot tier?",
          type: "condition",
          config: { expression: "steps.score.output.tier = 'hot'", onFalse: "skip_remaining" },
        },
        {
          id: "celebrate",
          name: "Log hot lead",
          type: "log",
          config: { message: "Hot lead of {{ steps.score.output.amount }}" },
        },
      ],
      output: { tier: "{{ steps.score.output.tier }}" },
    },
  },
};

export interface WorkflowEditInitial {
  id: string;
  name: string;
  description: string;
  icon: string;
  definition: unknown;
}

export function WorkflowEditor({ initial }: { initial?: WorkflowEditInitial }) {
  const router = useRouter();
  const editing = Boolean(initial);
  const [name, setName] = useState(initial?.name ?? "Untitled workflow");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [icon, setIcon] = useState(initial?.icon ?? "workflow");
  const [text, setText] = useState(() => JSON.stringify(initial?.definition ?? TEMPLATES.minimal.definition, null, 2));
  const [issues, setIssues] = useState<Issue[] | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [stepTypes, setStepTypes] = useState<StepTypeInfo[]>([]);
  const validateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dark = useSyncExternalStore(
    (onChange) => {
      const obs = new MutationObserver(onChange);
      obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      return () => obs.disconnect();
    },
    () => document.documentElement.classList.contains("dark"),
    () => false,
  );

  useEffect(() => {
    fetcher<{ items: StepTypeInfo[] }>("/api/step-types")
      .then((r) => setStepTypes(r.items))
      .catch(() => setStepTypes([]));
  }, []);

  const parsed = useMemo(() => {
    const errs: ParseError[] = [];
    const value = parseJsonc(text, errs, { allowTrailingComma: true });
    return { value, errs };
  }, [text]);
  const parseErrors = parsed.errs;

  useEffect(() => {
    if (validateTimer.current) clearTimeout(validateTimer.current);
    if (parsed.errs.length > 0 || parsed.value === undefined) return;
    validateTimer.current = setTimeout(async () => {
      try {
        const res = await postJson<{ valid: boolean; issues: Issue[] }>("/api/workflows/validate", { definition: parsed.value });
        setIssues(res.issues);
      } catch {
        setIssues(null);
      }
    }, 450);
    return () => {
      if (validateTimer.current) clearTimeout(validateTimer.current);
    };
  }, [parsed]);

  const errorCount = (issues?.filter((i) => i.severity === "error").length ?? 0) + (parseErrors.length > 0 ? 1 : 0);
  const canSave = errorCount === 0 && parsed.errs.length === 0 && parsed.value !== undefined && name.trim() !== "";

  async function save() {
    if (!canSave || saving) return;
    setSaving(true);
    setServerError(null);
    const payload = { name: name.trim(), description, icon, definition: parsed.value };
    try {
      if (editing) {
        await putJson(`/api/workflows/${initial!.id}`, payload);
        router.push("/workflows");
      } else {
        const created = await postJson<{ id: string }>("/api/workflows", payload);
        router.push(`/workflows?run=${created.id}`);
      }
      router.refresh();
    } catch (err) {
      const e = err as Error & { details?: unknown };
      const details = e.details as Issue[] | undefined;
      if (Array.isArray(details)) setIssues(details);
      setServerError(e.message);
      setSaving(false);
    }
  }

  function loadTemplate(key: string) {
    const t = TEMPLATES[key];
    if (!t) return;
    setText(JSON.stringify(t.definition, null, 2));
    if (!editing) setName(t.name);
    setServerError(null);
  }

  function formatJson() {
    if (parsed.value !== undefined && parsed.errs.length === 0) setText(JSON.stringify(parsed.value, null, 2));
  }

  const inputCls =
    "w-full rounded-xl border border-[#E7E9F2] bg-white px-3 py-2 text-sm dark:border-[#23283F] dark:bg-[#0B0D17]";

  return (
    <div className="space-y-6">
      <PageHeader
        title={editing ? `Edit “${initial!.name}”` : "New workflow"}
        subtitle="Describe inputs, steps and output mapping as JSON. Validation runs live — the same validator the API enforces on save."
      >
        <Link href="/docs" className="text-sm text-[#6366F1] hover:underline">
          Read the definition guide →
        </Link>
      </PageHeader>

      <div className="grid gap-6 xl:grid-cols-[1fr_300px]">
        <div className="space-y-4">
          <Card className="grid gap-4 sm:grid-cols-[1fr_180px]">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} maxLength={120} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Icon</span>
              <select value={icon} onChange={(e) => setIcon(e.target.value)} className={inputCls}>
                {ICON_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="block text-sm sm:col-span-2">
              <span className="mb-1 block font-medium">Description</span>
              <input value={description} onChange={(e) => setDescription(e.target.value)} className={inputCls} maxLength={500} placeholder="What does this workflow do?" />
            </label>
          </Card>

          <Card>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <label className="text-sm">
                <span className="sr-only">Start from a template</span>
                <select
                  aria-label="Start from a template"
                  className="rounded-xl border border-[#E7E9F2] bg-white px-2.5 py-1.5 text-sm dark:border-[#23283F] dark:bg-[#0B0D17]"
                  defaultValue=""
                  onChange={(e) => loadTemplate(e.target.value)}
                >
                  <option value="" disabled>Start from template…</option>
                  {Object.entries(TEMPLATES).map(([k, t]) => (
                    <option key={k} value={k}>{t.label}</option>
                  ))}
                </select>
              </label>
              <GhostButton onClick={formatJson} className="!px-2.5 !py-1.5 text-xs">
                <Wand2 className="h-3.5 w-3.5" aria-hidden /> Format JSON
              </GhostButton>
              <GhostButton
                className="!px-2.5 !py-1.5 text-xs"
                onClick={async () => {
                  const ok = await copyText(text);
                  setCopied(ok);
                  if (ok) setTimeout(() => setCopied(false), 1600);
                }}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden /> {copied ? "Copied" : "Copy"}
              </GhostButton>
              <span
                className={`ml-auto inline-flex items-center gap-1.5 text-xs font-medium ${
                  parseErrors.length > 0 || errorCount > 0
                    ? "text-red-600"
                    : issues
                      ? "text-green-600 dark:text-green-400"
                      : "text-[#6B7189] dark:text-[#8A90AB]"
                }`}
                role="status"
              >
                {parseErrors.length > 0 || errorCount > 0 ? (
                  <><AlertTriangle className="h-3.5 w-3.5" aria-hidden /> {parseErrors.length > 0 ? "Invalid JSON" : `${errorCount} error${errorCount === 1 ? "" : "s"}`}</>
                ) : issues ? (
                  <><CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> Valid{issues.some((i) => i.severity === "warning") ? " with warnings" : ""}</>
                ) : (
                  "Validating…"
                )}
              </span>
            </div>

            <CodeMirror value={text} onChange={setText} height="420px" theme={dark ? "dark" : "light"} extensions={[]} basicSetup={{ lineNumbers: true }} />

            {(parseErrors.length > 0 || (issues && issues.length > 0)) && (
              <ul className="mt-3 space-y-1.5 text-sm" aria-label="Validation issues">
                {parseErrors.map((e, i) => (
                  <li key={`p-${i}`} className="rounded-lg bg-red-50 px-3 py-1.5 font-mono text-xs text-red-700 dark:bg-red-950/30 dark:text-red-300">
                    JSON syntax error at offset {e.offset}: {printParseErrorCode(e.error)}{e.length > 0 ? ` (length ${e.length})` : ""}
                  </li>
                ))}
                {parseErrors.length === 0 && issues?.map((issue, i) => (
                  <li
                    key={`v-${i}`}
                    className={`rounded-lg px-3 py-1.5 text-xs ${
                      issue.severity === "error"
                        ? "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300"
                        : "bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
                    }`}
                  >
                    <span className="font-mono">{issue.path || "definition"}</span> — {issue.message}
                  </li>
                ))}
              </ul>
            )}

            {serverError && (
              <p className="mt-3 text-sm text-red-600" role="alert">{serverError}</p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <PrimaryButton disabled={!canSave || saving} onClick={() => void save()}>
                {saving ? "Saving…" : editing ? "Save changes" : "Create workflow"}
              </PrimaryButton>
              <Link href="/workflows" className="inline-flex items-center rounded-xl border border-[#E7E9F2] px-3.5 py-2 text-sm dark:border-[#23283F]">
                Cancel
              </Link>
              {!canSave && !saving && (
                <span className="self-center text-xs text-[#6B7189] dark:text-[#8A90AB]">Fix the errors above to save.</span>
              )}
            </div>
          </Card>
        </div>

        <aside className="space-y-4" aria-label="Step types and tips">
          <Card>
            <h2 className="flex items-center gap-2 font-semibold">
              <FileJson2 className="h-4 w-4 text-[#6366F1]" aria-hidden /> Step types
            </h2>
            <ul className="mt-3 space-y-3 text-sm">
              {stepTypes.map((s) => (
                <li key={s.type}>
                  <p className="font-mono text-xs font-medium text-[#6366F1]">{s.type}</p>
                  <p className="text-[#6B7189] dark:text-[#8A90AB]">{s.description}</p>
                </li>
              ))}
              {stepTypes.length === 0 && <li className="text-[#6B7189]">Loading step types…</li>}
            </ul>
          </Card>
          <Card className="text-sm leading-relaxed text-[#6B7189] dark:text-[#8A90AB]">
            <h2 className="font-semibold text-inherit">Quick reminders</h2>
            <ul className="mt-2 list-inside list-disc space-y-1">
              <li>Reference earlier steps as <code className="font-mono text-xs">{"{{ steps.<id>.output }}"}</code> and form fields as <code className="font-mono text-xs">{"{{ input.<name> }}"}</code>.</li>
              <li>Step ids are lowerCamelCase and unique.</li>
              <li>Up to 30 steps; <code className="font-mono text-xs">onError</code> is <code className="font-mono text-xs">stop | continue | fallback</code>.</li>
              <li><code className="font-mono text-xs">internal:/api/demo/…</code> URLs stay on this server.</li>
            </ul>
          </Card>
        </aside>
      </div>
    </div>
  );
}

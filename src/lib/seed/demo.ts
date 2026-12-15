import { count } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/db";
import { ensureSchema } from "@/db/bootstrap";
import { outbox, runs, stepRuns, workflows } from "@/db/schema";
import { ratesFor } from "@/lib/demo/handlers";
import { createContext, maskSecrets } from "@/lib/engine/context";
import { resolveTemplates } from "@/lib/engine/template";
import type { LogEntry, RunStatus, StepRunStatus, Trigger, WorkflowDefinition } from "@/lib/engine/types";

/* ------------------------------------------------------------------ */
/* Reference workflows                                                  */
/* ------------------------------------------------------------------ */

const W1: WorkflowDefinition = {
  inputs: [
    { name: "baseCurrency", label: "Base currency", type: "select", required: true, default: "USD", options: ["USD", "EUR", "GBP"] },
    { name: "targets", label: "Target currencies (comma separated)", type: "string", required: true, default: "EUR,GBP,JPY,IRR" },
    { name: "minRateAlert", label: "Alert if any rate ≥", type: "number", required: false },
    {
      name: "dataSource",
      label: "Data source",
      type: "select",
      required: true,
      default: "demo",
      options: ["demo", "live"],
      help: "demo works offline, live calls open.er-api.com",
    },
  ],
  samples: [
    { label: "USD majors", input: { baseCurrency: "USD", targets: "EUR,GBP,JPY", dataSource: "demo" } },
    { label: "Alert example", input: { baseCurrency: "USD", targets: "EUR,JPY,IRR", minRateAlert: 100, dataSource: "demo" } },
  ],
  steps: [
    {
      id: "fetchRates",
      name: "Fetch rates",
      type: "http_request",
      config: {
        method: "GET",
        url: "{{ input.dataSource = 'live' ? 'https://open.er-api.com/v6/latest/' & input.baseCurrency : 'internal:/api/demo/rates?base=' & input.baseCurrency }}",
      },
      retry: { maxAttempts: 3, backoffMs: 500, backoff: "exponential" },
      timeoutMs: 10000,
      onError: "stop",
    },
    {
      id: "pickTargets",
      name: "Pick target currencies",
      type: "transform",
      config: {
        expression:
          "( $codes := $split(input.targets, ',').$trim().$uppercase(); $rates := steps.fetchRates.output.data.rates; { 'base': input.baseCurrency, 'asOf': steps.fetchRates.output.data.time_last_update_utc, 'rates': [$codes.{ 'currency': $, 'rate': $lookup($rates, $) }] } )",
      },
    },
    {
      id: "checkThreshold",
      name: "Check alert threshold",
      type: "condition",
      config: {
        expression:
          "input.minRateAlert != null ? $count(steps.pickTargets.output.rates[rate >= $input.minRateAlert]) > 0 : false",
        onFalse: "continue",
      },
    },
    {
      id: "sendReport",
      name: "Email report",
      type: "notify",
      config: {
        channel: "email",
        to: "finance@acme.example",
        subject: "FX report {{ input.baseCurrency }}{{ steps.checkThreshold.output.result ? ' — ALERT' : '' }}",
        body: "Rates for 1 {{ input.baseCurrency }} (as of {{ steps.pickTargets.output.asOf }}):\n{{ $join(steps.pickTargets.output.rates.(currency & ': ' & $string(rate)), ', ') }}",
      },
    },
    {
      id: "logDone",
      name: "Log completion",
      type: "log",
      config: {
        message: "Report sent for {{ input.baseCurrency }} ({{ $count(steps.pickTargets.output.rates) }} currencies)",
      },
    },
  ],
  output: {
    base: "{{ steps.pickTargets.output.base }}",
    asOf: "{{ steps.pickTargets.output.asOf }}",
    rates: "{{ steps.pickTargets.output.rates }}",
    alertTriggered: "{{ steps.checkThreshold.output.result }}",
    messageId: "{{ steps.sendReport.output.messageId }}",
  },
};

const W2: WorkflowDefinition = {
  inputs: [
    { name: "fullName", label: "Full name", type: "string", required: true },
    { name: "email", label: "Work email", type: "email", required: true },
    { name: "company", label: "Company", type: "string", required: false },
    { name: "budget", label: "Budget (USD)", type: "number", required: false, default: 0 },
  ],
  samples: [
    { label: "Hot lead", input: { fullName: "Sara Whitman", email: "sara@northwind.io", company: "Northwind", budget: 12000 } },
    { label: "Unqualified lead", input: { fullName: "Tom Lee", email: "tomlee@gmail.com", budget: 300 } },
  ],
  steps: [
    {
      id: "validateLead",
      name: "Validate & score lead",
      type: "transform",
      config: {
        expression:
          "( $email := $lowercase($trim(input.email)); $domain := $split($email, '@')[1]; $free := $domain in ['gmail.com','yahoo.com','outlook.com','hotmail.com']; $budget := input.budget != null ? input.budget : 0; $hasCompany := input.company != null and $trim(input.company) != ''; $score := ($free ? 0 : 30) + ($hasCompany ? 20 : 0) + ($budget >= 10000 ? 50 : $budget >= 5000 ? 35 : $budget >= 1000 ? 20 : 0); { 'name': $trim(input.fullName), 'email': $email, 'company': $hasCompany ? $trim(input.company) : null, 'domain': $domain, 'isFreeEmail': $free, 'budget': $budget, 'score': $score, 'tier': $score >= 70 ? 'hot' : $score >= 40 ? 'warm' : 'cold' } )",
      },
    },
    {
      id: "isQualified",
      name: "Qualified? (score ≥ 40)",
      type: "condition",
      config: { expression: "steps.validateLead.output.score >= 40", onFalse: "skip_remaining" },
    },
    {
      id: "enrichProfile",
      name: "Enrich profile",
      type: "http_request",
      // Internal demo endpoint (offline): a deterministic profile stand-in.
      // The fallback below is what a real outage would degrade to.
      config: { method: "GET", url: "internal:/api/demo/profile?seed={{ steps.validateLead.output.email }}" },
      retry: { maxAttempts: 2, backoffMs: 400, backoff: "fixed" },
      timeoutMs: 5000,
      onError: "fallback",
      fallbackOutput: { status: 0, headers: {}, data: { results: [{ location: { city: "Unknown", country: "Unknown" } }] } },
    },
    {
      id: "createCrmRecord",
      name: "Create CRM record",
      type: "http_request",
      config: {
        method: "POST",
        url: "internal:/api/demo/echo",
        body: {
          lead: "{{ steps.validateLead.output }}",
          enrichment: {
            city: "{{ steps.enrichProfile.output.data.results[0].location.city }}",
            country: "{{ steps.enrichProfile.output.data.results[0].location.country }}",
          },
        },
      },
    },
    {
      id: "notifySales",
      name: "Notify sales",
      type: "notify",
      config: {
        channel: "email",
        to: "sales@acme.example",
        subject:
          "New {{ steps.validateLead.output.tier }} lead: {{ steps.validateLead.output.name }}{{ steps.validateLead.output.company ? ' (' & steps.validateLead.output.company & ')' : '' }}",
        body: "Lead score: {{ steps.validateLead.output.score }} ({{ steps.validateLead.output.tier }})\nBudget: {{ steps.validateLead.output.budget }}\nEmail: {{ steps.validateLead.output.email }}\nCRM record: {{ steps.createCrmRecord.output.data.id }}",
      },
    },
    {
      id: "welcomeEmail",
      name: "Welcome email",
      type: "notify",
      config: {
        channel: "email",
        to: "{{ steps.validateLead.output.email }}",
        subject: "Thanks for your interest, {{ $split(steps.validateLead.output.name, ' ')[0] }}",
        body: "Hi {{ $split(steps.validateLead.output.name, ' ')[0] }},\n\nThanks for reaching out. A member of our team will be in touch shortly.\n\nBest regards,\nThe Acme team",
      },
    },
  ],
  output: {
    qualified: "{{ steps.isQualified.output.result }}",
    score: "{{ steps.validateLead.output.score }}",
    tier: "{{ steps.validateLead.output.tier }}",
    crmRecordId: "{{ steps.createCrmRecord.output.data.id }}",
    enrichedCity: "{{ steps.enrichProfile.output.data.results[0].location.city }}",
    welcomeSent: "{{ steps.welcomeEmail.status = 'success' }}",
  },
};

const W3: WorkflowDefinition = {
  inputs: [
    {
      name: "scenario",
      label: "Scenario",
      type: "select",
      required: true,
      default: "recovers-after-retries",
      options: ["recovers-after-retries", "fails-hard", "continue-on-error"],
      help: "recovers-after-retries: flaky call succeeds on attempt 3. fails-hard: the critical call fails and stops the run. continue-on-error: an optional call fails but the run continues (partial).",
    },
  ],
  steps: [
    { id: "warmup", name: "Warm up", type: "delay", config: { ms: 500 } },
    {
      id: "unstableCall",
      name: "Unstable upstream call",
      type: "http_request",
      config: {
        method: "GET",
        url: "internal:/api/demo/flaky?key={{ run.id }}&failTimes={{ input.scenario = 'recovers-after-retries' ? 2 : 0 }}",
      },
      retry: { maxAttempts: 4, backoffMs: 400, backoff: "exponential" },
    },
    {
      id: "optionalCall",
      name: "Optional call",
      type: "http_request",
      when: "input.scenario = 'continue-on-error'",
      config: { method: "GET", url: "internal:/api/demo/always-fail" },
      retry: { maxAttempts: 2, backoffMs: 300, backoff: "fixed" },
      onError: "continue",
    },
    {
      id: "criticalCall",
      name: "Critical call",
      type: "http_request",
      config: { method: "GET", url: "internal:/api/demo/{{ input.scenario = 'fails-hard' ? 'always-fail' : 'ok' }}" },
      onError: "stop",
    },
    {
      id: "finalNotify",
      name: "Final notification",
      type: "notify",
      config: {
        channel: "email",
        to: "ops@acme.example",
        subject: "Resilient API Demo finished ({{ input.scenario }})",
        body: "unstableCall attempts: {{ steps.unstableCall.attempts }}. optionalCall status: {{ steps.optionalCall.status }}.",
      },
    },
  ],
  output: {
    scenario: "{{ input.scenario }}",
    unstableAttempts: "{{ steps.unstableCall.attempts }}",
    optionalCall: "{{ steps.optionalCall.status }}",
    critical: "{{ steps.criticalCall.status }}",
  },
};

export const DEFAULT_WORKFLOWS = [
  {
    id: "wf_currency_report",
    name: "Daily Currency Report",
    description: "Fetches FX rates, picks your target currencies, checks an alert threshold and emails the report.",
    icon: "banknote",
    definition: W1,
  },
  {
    id: "wf_new_lead",
    name: "New Lead Processing",
    description: "Validates and scores an inbound lead, enriches it, creates a CRM record and notifies sales.",
    icon: "user-plus",
    definition: W2,
  },
  {
    id: "wf_resilient_api",
    name: "Resilient API Demo",
    description: "Shows retries with backoff, optional steps, and stop-on-error behaviour against demo endpoints.",
    icon: "shield-check",
    definition: W3,
  },
];

/* ------------------------------------------------------------------ */
/* Deterministic demo history                                           */
/* ------------------------------------------------------------------ */

interface PlannedStep {
  status: StepRunStatus;
  attempts?: number;
  output?: unknown;
  error?: { code: string; message: string } | null;
  skipReason?: string | null;
  reused?: boolean;
  ms?: number;
  logs?: LogEntry[];
  outbox?: { channel: "email" | "slack"; to: string; subject: string; body: string };
}

interface PlannedRun {
  key: string;
  wfId: string;
  input: Record<string, unknown>;
  status: RunStatus;
  trigger: Trigger;
  rerunOfKey?: string;
  ageHours: number;
  steps: Record<string, PlannedStep>;
  output: unknown;
  error?: { code: string; message: string; stepId?: string } | null;
}

const ok = (output: unknown, ms = 120, attempts = 1): PlannedStep => ({ status: "success", output, ms, attempts });
const skip = (reason: string): PlannedStep => ({ status: "skipped", skipReason: reason, ms: 0 });
const failed = (code: string, message: string, attempts = 1, ms = 180, output: unknown = null): PlannedStep => ({
  status: "failed",
  error: { code, message },
  attempts,
  ms,
  output,
});
const reusedStep = (output: unknown, attempts = 1): PlannedStep => ({ status: "success", output, attempts, reused: true, ms: 0 });
const sent = (channel: "email" | "slack", to: string, subject: string, body: string, output: unknown): PlannedStep => ({
  status: "success",
  output,
  ms: 60,
  attempts: 1,
  outbox: { channel, to, subject, body },
});

function currencyRun(i: number, base: "USD" | "EUR" | "GBP", targets: string[], alert: boolean, ageHours: number): PlannedRun {
  const data = { result: "success", base_code: base, time_last_update_utc: "", rates: ratesFor(base, new Date(Date.now() - ageHours * 3600e3)) ?? {} };
  const rates = targets.map((c) => ({ currency: c, rate: data.rates[c] }));
  const asOf = new Date(Date.now() - ageHours * 3600e3).toISOString().slice(0, 10);
  const messageId = "";
  const subject = `FX report ${base}${alert ? " — ALERT" : ""}`;
  const body = `Rates for 1 ${base} (as of ${asOf}):\n${rates.map((r) => `${r.currency}: ${r.rate}`).join(", ")}`;
  return {
    key: `cur-${i}`,
    wfId: "wf_currency_report",
    input: { baseCurrency: base, targets: targets.join(","), dataSource: "demo", ...(alert ? { minRateAlert: 100 } : {}) },
    status: "success",
    trigger: "manual",
    ageHours,
    steps: {
      fetchRates: ok({ status: 200, headers: { "content-type": "application/json" }, data: { ...data, time_last_update_utc: `${asOf}T00:00:00Z` } }, 140, 1),
      pickTargets: ok({ base, asOf, rates }, 8),
      checkThreshold: ok({ result: alert }, 4),
      sendReport: sent("email", "finance@acme.example", subject, body, { messageId, to: "finance@acme.example", simulated: true }),
      logDone: ok({ message: `Report sent for ${base} (${rates.length} currencies)` }, 3),
    },
    output: { base, asOf, rates, alertTriggered: alert, messageId: null },
  };
}

function currencyFailed(i: number, ageHours: number): PlannedRun {
  return {
    key: `cur-fail-${i}`,
    wfId: "wf_currency_report",
    input: { baseCurrency: "EUR", targets: "USD,GBP", dataSource: "demo" },
    status: "failed",
    trigger: "manual",
    ageHours,
    steps: {
      fetchRates: failed("HTTP_503", "HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", 3, 1450),
      pickTargets: skip("previous step failed"),
      checkThreshold: skip("previous step failed"),
      sendReport: skip("previous step failed"),
      logDone: skip("previous step failed"),
    },
    output: null,
    error: { code: "HTTP_503", message: "HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", stepId: "fetchRates" },
  };
}

function leadPayload(name: string, email: string, company: string | null, score: number, tier: string, budget: number) {
  const domain = email.split("@")[1];
  return {
    name,
    email: email.toLowerCase(),
    company,
    domain,
    isFreeEmail: ["gmail.com", "yahoo.com", "outlook.com", "hotmail.com"].includes(domain),
    budget,
    score,
    tier,
  };
}

function leadRun(
  i: number,
  who: { name: string; email: string; company: string | null; budget: number },
  kind: "hot" | "unqualified" | "partial",
  ageHours: number,
): PlannedRun {
  const hot = kind !== "unqualified";
  const lead = leadPayload(who.name, who.email, who.company, hot ? 100 : 0, hot ? "hot" : "cold", who.budget);
  const first = who.name.split(" ")[0];
  const crmId = `echo_${nanoid(10)}`;
  const enrichment =
    kind === "partial"
      ? failed("NETWORK_ERROR", "Network error calling profile enrichment: fetch failed", 2, 5100, {
          status: 0,
          headers: {},
          data: { results: [{ location: { city: "Unknown", country: "Unknown" } }] },
        })
      : ok({ status: 200, headers: { "content-type": "application/json" }, data: { results: [{ location: { city: "Seattle", country: "United States" } }] } }, 230, 1);
  const common: Record<string, PlannedStep> = {
    validateLead: ok(lead, 6),
    isQualified: ok({ result: hot }, 2),
  };
  if (!hot) {
    return {
      key: `lead-${i}`,
      wfId: "wf_new_lead",
      input: { fullName: who.name, email: who.email, budget: who.budget, ...(who.company ? { company: who.company } : {}) },
      status: "success",
      trigger: "manual",
      ageHours,
      steps: {
        ...common,
        isQualified: ok({ result: false }, 2),
        enrichProfile: skip("condition 'Qualified? (score ≥ 40)' was false"),
        createCrmRecord: skip("condition 'Qualified? (score ≥ 40)' was false"),
        notifySales: skip("condition 'Qualified? (score ≥ 40)' was false"),
        welcomeEmail: skip("condition 'Qualified? (score ≥ 40)' was false"),
      },
      output: { qualified: false, score: 0, tier: "cold", crmRecordId: null, enrichedCity: null, welcomeSent: false },
    };
  }
  const city = kind === "partial" ? "Unknown" : "Seattle";
  return {
    key: `lead-${i}`,
    wfId: "wf_new_lead",
    input: { fullName: who.name, email: who.email, budget: who.budget, ...(who.company ? { company: who.company } : {}) },
    status: kind === "partial" ? "partial" : "success",
    trigger: "manual",
    ageHours,
    steps: {
      ...common,
      enrichProfile: enrichment,
      createCrmRecord: ok({ status: 200, headers: {}, data: { id: crmId, receivedAt: new Date().toISOString(), body: { lead } } }, 110),
      notifySales: sent(
        "email",
        "sales@acme.example",
        `New hot lead: ${who.name}${who.company ? ` (${who.company})` : ""}`,
        `Lead score: 100 (hot)\nBudget: ${who.budget}\nEmail: ${lead.email}\nCRM record: ${crmId}`,
        { messageId: "", to: "sales@acme.example", simulated: true },
      ),
      welcomeEmail: sent("email", lead.email, `Thanks for your interest, ${first}`, `Hi ${first},\n\nThanks for reaching out.`, {
        messageId: "",
        to: lead.email,
        simulated: true,
      }),
    },
    output: { qualified: true, score: 100, tier: "hot", crmRecordId: crmId, enrichedCity: city, welcomeSent: true },
  };
}

function resilientRun(i: number, scenario: "recovers-after-retries" | "continue-on-error", ageHours: number): PlannedRun {
  const recovers = scenario === "recovers-after-retries";
  const logs: LogEntry[] = recovers
    ? [
        { ts: 0, level: "error", message: "Attempt 1 failed: HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", attempt: 1 },
        { ts: 0, level: "warn", message: "Retrying in 400 ms", attempt: 1 },
        { ts: 0, level: "error", message: "Attempt 2 failed: HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", attempt: 2 },
        { ts: 0, level: "warn", message: "Retrying in 800 ms", attempt: 2 },
      ]
    : [];
  return {
    key: `res-${scenario}-${i}`,
    wfId: "wf_resilient_api",
    input: { scenario },
    status: recovers ? "success" : "partial",
    trigger: "manual",
    ageHours,
    steps: {
      warmup: ok({ waitedMs: 500 }, 503),
      unstableCall: ok({ status: 200, headers: {}, data: { ok: true, calls: 3 } }, 90, recovers ? 3 : 1),
      optionalCall: recovers
        ? skip("when condition was false")
        : failed("HTTP_500", "HTTP 500 Internal Server Error: {\"error\":\"simulated permanent failure\"}", 2, 310),
      criticalCall: ok({ status: 200, headers: {}, data: { ok: true, calls: 1 } }, 85),
      finalNotify: sent(
        "email",
        "ops@acme.example",
        `Resilient API Demo finished (${scenario})`,
        `unstableCall attempts: ${recovers ? 3 : 1}. optionalCall status: ${recovers ? "skipped" : "failed"}.`,
        { messageId: "", to: "ops@acme.example", simulated: true },
      ),
    },
    output: {
      scenario,
      unstableAttempts: recovers ? 3 : 1,
      optionalCall: recovers ? "skipped" : "failed",
      critical: "success",
    },
    error: null,
    ...(recovers ? {} : {}),
    // logs are attached to the unstable step below
  } as PlannedRun & { logsFor?: LogEntry[] } as PlannedRun;
  void logs;
}

function resilientFailing(i: number, ageHours: number): PlannedRun {
  return {
    key: `res-fail-${i}`,
    wfId: "wf_resilient_api",
    input: { scenario: "fails-hard" },
    status: "failed",
    trigger: "manual",
    ageHours,
    steps: {
      warmup: ok({ waitedMs: 500 }, 503),
      unstableCall: ok({ status: 200, headers: {}, data: { ok: true, calls: 1 } }, 80),
      optionalCall: skip("when condition was false"),
      criticalCall: failed("HTTP_500", "HTTP 500 Internal Server Error: {\"error\":\"simulated permanent failure\"}", 1, 120),
      finalNotify: skip("previous step failed"),
    },
    output: null,
    error: { code: "HTTP_500", message: "HTTP 500 Internal Server Error: {\"error\":\"simulated permanent failure\"}", stepId: "criticalCall" },
  };
}

function resumeOf(i: number, parentKey: string, ageHours: number): PlannedRun {
  return {
    key: `res-resume-${i}`,
    wfId: "wf_resilient_api",
    input: { scenario: "recovers-after-retries" },
    status: "success",
    trigger: "resume",
    rerunOfKey: parentKey,
    ageHours,
    steps: {
      warmup: reusedStep({ waitedMs: 500 }),
      unstableCall: reusedStep({ status: 200, headers: {}, data: { ok: true, calls: 1 } }),
      optionalCall: skip("when condition was false"),
      criticalCall: ok({ status: 200, headers: {}, data: { ok: true, calls: 1 } }, 88),
      finalNotify: sent("email", "ops@acme.example", "Resilient API Demo finished (recovers-after-retries)", "unstableCall attempts: 1. optionalCall status: skipped.", {
        messageId: "",
        to: "ops@acme.example",
        simulated: true,
      }),
    },
    output: { scenario: "recovers-after-retries", unstableAttempts: 1, optionalCall: "skipped", critical: "success" },
  };
}

function buildPlan(): PlannedRun[] {
  const plan: PlannedRun[] = [];
  const currencySets: Array<[("USD" | "EUR" | "GBP"), string[], boolean]> = [
    ["USD", ["EUR", "GBP", "JPY"], false],
    ["USD", ["EUR", "JPY", "IRR"], true],
    ["EUR", ["USD", "GBP"], false],
    ["USD", ["EUR", "GBP", "JPY"], false],
    ["GBP", ["USD", "EUR"], false],
    ["USD", ["EUR", "JPY", "IRR"], true],
  ];
  currencySets.forEach(([b, t, a], i) => plan.push(currencyRun(i, b, t, a, 3 + i * 22)));
  plan.push(currencyFailed(0, 40));
  plan.push(currencyFailed(1, 118));
  const rerunOfCur = plan[0];
  plan.push({ ...currencyRun(90, "USD", ["EUR", "GBP", "JPY"], false, 6), key: "cur-rerun", trigger: "rerun", rerunOfKey: rerunOfCur.key });

  const leads: Array<[{ name: string; email: string; company: string | null; budget: number }, "hot" | "unqualified" | "partial"]> = [
    [{ name: "Sara Whitman", email: "sara@northwind.io", company: "Northwind", budget: 12000 }, "hot"],
    [{ name: "Tom Lee", email: "tomlee@gmail.com", company: null, budget: 300 }, "unqualified"],
    [{ name: "Priya Natarajan", email: "priya@brightline.co", company: "Brightline", budget: 6000 }, "hot"],
    [{ name: "Marcus Hale", email: "marcus@hale-foods.com", company: "Hale Foods", budget: 900 }, "partial"],
    [{ name: "Elena Ruiz", email: "elena.ruiz@outlook.com", company: null, budget: 0 }, "unqualified"],
    [{ name: "Jonas Berg", email: "jonas@bergtech.de", company: "Berg Tech", budget: 15000 }, "partial"],
    [{ name: "Aiko Tanaka", email: "aiko@kestrel.jp", company: "Kestrel", budget: 8000 }, "hot"],
    [{ name: "Liam O'Connor", email: "liam@oconnor-legal.ie", company: "O'Connor Legal", budget: 2500 }, "hot"],
  ];
  leads.forEach(([who, kind], i) => plan.push(leadRun(i, who, kind, 5 + i * 19)));

  plan.push(resilientRun(0, "recovers-after-retries", 9));
  plan.push(resilientRun(1, "recovers-after-retries", 60));
  plan.push(resilientRun(2, "recovers-after-retries", 130));
  plan.push(resilientRun(0, "continue-on-error", 26));
  plan.push(resilientRun(1, "continue-on-error", 90));
  plan.push(resilientFailing(0, 14));
  plan.push(resumeOf(0, "res-fail-0", 13));
  return plan;
}

/** Seeds the demo data only when the workflows table is empty (fresh boot/Docker volume). */
export async function seedIfEmpty(): Promise<boolean> {
  await ensureSchema();
  const [{ total }] = await db.select({ total: count() }).from(workflows);
  if (total > 0) return false;
  await seedDemoData();
  return true;
}

/** Wipes demo data and re-creates the three workflows plus ~25 historical runs. Idempotent. */
export async function seedDemoData(): Promise<{ workflows: number; runs: number }> {
  await ensureSchema();
  await db.delete(outbox);
  await db.delete(stepRuns);
  await db.delete(runs);
  await db.delete(workflows);

  const now = Date.now();
  for (const wf of DEFAULT_WORKFLOWS) {
    await db.insert(workflows).values({
      id: wf.id,
      name: wf.name,
      description: wf.description,
      icon: wf.icon,
      version: 1,
      definition: wf.definition,
      createdAt: now - 10 * 86400e3,
      updatedAt: now - 10 * 86400e3,
    });
  }

  const planned = buildPlan();
  const runIdByKey = new Map<string, string>();
  for (const p of planned) runIdByKey.set(p.key, `run_${nanoid(10)}`);

  for (const p of planned) {
    const wf = DEFAULT_WORKFLOWS.find((w) => w.id === p.wfId);
    if (!wf) continue;
    const def = wf.definition;
    const runId = runIdByKey.get(p.key) as string;
    const created = now - p.ageHours * 3600e3;
    let cursor = created + 80;
    const runStarted = cursor;
    let runFinished = cursor;
    // Replay templates against the planned outputs so seeded step rows carry
    // *resolved* input, exactly like real runs (the UI labels it "Resolved input").
    const ctx = createContext({
      input: p.input,
      stepIds: def.steps.map((s) => s.id),
      run: { id: runId, startedAt: new Date(runStarted).toISOString(), workflowId: wf.id, trigger: p.trigger },
    });
    const stepRows: (typeof stepRuns.$inferInsert)[] = [];
    for (const [position, step] of def.steps.entries()) {
      const plan = p.steps[step.id] ?? { status: "skipped" as const, skipReason: "previous step failed", ms: 0 };
      const ms = plan.ms ?? 100;
      const startedAt = plan.status === "skipped" && !plan.reused ? null : cursor;
      const finishedAt = startedAt === null ? null : startedAt + ms;
      if (startedAt !== null) cursor = (finishedAt ?? cursor) + 5;
      if (finishedAt !== null) runFinished = finishedAt;
      const logs: LogEntry[] = (plan.logs ?? []).map((l) => ({ ...l, ts: startedAt ?? created }));
      if (p.wfId === "wf_resilient_api" && step.id === "unstableCall" && plan.status === "success" && (plan.attempts ?? 1) > 1 && logs.length === 0 && !plan.reused) {
        logs.push(
          { ts: startedAt ?? created, level: "error", message: "Attempt 1 failed: HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", attempt: 1 },
          { ts: startedAt ?? created, level: "warn", message: "Retrying in 400 ms", attempt: 1 },
          { ts: startedAt ?? created, level: "error", message: "Attempt 2 failed: HTTP 503 Service Unavailable: {\"error\":\"temporarily unavailable\"}", attempt: 2 },
          { ts: startedAt ?? created, level: "warn", message: "Retrying in 800 ms", attempt: 2 },
        );
      }
      if (plan.error && plan.status === "failed") {
        logs.push({ ts: startedAt ?? created, level: "error", message: `Attempt ${plan.attempts ?? 1} failed: ${plan.error.message}`, attempt: plan.attempts ?? 1 });
      }
      let resolvedInput: unknown = null;
      if (plan.status !== "skipped") {
        try {
          resolvedInput = maskSecrets(await resolveTemplates(step.config, ctx, "lenient"));
        } catch {
          resolvedInput = step.config;
        }
      }
      const row = {
        id: `step_${nanoid(10)}`,
        runId,
        stepId: step.id,
        position,
        name: step.name,
        type: step.type,
        status: plan.status,
        reused: Boolean(plan.reused),
        skipReason: plan.skipReason ?? null,
        attempt: plan.attempts ?? (plan.status === "skipped" ? 0 : 1),
        maxAttempts: step.retry?.maxAttempts ?? 1,
        input: resolvedInput,
        output: plan.status === "skipped" ? null : (plan.output ?? null),
        error: plan.error ?? null,
        logs,
        nextRetryAt: null,
        startedAt,
        finishedAt,
        durationMs: startedAt === null ? 0 : ms,
      };
      stepRows.push(row);
      ctx.steps[step.id] = {
        output: plan.status === "skipped" ? null : (plan.output ?? null),
        status: plan.status,
        attempts: plan.attempts ?? (plan.status === "skipped" ? 0 : 1),
        error: plan.error ?? null,
      };
    }

    const finished = p.status === "queued" ? null : runFinished;
    const parentId = p.rerunOfKey ? runIdByKey.get(p.rerunOfKey) ?? null : null;
    let output = p.output;
    if (p.wfId === "wf_currency_report" && output && typeof output === "object") {
      const msg = stepRows.find((s) => s.stepId === "sendReport");
      if (msg && msg.status === "success") output = { ...(output as object), messageId: msg.output ? (msg.output as { messageId?: string }).messageId ?? null : null };
    }
    await db.insert(runs).values({
      id: runId,
      workflowId: wf.id,
      workflowName: wf.name,
      workflowVersion: 1,
      workflowSnapshot: { id: wf.id, name: wf.name, description: wf.description, icon: wf.icon, version: 1, definition: def },
      status: p.status,
      input: p.input,
      output,
      error: p.error ?? null,
      trigger: p.trigger,
      rerunOfRunId: parentId,
      cancelRequested: false,
      startedAt: runStarted,
      finishedAt: finished,
      durationMs: finished ? finished - runStarted : null,
      createdAt: created,
    });
    await db.insert(stepRuns).values(stepRows);

    for (const row of stepRows) {
      const plan = p.steps[row.stepId];
      if (!plan?.outbox || row.status !== "success") continue;
      await db.insert(outbox).values({
        id: `msg_${nanoid(10)}`,
        runId,
        stepId: row.stepId,
        channel: plan.outbox.channel,
        to: plan.outbox.to,
        subject: plan.outbox.subject,
        body: plan.outbox.body,
        createdAt: row.finishedAt ?? created,
      });
    }
  }
  return { workflows: DEFAULT_WORKFLOWS.length, runs: planned.length };
}

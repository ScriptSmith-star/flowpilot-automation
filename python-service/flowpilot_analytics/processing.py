"""Pure data-processing core for FlowPilot Analytics.

Everything in this module is framework-free (no FastAPI, no I/O) so it can be
unit-tested in isolation and reused from the CLI, the HTTP API, or any other
Python code. Inputs are plain dicts/lists — the same shapes the FlowPilot
SQLite database and workflow JSON produce.
"""

from __future__ import annotations

import json
import math
import re
from collections import Counter
from datetime import datetime, timezone
from typing import Any, Iterable

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
NUMERIC_FIELDS = {"budget", "amount", "score", "rate", "price", "qty", "quantity"}
FINISHED = {"success", "failed", "partial", "cancelled"}


# --------------------------------------------------------------------------
# Record cleaning (dedupe / trim / coerce / validate)
# --------------------------------------------------------------------------

def _coerce_number(value: Any) -> Any:
    """'12000' -> 12000, '12.5' -> 12.5, anything else unchanged."""
    if not isinstance(value, str):
        return value
    text = value.strip()
    if not re.fullmatch(r"-?\d+(\.\d+)?", text):
        return value
    return float(text) if "." in text else int(text)


def clean_records(
    records: Iterable[dict[str, Any]],
    dedupe_key: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Clean a list of JSON records.

    Rules (all counted in the returned stats):
    - string values are trimmed; ``email`` values are lower-cased;
    - records whose ``email`` field is present but invalid are dropped;
    - known numeric fields given as strings are coerced to int/float;
    - when ``dedupe_key`` is given, later records repeating an earlier
      value of that key are dropped (first occurrence wins).
    """
    cleaned: list[dict[str, Any]] = []
    seen: set[Any] = set()
    stats = {"input": 0, "output": 0, "dropped_invalid_email": 0, "dropped_duplicates": 0, "coerced_numbers": 0}

    for record in records:
        stats["input"] += 1
        row: dict[str, Any] = {}
        for key, value in record.items():
            if isinstance(value, str):
                value = value.strip()
                if key == "email":
                    value = value.lower()
                if key in NUMERIC_FIELDS:
                    coerced = _coerce_number(value)
                    if coerced is not value and not isinstance(value, (int, float)):
                        stats["coerced_numbers"] += 1
                    value = coerced
            row[key] = value

        email = row.get("email")
        if email is not None and not (isinstance(email, str) and EMAIL_RE.match(email)):
            stats["dropped_invalid_email"] += 1
            continue

        if dedupe_key is not None:
            marker = row.get(dedupe_key)
            if marker is not None:
                if marker in seen:
                    stats["dropped_duplicates"] += 1
                    continue
                seen.add(marker)

        cleaned.append(row)

    stats["output"] = len(cleaned)
    return cleaned, stats


# --------------------------------------------------------------------------
# Currency conversion (rates are "units per 1 USD", like the demo table)
# --------------------------------------------------------------------------

def convert_amount(amount: float, from_code: str, to_code: str, rates: dict[str, float]) -> dict[str, Any]:
    """Convert ``amount`` between currencies given a per-USD rate table."""
    if not math.isfinite(amount):
        raise ValueError("amount must be a finite number")
    if amount < 0:
        raise ValueError("amount must not be negative")
    for code in (from_code, to_code):
        if code not in rates:
            raise ValueError(f"unsupported currency code: {code}")
        if rates[code] <= 0:
            raise ValueError(f"rate for {code} must be positive")
    rate = rates[to_code] / rates[from_code]
    result = amount * rate
    return {
        "amount": amount,
        "from": from_code,
        "to": to_code,
        "rate": round(rate, 6),
        "result": round(result, 2 if to_code in {"IRR", "JPY", "KRW"} else 4),
    }


# --------------------------------------------------------------------------
# Run-history analytics over FlowPilot's own tables
# --------------------------------------------------------------------------

def _percentile(values: list[float], pct: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    rank = max(0, math.ceil(pct / 100 * len(ordered)) - 1)
    return ordered[rank]


def summarise_runs(runs: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate run rows ({workflow_name,status,duration_ms,created_at})."""
    rows = list(runs)
    by_status: Counter[str] = Counter(str(r.get("status", "unknown")) for r in rows)
    finished = [r for r in rows if r.get("status") in FINISHED]
    succeeded = [r for r in finished if r.get("status") in {"success", "partial"}]
    durations = [float(r["duration_ms"]) for r in rows if isinstance(r.get("duration_ms"), (int, float))]

    per_workflow: dict[str, dict[str, Any]] = {}
    for name in sorted({str(r.get("workflow_name", "?")) for r in rows}):
        mine = [r for r in rows if str(r.get("workflow_name", "?")) == name]
        mine_finished = [r for r in mine if r.get("status") in FINISHED]
        mine_ok = [r for r in mine_finished if r.get("status") in {"success", "partial"}]
        mine_durations = [float(r["duration_ms"]) for r in mine if isinstance(r.get("duration_ms"), (int, float))]
        per_workflow[name] = {
            "runs": len(mine),
            "success_rate": round(len(mine_ok) / len(mine_finished), 4) if mine_finished else 0.0,
            "avg_duration_ms": round(sum(mine_durations) / len(mine_durations)) if mine_durations else None,
        }

    per_day: Counter[str] = Counter()
    for r in rows:
        created = r.get("created_at")
        if isinstance(created, (int, float)):
            day = datetime.fromtimestamp(created / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
            per_day[day] += 1

    return {
        "total_runs": len(rows),
        "by_status": dict(sorted(by_status.items())),
        "success_rate": round(len(succeeded) / len(finished), 4) if finished else 0.0,
        "avg_duration_ms": round(sum(durations) / len(durations)) if durations else None,
        "p95_duration_ms": round(_percentile(durations, 95)) if durations else None,
        "per_workflow": per_workflow,
        "per_day": dict(sorted(per_day.items())),
    }


def failure_breakdown(step_runs: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Count failed step runs by error code (tolerates malformed error JSON)."""
    counts: Counter[tuple[str, str]] = Counter()
    for row in step_runs:
        if row.get("status") != "failed":
            continue
        code = "UNKNOWN"
        raw = row.get("error")
        if isinstance(raw, str) and raw:
            try:
                parsed = json.loads(raw)
                if isinstance(parsed, dict) and isinstance(parsed.get("code"), str):
                    code = parsed["code"]
            except (ValueError, TypeError):
                code = "UNKNOWN"
        elif isinstance(raw, dict) and isinstance(raw.get("code"), str):
            code = raw["code"]
        counts[(str(row.get("name", "?")), code)] += 1
    return [
        {"step": step, "code": code, "count": n}
        for (step, code), n in counts.most_common()
    ]


def format_report_markdown(summary: dict[str, Any], failures: list[dict[str, Any]]) -> str:
    """Render a compact Markdown report (used by the CLI)."""
    lines = [
        "# FlowPilot analytics report",
        "",
        f"- Total runs: **{summary['total_runs']}**",
        f"- Success rate (finished runs): **{summary['success_rate'] * 100:.1f}%**",
        f"- Avg duration: **{summary['avg_duration_ms']} ms** (p95: {summary['p95_duration_ms']} ms)",
        "",
        "## By status",
        "",
        "| Status | Runs |",
        "| --- | ---: |",
    ]
    for status, n in summary["by_status"].items():
        lines.append(f"| {status} | {n} |")
    lines += ["", "## Per workflow", "", "| Workflow | Runs | Success rate | Avg duration (ms) |", "| --- | ---: | ---: | ---: |"]
    for name, wf in summary["per_workflow"].items():
        lines.append(f"| {name} | {wf['runs']} | {wf['success_rate'] * 100:.1f}% | {wf['avg_duration_ms']} |")
    if failures:
        lines += ["", "## Top step failures", "", "| Step | Error code | Count |", "| --- | --- | ---: |"]
        for f in failures[:10]:
            lines.append(f"| {f['step']} | {f['code']} | {f['count']} |")
    lines.append("")
    return "\n".join(lines)

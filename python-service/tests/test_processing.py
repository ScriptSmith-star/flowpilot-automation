"""Unit tests for the pure processing core (no I/O, no framework)."""

import pytest

from flowpilot_analytics.processing import (
    clean_records,
    convert_amount,
    failure_breakdown,
    summarise_runs,
)


# --- clean_records ---------------------------------------------------------

def test_clean_trims_lowercases_and_coerces():
    records, stats = clean_records([
        {"fullName": "  Sara Whitman ", "email": " SARA@Northwind.IO ", "budget": "12000"},
    ])
    assert records == [{"fullName": "Sara Whitman", "email": "sara@northwind.io", "budget": 12000}]
    assert stats["coerced_numbers"] == 1
    assert stats["dropped_invalid_email"] == 0


def test_clean_drops_invalid_email_and_duplicates():
    records, stats = clean_records([
        {"email": "a@b.co", "budget": 1},
        {"email": "nope", "budget": 2},
        {"email": "a@b.co", "budget": 3},
        {"email": "c@d.co", "budget": 4},
    ], dedupe_key="email")
    assert [r["budget"] for r in records] == [1, 4]
    assert stats == {"input": 4, "output": 2, "dropped_invalid_email": 1, "dropped_duplicates": 1, "coerced_numbers": 0}


def test_clean_keeps_records_without_email_field():
    records, _ = clean_records([{"name": "x"}])
    assert records == [{"name": "x"}]


# --- convert_amount --------------------------------------------------------

RATES = {"USD": 1.0, "EUR": 0.92, "JPY": 151.2}


def test_convert_usd_to_eur():
    out = convert_amount(100, "USD", "EUR", RATES)
    assert out["result"] == 92.0
    assert out["rate"] == 0.92


def test_convert_cross_rate():
    out = convert_amount(92, "EUR", "JPY", RATES)
    assert out["result"] == pytest.approx(15120.0, abs=0.01)


def test_convert_rejects_unknown_and_negative():
    with pytest.raises(ValueError, match="unsupported currency"):
        convert_amount(1, "USD", "XXX", RATES)
    with pytest.raises(ValueError, match="negative"):
        convert_amount(-5, "USD", "EUR", RATES)


# --- summarise_runs --------------------------------------------------------

def _run(name, status, ms, day_offset):
    base = 1_700_000_000_000  # 2023-11-14T22:13:20Z
    return {"workflow_name": name, "status": status, "duration_ms": ms, "created_at": base + day_offset * 86_400_000}


def test_summarise_runs_rates_and_buckets():
    summary = summarise_runs([
        _run("A", "success", 100, 0),
        _run("A", "failed", 300, 0),
        _run("A", "partial", 200, 1),
        _run("B", "running", None, 1),
    ])
    assert summary["total_runs"] == 4
    assert summary["by_status"] == {"failed": 1, "partial": 1, "running": 1, "success": 1}
    # finished = 3 (success/failed/partial), ok = success+partial = 2
    assert summary["success_rate"] == pytest.approx(2 / 3, abs=0.0001)
    assert summary["avg_duration_ms"] == 200
    assert summary["p95_duration_ms"] == 300
    assert summary["per_workflow"]["A"]["runs"] == 3
    assert summary["per_workflow"]["B"]["success_rate"] == 0.0
    assert len(summary["per_day"]) == 2


def test_summarise_empty():
    summary = summarise_runs([])
    assert summary["total_runs"] == 0
    assert summary["success_rate"] == 0.0
    assert summary["avg_duration_ms"] is None


# --- failure_breakdown -----------------------------------------------------

def test_failure_breakdown_counts_and_tolerates_bad_json():
    rows = [
        {"name": "Fetch rates", "status": "failed", "error": '{"code": "HTTP_503"}'},
        {"name": "Fetch rates", "status": "failed", "error": '{"code": "HTTP_503"}'},
        {"name": "Gate", "status": "failed", "error": "not-json"},
        {"name": "Gate", "status": "success", "error": None},
    ]
    out = failure_breakdown(rows)
    assert out[0] == {"step": "Fetch rates", "code": "HTTP_503", "count": 2}
    assert {"step": "Gate", "code": "UNKNOWN", "count": 1} in out

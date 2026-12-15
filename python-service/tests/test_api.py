"""API tests via FastAPI's TestClient against a throwaway SQLite database."""

import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

from flowpilot_analytics.app import app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    db = tmp_path / "flowpilot.db"
    conn = sqlite3.connect(db)
    conn.executescript(
        """
        CREATE TABLE runs (workflow_name TEXT, status TEXT, duration_ms INTEGER, created_at INTEGER);
        CREATE TABLE step_runs (name TEXT, status TEXT, error TEXT);
        """
    )
    now = int(time.time() * 1000)
    conn.executemany(
        "INSERT INTO runs VALUES (?, ?, ?, ?)",
        [
            ("Daily Currency Report", "success", 120, now - 1000),
            ("Daily Currency Report", "success", 140, now - 2000),
            ("Resilient API Demo", "failed", 900, now - 3000),
        ],
    )
    conn.execute(
        "INSERT INTO step_runs VALUES (?, ?, ?)",
        ("Critical call", "failed", '{"code": "HTTP_500"}'),
    )
    conn.commit()
    conn.close()
    monkeypatch.setenv("FLOWPILOT_DB", str(db))
    return TestClient(app, raise_server_exceptions=False)


def test_health(client):
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["database_exists"] is True


def test_stats_reads_database(client):
    res = client.get("/stats?days=7")
    assert res.status_code == 200
    body = res.json()
    assert body["total_runs"] == 3
    assert body["by_status"]["success"] == 2
    assert body["top_failures"][0]["code"] == "HTTP_500"


def test_stats_missing_database_returns_envelope_503(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOWPILOT_DB", str(tmp_path / "missing.db"))
    client = TestClient(app, raise_server_exceptions=False)
    res = client.get("/stats")
    assert res.status_code == 503
    assert res.json()["error"]["code"] == "DATABASE_UNAVAILABLE"


def test_clean_endpoint(client):
    res = client.post("/data/clean", json={
        "dedupe_key": "email",
        "records": [
            {"email": " A@B.CO ", "budget": "42"},
            {"email": "a@b.co", "budget": 7},
            {"email": "bad", "budget": 1},
        ],
    })
    assert res.status_code == 200
    body = res.json()
    assert body["records"] == [{"email": "a@b.co", "budget": 42}]
    assert body["stats"]["dropped_duplicates"] == 1


def test_fx_convert_endpoint(client):
    res = client.post("/fx/convert", json={
        "amount": 250, "from": "USD", "to": "EUR", "rates": {"USD": 1, "EUR": 0.92},
    })
    assert res.status_code == 200
    assert res.json()["result"] == 230.0


def test_fx_convert_unknown_currency_is_400_envelope(client):
    res = client.post("/fx/convert", json={
        "amount": 1, "from": "USD", "to": "ZZZ", "rates": {"USD": 1},
    })
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "VALIDATION"


def test_analyze_runs_endpoint(client):
    res = client.post("/analyze/runs", json={"runs": [
        {"workflow_name": "A", "status": "success", "duration_ms": 50, "created_at": 1700000000000},
        {"workflow_name": "A", "status": "failed", "duration_ms": 150, "created_at": 1700000000000},
    ]})
    assert res.status_code == 200
    assert res.json()["success_rate"] == 0.5


def test_validation_envelope_on_bad_body(client):
    res = client.post("/fx/convert", json={"amount": "not-a-number"})
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION"

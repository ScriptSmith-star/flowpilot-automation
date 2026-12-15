"""FastAPI data-processing service for FlowPilot.

Run it with::

    uvicorn flowpilot_analytics.app:app --port 8000

Endpoints
---------
GET  /health          liveness + whether the FlowPilot DB is reachable
GET  /stats?days=7    run-history KPIs read (read-only) from the app database
POST /analyze/runs    summarise run rows supplied in the request body
POST /data/clean      trim / coerce / validate / dedupe JSON records
POST /fx/convert      convert an amount with a per-USD rate table

All errors use the same envelope as the main FlowPilot API:
``{"error": {"code", "message"}}``.
"""

from __future__ import annotations

import time
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from .db import DatabaseMissingError, database_path, load_failed_steps, load_runs
from .processing import clean_records, convert_amount, failure_breakdown, summarise_runs

app = FastAPI(title="FlowPilot Analytics", version="1.0.0", description="Read-only run-history analytics and data-processing utilities for FlowPilot.")


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


@app.exception_handler(ValueError)
async def _value_error_handler(_: Request, exc: ValueError) -> JSONResponse:
    return _error(400, "VALIDATION", str(exc))


@app.exception_handler(DatabaseMissingError)
async def _db_missing_handler(_: Request, exc: DatabaseMissingError) -> JSONResponse:
    return _error(503, "DATABASE_UNAVAILABLE", str(exc))


@app.exception_handler(RequestValidationError)
async def _validation_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
    first = exc.errors()[0] if exc.errors() else {}
    where = ".".join(str(p) for p in first.get("loc", []) if p != "body")
    return _error(422, "VALIDATION", f"{where}: {first.get('msg', 'invalid request')}".strip(": "))


@app.exception_handler(StarletteHTTPException)
async def _http_handler(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    code = "NOT_FOUND" if exc.status_code == 404 else "HTTP_ERROR"
    return _error(exc.status_code, code, str(exc.detail))


# --------------------------------------------------------------------------
# Models
# --------------------------------------------------------------------------

class RunRow(BaseModel):
    workflow_name: str = "?"
    status: str
    duration_ms: float | None = None
    created_at: float | None = None


class AnalyzeRunsRequest(BaseModel):
    runs: list[RunRow]


class CleanRequest(BaseModel):
    records: list[dict[str, Any]]
    dedupe_key: str | None = None


class FxConvertRequest(BaseModel):
    amount: float
    from_currency: str = Field(alias="from")
    to_currency: str = Field(alias="to")
    rates: dict[str, float]

    model_config = {"populate_by_name": True}


# --------------------------------------------------------------------------
# Endpoints
# --------------------------------------------------------------------------

@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "service": "flowpilot-analytics", "database_exists": database_path().exists()}


@app.get("/stats")
def stats(days: int = 7) -> dict[str, Any]:
    """KPIs from the FlowPilot database for the last ``days`` days (read-only)."""
    if days < 1 or days > 365:
        raise ValueError("days must be between 1 and 365")
    path = database_path()
    since_ms = int(time.time() * 1000) - days * 86_400_000
    summary = summarise_runs(load_runs(path, since_ms=since_ms))
    summary["top_failures"] = failure_breakdown(load_failed_steps(path))[:10]
    summary["window_days"] = days
    return summary


@app.post("/analyze/runs")
def analyze_runs(body: AnalyzeRunsRequest) -> dict[str, Any]:
    return summarise_runs([r.model_dump() for r in body.runs])


@app.post("/data/clean")
def clean(body: CleanRequest) -> dict[str, Any]:
    records, stats = clean_records(body.records, dedupe_key=body.dedupe_key)
    return {"records": records, "stats": stats}


@app.post("/fx/convert")
def fx_convert(body: FxConvertRequest) -> dict[str, Any]:
    return convert_amount(body.amount, body.from_currency.upper(), body.to_currency.upper(), body.rates)

"""Read-only access to the FlowPilot SQLite database.

The analytics service never writes to the application database — it opens it
with SQLite URI ``mode=ro`` so it is safe to point at a live `data/flowpilot.db`.
"""

from __future__ import annotations

import os
import sqlite3
from pathlib import Path


class DatabaseMissingError(RuntimeError):
    """Raised when the FlowPilot database file does not exist."""


def database_path(explicit: str | None = None) -> Path:
    """Resolve the DB path: argument > $FLOWPILOT_DB > ./data/flowpilot.db."""
    raw = explicit or os.environ.get("FLOWPILOT_DB") or "data/flowpilot.db"
    return Path(raw)


def _connect(path: Path) -> sqlite3.Connection:
    if not path.exists():
        raise DatabaseMissingError(
            f"FlowPilot database not found at {path} (set FLOWPILOT_DB or run the main app once to create it)"
        )
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def load_runs(path: Path, since_ms: int | None = None) -> list[dict]:
    query = "SELECT workflow_name, status, duration_ms, created_at FROM runs"
    params: tuple = ()
    if since_ms is not None:
        query += " WHERE created_at >= ?"
        params = (since_ms,)
    with _connect(path) as conn:
        return [dict(row) for row in conn.execute(query, params)]


def load_failed_steps(path: Path) -> list[dict]:
    with _connect(path) as conn:
        return [
            dict(row)
            for row in conn.execute(
                "SELECT name, status, error FROM step_runs WHERE status = 'failed'"
            )
        ]

"""SQLite record store with uniqueness on canonical URL and content hash."""

from __future__ import annotations

import csv
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from .dedupe import canonicalize_url, content_hash

SCHEMA = """
CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    canonical_url TEXT NOT NULL UNIQUE,
    content_hash TEXT NOT NULL UNIQUE,
    source_url TEXT NOT NULL,
    data TEXT NOT NULL,
    scraped_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_scraped_idx ON records (scraped_at);
"""


class RecordStore:
    def __init__(self, db_path: str | Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path))
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA)

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "RecordStore":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def insert(
        self,
        record: dict[str, Any],
        source_url: str,
        record_key: str | None = None,
    ) -> bool:
        """Insert one record. Returns False (and stores nothing) on duplicate URL or content.

        ``record_key`` distinguishes multiple records extracted from the *same*
        page (table rows, RSS items, listing cards): without it they would all
        share the page URL and only the first would survive the UNIQUE
        constraint. The crawler derives a stable key per record (its own
        url/guid/id field when present, else its position on the page), so a
        re-crawl of the same page still dedupes instead of inserting copies.
        """
        canonical = canonicalize_url(source_url)
        if record_key is not None:
            canonical = f"{canonical}#{quote(str(record_key), safe='')}"
        digest = content_hash(record)
        stored = {k: v for k, v in record.items() if not k.startswith("_")}
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        cur = self.conn.execute(
            "INSERT OR IGNORE INTO records (canonical_url, content_hash, source_url, data, scraped_at) VALUES (?, ?, ?, ?, ?)",
            (canonical, digest, source_url, json.dumps(stored, ensure_ascii=False), now),
        )
        self.conn.commit()
        return cur.rowcount == 1

    def count(self) -> int:
        return int(self.conn.execute("SELECT COUNT(*) FROM records").fetchone()[0])

    def all_records(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for row in self.conn.execute("SELECT data, source_url, scraped_at FROM records ORDER BY id"):
            data = json.loads(row["data"])
            data["_source_url"] = row["source_url"]
            data["_scraped_at"] = row["scraped_at"]
            out.append(data)
        return out

    def field_names(self) -> list[str]:
        names: list[str] = []
        seen: set[str] = set()
        for row in self.conn.execute("SELECT data FROM records ORDER BY id"):
            for key in json.loads(row["data"]).keys():
                if key not in seen:
                    seen.add(key)
                    names.append(key)
        return names

    def export_jsonl(self, path: str | Path) -> int:
        records = self.all_records()
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("w", encoding="utf-8") as fh:
            for rec in records:
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return len(records)

    def export_csv(self, path: str | Path, fields: list[str] | None = None) -> int:
        fields = fields or self.field_names()
        records = self.all_records()
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            for rec in records:
                writer.writerow({k: rec.get(k, "") for k in fields})
        return len(records)

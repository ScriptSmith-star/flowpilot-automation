"""Runnable scenario suite against the local demo server.

Each scenario is a real crawl shape (pagination+detail, JSON-LD, table,
RSS, duplicate syndication, flaky/timeout resilience) with an expected
outcome — `run_all_scenarios` asserts them, so the demo doubles as a smoke
test. Outputs land in the chosen directory as SQLite DBs + JSONL exports,
plus a combined quality report.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from bs4 import BeautifulSoup
from urllib.parse import urljoin

from .config import ScrapeConfig
from .crawler import crawl
from .extractors import (
    extract_article,
    extract_book_detail,
    extract_book_listing,
    extract_generic_text,
    extract_jsonld_products,
    extract_rss,
    extract_table,
)
from .quality import build_quality_report
from .store import RecordStore


def _demo_config(**overrides: Any) -> ScrapeConfig:
    base = {"allow_private_hosts": True, "timeout_s": 3.0, "backoff_ms": 20}
    base.update(overrides)
    return ScrapeConfig(**base)


# --- handlers ---------------------------------------------------------------

def books_handler(url: str, html: str):
    if "/books/" in url:
        return [extract_book_detail(html)], []
    items, next_url = extract_book_listing(html, url)
    follow = [i["url"] for i in items] + ([next_url] if next_url else [])
    return [], follow


def products_listing_handler(url: str, html: str):
    soup = BeautifulSoup(html, "html.parser")
    return [], [urljoin(url, a.get("href", "")) for a in soup.select("a.product")]


def product_detail_handler(url: str, html: str):
    return extract_jsonld_products(html), []


def table_handler(url: str, html: str):
    return extract_table(html, "rates"), []


def rss_handler(url: str, html: str):
    return extract_rss(html), []


def dup_listing_handler(url: str, html: str):
    soup = BeautifulSoup(html, "html.parser")
    return [], [urljoin(url, a.get("href", "")) for a in soup.select("a.article")]


def article_handler(url: str, html: str):
    return [extract_article(html)], []


def generic_handler(url: str, html: str):
    return [extract_generic_text(html)], []


# --- scenario runner ---------------------------------------------------------

def _run_one(name: str, base: str, starts: list[str], handler, out_dir: Path, config: ScrapeConfig):
    store = RecordStore(out_dir / f"{name}.db")
    try:
        result = crawl([urljoin(base, s) for s in starts], handler, store, config)
        report = build_quality_report(result, store)
        exported = store.export_jsonl(out_dir / f"{name}.jsonl")
        return result, report, exported
    finally:
        store.close()


def run_all_scenarios(base_url: str, out_dir: str | Path) -> dict[str, Any]:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    summary: dict[str, Any] = {}
    markdown_parts: list[str] = []

    def record(name, starts, handler, config, expect_records):
        result, report, exported = _run_one(name, base_url, starts, handler, out, config)
        markdown_parts.append(report.render_markdown(title=f"Scenario: {name}"))
        summary[name] = {
            "records_expected": expect_records,
            "records_saved": result.records_saved,
            "exported_jsonl": exported,
            "duplicates_skipped": result.duplicates_skipped,
            "pages_fetched": result.pages_fetched,
            "errors_by_code": result.errors_by_code,
            "field_completeness": {k: round(v, 1) for k, v in report.field_completeness.items()},
            "ok": result.records_saved == expect_records,
        }
        return result

    record("books", ["/books?page=1"], books_handler, _demo_config(), expect_records=12)
    record("products", ["/products"], lambda u, h: products_listing_handler(u, h) if "/product/" not in u else product_detail_handler(u, h), _demo_config(), expect_records=3)
    record("table", ["/table"], table_handler, _demo_config(), expect_records=5)
    record("rss", ["/feed.xml"], rss_handler, _demo_config(), expect_records=4)
    record("duplicates", ["/dup"], lambda u, h: dup_listing_handler(u, h) if "/article/" not in u else article_handler(u, h), _demo_config(), expect_records=2)

    resilience = record(
        "resilience",
        ["/flaky?key=demo-scenario&failTimes=2", "/slow?ms=2000", "/no-such-page"],
        generic_handler,
        _demo_config(timeout_s=0.3, max_retries=2),
        expect_records=1,
    )
    summary["resilience"]["errors_by_code"] = resilience.errors_by_code

    (out / "quality-report.md").write_text(
        "# SignalForge demo — quality report\n\n" + "\n---\n\n".join(markdown_parts),
        encoding="utf-8",
    )

    failures = [name for name, s in summary.items() if not s["ok"]]
    if resilience.errors_by_code.get("TIMEOUT") != 1 or resilience.errors_by_code.get("HTTP_404") != 1:
        failures.append("resilience(error-codes)")
    summary["_ok"] = not failures
    summary["_failed_scenarios"] = failures
    return summary

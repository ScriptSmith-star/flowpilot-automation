"""SignalForge CLI: demo scenarios, one-off scrape, quality report."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import urljoin

from bs4 import BeautifulSoup

from .config import ScrapeConfig
from .crawler import crawl
from .demo import run_all_scenarios
from .demo_server import start_demo_server
from .extractors import coerce_value
from .quality import build_quality_report
from .config import CrawlResult
from .store import RecordStore


def _cmd_demo(args: argparse.Namespace) -> int:
    server, base_url = start_demo_server(port=args.port)
    try:
        summary = run_all_scenarios(base_url, args.out)
    finally:
        server.shutdown()
    for name, info in summary.items():
        if name.startswith("_"):
            continue
        mark = "✓" if info["ok"] else "✗"
        print(f"{mark} {name}: saved={info['records_saved']} expected={info['records_expected']} "
              f"errors={info['errors_by_code']} completeness={info['field_completeness']}")
    print(f"\nQuality report + JSONL exports written to {args.out}/quality-report.md")
    return 0 if summary["_ok"] else 1


def _parse_field_spec(spec: str) -> tuple[str, str, str | None]:
    """'title=h2 a' | 'url=a@href' -> (name, css_selector, attr|None)"""
    name, _, expr = spec.partition("=")
    if not name or not expr:
        raise SystemExit(f"invalid --field spec: {spec!r} (expected name=css[@attr])")
    if "@" in expr:
        selector, attr = expr.rsplit("@", 1)
        return name.strip(), selector.strip(), attr.strip()
    return name.strip(), expr.strip(), None


def _cmd_scrape(args: argparse.Namespace) -> int:
    fields = [_parse_field_spec(s) for s in args.field]
    next_selector, next_attr = (None, None)
    if args.next:
        if "@" in args.next:
            next_selector, next_attr = args.next.rsplit("@", 1)
        else:
            next_selector = args.next

    def handler(url: str, html: str):
        soup = BeautifulSoup(html, "html.parser")
        records = []
        for item in soup.select(args.item):
            record = {}
            for name, selector, attr in fields:
                el = item.select_one(selector)
                if el is None:
                    record[name] = None
                elif attr:
                    record[name] = coerce_value(el.get(attr))
                else:
                    record[name] = coerce_value(el.get_text(" ", strip=True))
            records.append(record)
        follow = []
        if next_selector:
            nxt = soup.select_one(next_selector)
            if nxt is not None:
                href = nxt.get(next_attr or "href")
                if href:
                    follow.append(urljoin(url, href))
        return records, follow

    config = ScrapeConfig(
        timeout_s=args.timeout,
        max_retries=args.retries,
        max_pages=args.max_pages,
        delay_ms=args.delay_ms,
        respect_robots=args.respect_robots,
        allow_private_hosts=args.allow_private_hosts,
        allowed_domains=tuple(args.allowed_domain) if args.allowed_domain else None,
    )
    store = RecordStore(args.db)
    try:
        result = crawl([args.url], handler, store, config)
        report = build_quality_report(result, store)
        exported = store.export_jsonl(args.out) if args.out else 0
    finally:
        store.close()
    print(report.render_markdown(title=f"Scrape report: {args.url}"))
    if args.out:
        print(f"Exported {exported} record(s) to {args.out}")
    for err in result.errors:
        print(f"  ! {err.code} {err.url} — {err.message}", file=sys.stderr)
    return 0


def _cmd_report(args: argparse.Namespace) -> int:
    if not Path(args.db).exists():
        print(f"error: database not found: {args.db}", file=sys.stderr)
        return 2
    store = RecordStore(args.db)
    try:
        count = store.count()
        fake = CrawlResult(pages_fetched=0, records_saved=count)
        report = build_quality_report(fake, store)
    finally:
        store.close()
    if args.format == "json":
        print(json.dumps(report.to_dict(), indent=2))
    else:
        print(report.render_markdown(title=f"SignalForge report: {args.db}"))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="signalforge", description="SignalForge — scraping & data extraction (authorized/public data only).")
    sub = parser.add_subparsers(dest="command", required=True)

    demo = sub.add_parser("demo", help="run all built-in scenarios against the local demo server")
    demo.add_argument("--out", default="signalforge-output", help="output directory (default: signalforge-output)")
    demo.add_argument("--port", type=int, default=0, help="demo server port (0 = ephemeral)")
    demo.set_defaults(func=_cmd_demo)

    scrape = sub.add_parser("scrape", help="scrape one site with CSS selectors")
    scrape.add_argument("url")
    scrape.add_argument("--item", required=True, help="CSS selector for each record container")
    scrape.add_argument("--field", action="append", required=True, metavar="NAME=CSS[@ATTR]", help="repeatable field spec")
    scrape.add_argument("--next", default=None, help="pagination selector, e.g. 'a.next@href'")
    scrape.add_argument("--max-pages", type=int, default=20)
    scrape.add_argument("--timeout", type=float, default=8.0)
    scrape.add_argument("--retries", type=int, default=2)
    scrape.add_argument("--delay-ms", type=int, default=0)
    scrape.add_argument("--respect-robots", action="store_true")
    scrape.add_argument("--allow-private-hosts", action="store_true",
                        help="allow loopback/private targets (local demo/authorized hosts only)")
    scrape.add_argument("--allowed-domain", action="append", default=[],
                        metavar="HOST", help="restrict crawling to this host (repeatable)")
    scrape.add_argument("--db", default="signalforge-output/scrape.db")
    scrape.add_argument("--out", default="signalforge-output/scrape.jsonl")
    scrape.set_defaults(func=_cmd_scrape)

    report = sub.add_parser("report", help="print the quality report for an existing SignalForge database")
    report.add_argument("--db", required=True)
    report.add_argument("--format", choices=["md", "json"], default="md")
    report.set_defaults(func=_cmd_report)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())

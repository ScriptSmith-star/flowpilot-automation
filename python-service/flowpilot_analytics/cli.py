"""Command-line reporter: ``flowpilot-analytics report [--db PATH] [--format md|json] [--out FILE]``."""

from __future__ import annotations

import argparse
import json
import sys

from .db import DatabaseMissingError, database_path, load_failed_steps, load_runs
from .processing import failure_breakdown, format_report_markdown, summarise_runs


def build_report(db: str | None) -> tuple[dict, list[dict]]:
    path = database_path(db)
    runs = load_runs(path)
    failures = failure_breakdown(load_failed_steps(path))
    return summarise_runs(runs), failures


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="flowpilot-analytics", description="FlowPilot run-history analytics (read-only).")
    sub = parser.add_subparsers(dest="command", required=True)
    report = sub.add_parser("report", help="summarise the run history stored in the FlowPilot database")
    report.add_argument("--db", default=None, help="path to flowpilot.db (default: $FLOWPILOT_DB or ./data/flowpilot.db)")
    report.add_argument("--format", choices=["md", "json"], default="md")
    report.add_argument("--out", default=None, help="write to this file instead of stdout")
    args = parser.parse_args(argv)

    try:
        summary, failures = build_report(args.db)
    except DatabaseMissingError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    if args.format == "json":
        text = json.dumps({"summary": summary, "top_failures": failures}, indent=2, ensure_ascii=False)
    else:
        text = format_report_markdown(summary, failures)

    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
        print(f"report written to {args.out}", file=sys.stderr)
    else:
        print(text)
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

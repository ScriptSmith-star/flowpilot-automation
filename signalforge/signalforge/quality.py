"""Data-quality reporting over a finished crawl + its stored records."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .config import CrawlResult
from .store import RecordStore


@dataclass(slots=True)
class QualityReport:
    pages_fetched: int
    records_saved: int
    duplicates_skipped: int
    errors_total: int
    errors_by_code: dict[str, int]
    field_completeness: dict[str, float]  # field -> % of records with a non-empty value
    records_per_page: float
    elapsed_s: float
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "pages_fetched": self.pages_fetched,
            "records_saved": self.records_saved,
            "duplicates_skipped": self.duplicates_skipped,
            "errors_total": self.errors_total,
            "errors_by_code": self.errors_by_code,
            "field_completeness": {k: round(v, 1) for k, v in self.field_completeness.items()},
            "records_per_page": round(self.records_per_page, 2),
            "elapsed_s": round(self.elapsed_s, 3),
        }

    def render_markdown(self, title: str = "SignalForge quality report") -> str:
        lines = [
            f"# {title}",
            "",
            f"- Pages fetched: **{self.pages_fetched}**",
            f"- Records saved: **{self.records_saved}** (duplicates skipped: {self.duplicates_skipped})",
            f"- Errors: **{self.errors_total}**" + (f" — {self.errors_by_code}" if self.errors_by_code else ""),
            f"- Records/page: **{self.records_per_page:.2f}** · Elapsed: **{self.elapsed_s:.2f}s**",
            "",
            "## Field completeness",
            "",
            "| Field | Present |",
            "| --- | ---: |",
        ]
        for name, pct in sorted(self.field_completeness.items(), key=lambda kv: kv[1]):
            lines.append(f"| {name} | {pct:.1f}% |")
        lines.append("")
        return "\n".join(lines)


def _is_present(value: Any) -> bool:
    return value is not None and not (isinstance(value, str) and value.strip() == "")


def build_quality_report(result: CrawlResult, store: RecordStore) -> QualityReport:
    records = store.all_records()
    field_names = store.field_names()
    completeness: dict[str, float] = {}
    for name in field_names:
        if records:
            present = sum(1 for r in records if _is_present(r.get(name)))
            completeness[name] = present * 100 / len(records)
    return QualityReport(
        pages_fetched=result.pages_fetched,
        records_saved=result.records_saved,
        duplicates_skipped=result.duplicates_skipped,
        errors_total=len(result.errors),
        errors_by_code=result.errors_by_code,
        field_completeness=completeness,
        records_per_page=(result.records_saved / result.pages_fetched) if result.pages_fetched else 0.0,
        elapsed_s=result.elapsed_s,
    )

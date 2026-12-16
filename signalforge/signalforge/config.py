"""Crawl configuration — timeouts, retries, politeness, scope limits."""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(slots=True)
class ScrapeConfig:
    timeout_s: float = 8.0          # per-request timeout (connect+read)
    max_retries: int = 2            # extra attempts after the first (retryable failures only)
    backoff_ms: int = 250           # first retry wait; doubles each attempt
    max_pages: int = 100            # hard stop for one crawl
    delay_ms: int = 0               # politeness delay between requests
    user_agent: str = "SignalForge/1.0 (+https://github.com/ScriptSmith-star/flowpilot-automation)"
    respect_robots: bool = False    # when True, robots.txt disallows are skipped
    allowed_domains: tuple[str, ...] | None = None  # None = any host; () handled by crawler start-URL check
    allow_private_hosts: bool = False  # demo/tests use 127.0.0.1; production scrapes should leave this False


@dataclass(slots=True)
class FetchResult:
    url: str
    final_url: str
    status: int
    text: str
    attempts: int
    content_type: str = ""


@dataclass(slots=True)
class PageError:
    url: str
    code: str        # TIMEOUT | NETWORK_ERROR | HTTP_404 | HTTP_503 | ROBOTS_DISALLOWED | DOMAIN_BLOCKED | EXTRACT_ERROR
    message: str
    attempts: int = 0

    def to_dict(self) -> dict:
        return {"url": self.url, "code": self.code, "message": self.message, "attempts": self.attempts}


@dataclass(slots=True)
class CrawlResult:
    pages_fetched: int = 0
    records_saved: int = 0
    duplicates_skipped: int = 0
    errors: list[PageError] = field(default_factory=list)
    elapsed_s: float = 0.0

    @property
    def errors_by_code(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for e in self.errors:
            out[e.code] = out.get(e.code, 0) + 1
        return out

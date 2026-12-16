"""Breadth-first crawl loop: fetch → extract → dedupe-enqueue → store.

One page failing (timeout, 404, extractor bug) never aborts the crawl: the
failure is recorded in the result with a stable error code and the loop
moves on. That invariant is what the quality report summarises.
"""

from __future__ import annotations

import time
from collections import deque
from collections.abc import Callable
from urllib.parse import urljoin

from .config import CrawlResult, PageError, ScrapeConfig
from .dedupe import canonicalize_url
from .fetcher import FetchError, Fetcher
from .store import RecordStore

# handler(url, html) -> (records to save from this page, follow URLs)
PageHandler = Callable[[str, str], "tuple[list[dict], list[str]]"]


def _record_key(record: dict, index: int) -> str:
    """Stable per-record identity within its source page.

    Prefer an identity the record already carries (feed item url/guid, a
    scraped ``url=a@href`` field, numeric id) so reordered pages still
    dedupe; fall back to the record's position on the page (table rows).
    Namespacing keeps the two schemes from ever colliding.
    """
    for field in ("url", "guid", "id"):
        value = record.get(field)
        if isinstance(value, str) and value.strip():
            return f"{field}:{value.strip()}"
        if isinstance(value, int):
            return f"{field}:{value}"
    return f"idx:{index}"


def crawl(
    start_urls: list[str],
    handler: PageHandler,
    store: RecordStore,
    config: ScrapeConfig | None = None,
) -> CrawlResult:
    config = config or ScrapeConfig()
    result = CrawlResult()
    started = time.monotonic()

    queue: deque[str] = deque()
    seen: set[str] = set()

    def enqueue(url: str, base: str | None = None) -> None:
        absolute = urljoin(base, url) if base else url
        canonical = canonicalize_url(absolute)
        if canonical not in seen and len(seen) < config.max_pages * 4:  # queue guard, pages fetched guard below
            seen.add(canonical)
            queue.append(absolute)

    for url in start_urls:
        enqueue(url)

    with Fetcher(config) as fetcher:
        while queue and result.pages_fetched < config.max_pages:
            url = queue.popleft()
            if config.delay_ms > 0 and result.pages_fetched > 0:
                time.sleep(config.delay_ms / 1000)
            try:
                fetched = fetcher.fetch(url)
            except FetchError as exc:
                result.errors.append(exc.error)
                continue
            result.pages_fetched += 1

            try:
                records, follow = handler(fetched.final_url, fetched.text)
            except Exception as exc:  # extractor bug on one page must not kill the crawl
                result.errors.append(PageError(fetched.final_url, "EXTRACT_ERROR", f"{type(exc).__name__}: {exc}"))
                continue

            for index, record in enumerate(records):
                if store.insert(record, fetched.final_url, record_key=_record_key(record, index)):
                    result.records_saved += 1
                else:
                    result.duplicates_skipped += 1
            for link in follow:
                enqueue(link, base=fetched.final_url)

    result.elapsed_s = time.monotonic() - started
    return result

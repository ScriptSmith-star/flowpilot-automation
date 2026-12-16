"""HTTP fetching with per-request timeouts, bounded retries and robots.txt.

Failure semantics (stable codes, also used in quality reports):
- TIMEOUT          per-request deadline hit (retryable)
- NETWORK_ERROR    DNS/connect/TLS failure (retryable)
- HTTP_<status>    5xx/429 after retries exhausted (retryable class),
                   other 4xx immediately (not retryable — retrying a 404 helps no one)
"""

from __future__ import annotations

import time
import urllib.robotparser
from urllib.parse import urlparse

import httpx

from .config import FetchResult, PageError, ScrapeConfig

RETRYABLE_STATUS = {429, 500, 502, 503, 504}


class FetchError(Exception):
    def __init__(self, error: PageError):
        super().__init__(error.message)
        self.error = error


def _is_private_host(host: str) -> bool:
    import ipaddress
    import socket

    h = (host or "").lower()
    if h in ("localhost", "") or h.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return not ip.is_global
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(h, None, proto=socket.IPPROTO_TCP)
    except OSError:
        return False  # let httpx surface the real network error
    for info in infos:
        try:
            if not ipaddress.ip_address(info[4][0]).is_global:
                return True
        except ValueError:
            continue
    return False


class Fetcher:
    """One client per crawl; call .close() or use as a context manager."""

    def __init__(self, config: ScrapeConfig):
        self.config = config
        self._client = httpx.Client(
            timeout=config.timeout_s,
            follow_redirects=True,
            headers={"User-Agent": config.user_agent},
        )
        self._robots_cache: dict[str, urllib.robotparser.RobotFileParser] = {}

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "Fetcher":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- scope -------------------------------------------------------------
    def assert_in_scope(self, url: str) -> None:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            raise FetchError(PageError(url, "DOMAIN_BLOCKED", f"unsupported scheme: {parsed.scheme or '(none)'}"))
        host = parsed.hostname or ""
        if self.config.allowed_domains is not None and host not in self.config.allowed_domains:
            raise FetchError(PageError(url, "DOMAIN_BLOCKED", f"host not in allowed_domains: {host}"))
        if not self.config.allow_private_hosts and _is_private_host(host):
            raise FetchError(PageError(url, "DOMAIN_BLOCKED", f"private/loopback host blocked: {host}"))

    def robots_allows(self, url: str) -> bool:
        if not self.config.respect_robots:
            return True
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}"
        parser = self._robots_cache.get(origin)
        if parser is None:
            parser = urllib.robotparser.RobotFileParser()
            parser.set_url(f"{origin}/robots.txt")
            try:
                parser.read()
            except Exception:
                parser = None  # unreadable robots.txt => treat as allow-all, never crash a crawl
            self._robots_cache[origin] = parser  # type: ignore[assignment]
        if parser is None:
            return True
        return parser.can_fetch(self.config.user_agent, url)

    # -- fetching ----------------------------------------------------------
    def fetch(self, url: str) -> FetchResult:
        self.assert_in_scope(url)
        if not self.robots_allows(url):
            raise FetchError(PageError(url, "ROBOTS_DISALLOWED", "disallowed by robots.txt"))

        attempts = 0
        last_error: PageError | None = None
        while attempts <= self.config.max_retries:
            attempts += 1
            try:
                resp = self._client.get(url)
            except httpx.TimeoutException as exc:
                last_error = PageError(url, "TIMEOUT", f"timed out after {self.config.timeout_s}s: {exc}", attempts)
            except httpx.HTTPError as exc:
                last_error = PageError(url, "NETWORK_ERROR", f"{type(exc).__name__}: {exc}", attempts)
            else:
                if resp.status_code in RETRYABLE_STATUS:
                    last_error = PageError(url, f"HTTP_{resp.status_code}", f"HTTP {resp.status_code} after retries", attempts)
                elif resp.status_code >= 400:
                    raise FetchError(PageError(url, f"HTTP_{resp.status_code}", f"HTTP {resp.status_code}", attempts))
                else:
                    return FetchResult(
                        url=url, final_url=str(resp.url), status=resp.status_code,
                        text=resp.text, attempts=attempts,
                        content_type=resp.headers.get("content-type", ""),
                    )
            if attempts <= self.config.max_retries:
                time.sleep((self.config.backoff_ms * (2 ** (attempts - 1))) / 1000)
        assert last_error is not None
        raise FetchError(last_error)

# SignalForge

SignalForge is the data-extraction module of **FlowPilot** — a small, dependency-light
pipeline that crawls public/authorized pages, extracts structured records, deduplicates
them, and reports on data quality. It is built to be tested offline: the bundled demo
server serves books, products, tables, RSS and deliberately unhealthy endpoints
(flaky, slow, missing, robots-protected) from localhost, so every scenario can be
exercised without touching the public web.

> **Scope note:** SignalForge is part of the FlowPilot project and shares its
> repository. It is not a separate project. Demo and test data is authorized/local
> only — point it at sites you own or that are public, and respect their
> `robots.txt` and terms.

## Features

- **Resilient fetching** — per-request timeouts, bounded retries with backoff for
  transient failures (429/5xx, network errors, timeouts), and no retries on other 4xx.
- **Polite scope control** — optional `robots.txt` respect, an allow-list of domains,
  and private/loopback host blocking by default.
- **Error isolation** — a failing page records a structured error (`TIMEOUT`,
  `NETWORK_ERROR`, `HTTP_404`, `ROBOTS_DISALLOWED`, `DOMAIN_BLOCKED`,
  `EXTRACT_ERROR`) and the crawl continues.
- **Deduplication** — URLs are canonicalised (tracking parameters removed, case/trailing
  slash normalised), and records are stored in SQLite with uniqueness enforced on both
  canonical URL and content hash. Re-crawling the same pages inserts nothing new.
- **Extractors** — book listings/details, JSON-LD products, HTML tables, RSS feeds,
  articles, and a generic JSON-LD/text fallback, with numeric coercion (`$1,234`
  → `1234.0`).
- **Data-quality report** — pages fetched, records saved/skipped, errors by code, and
  per-field completeness percentages, rendered as Markdown.
- **Exports** — JSON Lines and CSV.

## Install

Requires Python 3.10+.

```bash
cd signalforge
python3 -m venv .venv
.venv/bin/pip install -e .          # or: pip install -e ".[dev]" for tests
```

Independent of the main FlowPilot app: it does not need Node, the Next.js server, or
the shared database. (In this monorepo, the repo-root `.venv` also works.)

## Usage

Run the offline demo (six scenarios + combined quality report):

```bash
signalforge demo
# or without installing:
python3 -m signalforge demo
```

Scrape pages you are authorized to access:

```bash
signalforge scrape \
  --url https://example.com/books \
  --store data/books.db \
  --out-jsonl data/books.jsonl \
  --timeout 10 --max-pages 50

signalforge report --store data/books.db
```

By default SignalForge blocks private/loopback hosts; pass
`--allow-private-hosts` only for local/authorized targets (like the demo server).

## Demo scenarios covered

| # | Scenario | What it proves |
|---|----------|----------------|
| 1 | Book catalogue, 2 pages × 12 detail pages | pagination + link following, typed fields, missing-field tolerance |
| 2 | JSON-LD products (listing → 3 detail pages) | structured-data extraction, price parsing |
| 3 | HTML table | header mapping, numeric coercion |
| 4 | RSS feed | feed parsing |
| 5 | Duplicate article links (same article via 4 forms) | canonical-URL + content-hash dedupe → 2 unique records |
| 6 | Unhealthy endpoints | flaky 500s recover via retry; slow page → `TIMEOUT`; missing page → `HTTP_404`; crawl continues |

## Tests

```bash
cd signalforge
pip install -e ".[dev]"
pytest          # 24 tests: unit + scenario tests against the local demo server
```

Scenario tests additionally verify: re-crawl idempotency, robots.txt enforcement,
private-host blocking, and domain allow-list scoping.

## Layout

```
signalforge/
  config.py       ScrapeConfig, FetchResult, PageError, CrawlResult
  fetcher.py      timeouts, retries/backoff, robots.txt, host-scope checks
  dedupe.py       URL canonicalisation, text normalisation, content hashing
  store.py        SQLite store (unique URL + hash), JSONL/CSV export
  extractors.py   books, JSON-LD, tables, RSS, articles, generic
  crawler.py      BFS crawl loop with per-page error isolation
  quality.py      data-quality report + Markdown rendering
  demo_server.py  localhost demo server (authorized data only)
  demo.py         six-scenario demo runner
  cli.py          demo / scrape / report commands
tests/            unit + scenario tests
```

## Error model

Every failure is a `PageError` with a stable code, the URL, the number of attempts
made, and a human-readable message:

`TIMEOUT` · `NETWORK_ERROR` · `HTTP_<status>` · `ROBOTS_DISALLOWED` ·
`DOMAIN_BLOCKED` · `EXTRACT_ERROR`

The crawl never crashes on a single bad page; errors are accumulated into the
`CrawlResult` and surfaced in the quality report.

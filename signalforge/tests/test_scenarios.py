"""Scenario tests against the local authorized demo server (no external network)."""

from urllib.parse import urljoin

from signalforge.config import ScrapeConfig
from signalforge.crawler import crawl
from signalforge.demo import (
    article_handler,
    books_handler,
    dup_listing_handler,
    generic_handler,
    product_detail_handler,
    products_listing_handler,
    rss_handler,
    table_handler,
)
from signalforge.quality import build_quality_report


def cfg(**over):
    base = {"allow_private_hosts": True, "timeout_s": 3.0, "backoff_ms": 10}
    base.update(over)
    return ScrapeConfig(**base)


def test_books_pagination_and_detail_crawl(demo_base, store):
    result = crawl([urljoin(demo_base, "/books?page=1")], books_handler, store, cfg())
    assert result.records_saved == 12
    assert result.errors == []
    records = store.all_records()
    assert {r["title"] for r in records}  # sanity
    assert all(isinstance(r["price"], (int, float)) for r in records)
    report = build_quality_report(result, store)
    # 2 of 12 books have no author on the demo server
    assert report.field_completeness["author"] == round(10 * 100 / 12, 1) or abs(report.field_completeness["author"] - 83.3) < 0.2


def test_recrawl_into_same_store_inserts_nothing_new(demo_base, store):
    first = crawl([urljoin(demo_base, "/books?page=1")], books_handler, store, cfg())
    second = crawl([urljoin(demo_base, "/books?page=1")], books_handler, store, cfg())
    assert first.records_saved == 12
    assert second.records_saved == 0
    assert second.duplicates_skipped == 12
    assert store.count() == 12


def test_jsonld_products(demo_base, store):
    def handler(url, html):
        if "/product/" in url:
            return product_detail_handler(url, html)
        return products_listing_handler(url, html)

    result = crawl([urljoin(demo_base, "/products")], handler, store, cfg())
    assert result.records_saved == 3
    records = store.all_records()
    assert {r["title"] for r in records} == {"Trail Jacket", "Alpine Boots", "Storm Shell"}
    assert all(isinstance(r["price"], float) for r in records)


def test_table_extraction(demo_base, store):
    result = crawl([urljoin(demo_base, "/table")], table_handler, store, cfg())
    assert result.records_saved == 5
    currencies = {r["currency"] for r in store.all_records()}
    assert currencies == {"USD", "EUR", "GBP", "JPY", "CHF"}


def test_rss_extraction(demo_base, store):
    result = crawl([urljoin(demo_base, "/feed.xml")], rss_handler, store, cfg())
    assert result.records_saved == 4


def test_duplicate_links_collapse_to_unique_articles(demo_base, store):
    def handler(url, html):
        if "/article/" in url:
            return article_handler(url, html)
        return dup_listing_handler(url, html)

    result = crawl([urljoin(demo_base, "/dup")], handler, store, cfg())
    assert result.records_saved == 2
    assert store.count() == 2


def test_flaky_endpoint_recovers_with_retries(demo_base, store):
    result = crawl(
        [urljoin(demo_base, "/flaky?key=test-flaky&failTimes=2")],
        generic_handler, store, cfg(max_retries=2),
    )
    assert result.records_saved == 1
    assert result.errors == []
    assert "recovered" in store.all_records()[0]["text"]


def test_timeout_is_recorded_and_crawl_continues(demo_base, store):
    result = crawl(
        [urljoin(demo_base, "/slow?ms=1500"), urljoin(demo_base, "/books/1")],
        books_handler, store, cfg(timeout_s=0.25, max_retries=1),
    )
    assert result.records_saved == 1  # the healthy page still landed
    codes = result.errors_by_code
    assert codes.get("TIMEOUT") == 1
    slow_error = next(e for e in result.errors if e.code == "TIMEOUT")
    assert slow_error.attempts == 2  # initial try + 1 retry


def test_404_is_recorded_not_fatal(demo_base, store):
    result = crawl(
        [urljoin(demo_base, "/definitely-missing"), urljoin(demo_base, "/books/2")],
        books_handler, store, cfg(),
    )
    assert result.records_saved == 1
    assert result.errors_by_code == {"HTTP_404": 1}


def test_robots_disallowed_is_skipped_when_respected(demo_base, store):
    blocked = crawl([urljoin(demo_base, "/private/secret")], generic_handler, store, cfg(respect_robots=True))
    assert blocked.records_saved == 0
    assert blocked.errors_by_code == {"ROBOTS_DISALLOWED": 1}
    allowed = crawl([urljoin(demo_base, "/books/3")], generic_handler, store, cfg(respect_robots=True))
    assert allowed.records_saved == 1


def test_private_host_blocked_by_default(demo_base, store):
    result = crawl([urljoin(demo_base, "/books/1")], books_handler, store, ScrapeConfig())
    assert result.records_saved == 0
    assert result.errors_by_code.get("DOMAIN_BLOCKED") == 1


def test_allowed_domains_restricts_scope(demo_base, store):
    result = crawl(
        [urljoin(demo_base, "/books/1")], books_handler, store,
        cfg(allowed_domains=("example.com",)),
    )
    assert result.records_saved == 0
    assert result.errors_by_code.get("DOMAIN_BLOCKED") == 1

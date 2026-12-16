"""Unit tests: canonicalisation, coercion, hashing, extraction, store, quality."""

from signalforge.dedupe import canonicalize_url, content_hash
from signalforge.extractors import (
    coerce_value,
    extract_book_detail,
    extract_jsonld_products,
    extract_rss,
    extract_table,
)
from signalforge.quality import _is_present, build_quality_report
from signalforge.config import CrawlResult


def test_canonicalize_strips_tracking_fragment_and_case():
    assert canonicalize_url("HTTP://Example.COM:80/Path/?utm_source=x&b=2&a=1#frag") == \
        "http://example.com/Path?a=1&b=2"


def test_canonicalize_treats_trailing_slash_and_utm_as_same_page():
    a = canonicalize_url("https://example.org/news/1?utm_campaign=launch")
    b = canonicalize_url("https://EXAMPLE.org/news/1/#comments")
    assert a == b


def test_coerce_value_numbers_and_text():
    assert coerce_value(" $1,234.50 ") == 1234.5
    assert coerce_value("42") == 42
    assert coerce_value("4.5") == 4.5
    assert coerce_value("hello") == "hello"
    assert coerce_value(None) is None
    assert coerce_value(7) == 7


def test_content_hash_ignores_case_and_whitespace():
    assert content_hash({"title": "Hello  World"}) == content_hash({"title": "hello world"})
    assert content_hash({"title": "Hello"}) != content_hash({"title": "Other"})


def test_extract_book_detail_missing_author_is_none_not_crash():
    html = '<html><body><h1>T</h1><span class="price">$9.99</span></body></html>'
    rec = extract_book_detail(html)
    assert rec == {"title": "T", "price": 9.99, "author": None, "rating": None}


def test_extract_jsonld_skips_malformed_script():
    html = '<script type="application/ld+json">{oops</script><script type="application/ld+json">{"@type":"Product","name":"X","offers":{"price":"3.5","priceCurrency":"USD"}}</script>'
    out = extract_jsonld_products(html)
    assert out == [{"title": "X", "price": 3.5, "currency": "USD", "brand": None}]


def test_extract_table_without_thead():
    html = "<table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table>"
    assert extract_table(html) == [{"a": "b", "1": 2}]


def test_extract_rss():
    xml = "<rss><channel><item><title>T</title><link>https://x/1</link><guid>g1</guid><pubDate>D</pubDate></item></channel></rss>"
    assert extract_rss(xml) == [{"title": "T", "url": "https://x/1", "guid": "g1", "published": "D"}]


def test_store_dedupes_by_url_and_by_content(store):
    assert store.insert({"title": "A"}, "https://example.org/a?utm_source=x") is True
    # same canonical URL (tracking param differs)
    assert store.insert({"title": "A2"}, "https://example.org/a") is False
    # same content, different URL
    assert store.insert({"title": "A"}, "https://example.org/other") is False
    assert store.count() == 1


def test_store_allows_many_records_from_one_page_with_record_key(store):
    # Table rows / feed items share one source page; record_key keeps them distinct...
    assert store.insert({"currency": "USD"}, "https://example.org/table", record_key="idx:0") is True
    assert store.insert({"currency": "EUR"}, "https://example.org/table", record_key="idx:1") is True
    # ...while the same key on a re-crawl still dedupes.
    assert store.insert({"currency": "USD"}, "https://example.org/table", record_key="idx:0") is False
    assert store.count() == 2


def test_quality_completeness_counts_missing_fields(store):
    store.insert({"title": "A", "price": 1.0, "author": "X"}, "https://example.org/1")
    store.insert({"title": "B", "price": None, "author": None}, "https://example.org/2")
    result = CrawlResult(pages_fetched=2, records_saved=2, duplicates_skipped=1)
    report = build_quality_report(result, store)
    assert report.field_completeness == {"title": 100.0, "price": 50.0, "author": 50.0}
    assert report.records_per_page == 1.0
    assert _is_present(" x") and not _is_present("  ") and not _is_present(None)


def test_exports_jsonl_and_csv(store, tmp_path):
    store.insert({"title": "A", "price": 1.5}, "https://example.org/1")
    store.insert({"title": "B", "price": 2}, "https://example.org/2")
    jsonl = tmp_path / "out.jsonl"
    csv_path = tmp_path / "out.csv"
    assert store.export_jsonl(jsonl) == 2
    assert len(jsonl.read_text().strip().splitlines()) == 2
    assert store.export_csv(csv_path) == 2
    lines = csv_path.read_text().strip().splitlines()
    assert lines[0] == "title,price"
    assert len(lines) == 3

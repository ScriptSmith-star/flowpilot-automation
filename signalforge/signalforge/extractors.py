"""HTML/feed extractors. Each returns plain records (+ follow links where relevant).

All numeric coercion goes through :func:`coerce_value` so prices/ratings are
numbers (not "$12.50" strings) consistently across extractors.
"""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from typing import Any
from urllib.parse import urljoin

from bs4 import BeautifulSoup

_INT_RE = re.compile(r"^-?\d{1,3}(,\d{3})*$|^-?\d+$")
_FLOAT_RE = re.compile(r"^-?\d+(,\d{3})*\.\d+$")


def coerce_value(value: Any) -> Any:
    """' $1,234.50 ' -> 1234.5 · '42' -> 42 · '4.5' -> 4.5 · anything else -> trimmed str."""
    if not isinstance(value, str):
        return value
    text = value.strip().replace("$", "").replace("€", "").replace("£", "").strip()
    cleaned = text.replace(",", "")
    if _INT_RE.match(text):
        try:
            return int(cleaned)
        except ValueError:
            pass
    if _FLOAT_RE.match(text):
        try:
            return float(cleaned)
        except ValueError:
            pass
    return value.strip()


def _soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, "html.parser")


# --------------------------------------------------------------------------
# Books-style listing + detail (demo scenario 1, books.toscrape-like shape)
# --------------------------------------------------------------------------

def extract_book_listing(html: str, base_url: str) -> tuple[list[dict[str, Any]], str | None]:
    """Returns ([{title, url, price}], next_url) from <article class=book> cards."""
    soup = _soup(html)
    items: list[dict[str, Any]] = []
    for card in soup.select("article.book"):
        link = card.select_one("h2 a")
        price_el = card.select_one(".price")
        if link is None:
            continue
        items.append({
            "title": link.get_text(strip=True),
            "url": urljoin(base_url, link.get("href", "")),
            "price": coerce_value(price_el.get_text()) if price_el else None,
        })
    next_link = soup.select_one("a[rel='next']")
    next_url = urljoin(base_url, next_link.get("href", "")) if next_link and next_link.get("href") else None
    return items, next_url


def extract_book_detail(html: str) -> dict[str, Any]:
    soup = _soup(html)
    title_el = soup.select_one("h1")
    price_el = soup.select_one(".price")
    author_el = soup.select_one(".author")
    rating_el = soup.select_one(".rating")
    return {
        "title": title_el.get_text(strip=True) if title_el else None,
        "price": coerce_value(price_el.get_text()) if price_el else None,
        "author": author_el.get_text(strip=True) if author_el else None,
        "rating": coerce_value(rating_el.get_text()) if rating_el else None,
    }


# --------------------------------------------------------------------------
# JSON-LD products (demo scenario 2)
# --------------------------------------------------------------------------

def extract_jsonld_products(html: str) -> list[dict[str, Any]]:
    soup = _soup(html)
    out: list[dict[str, Any]] = []
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            payload = json.loads(script.string or "")
        except (ValueError, TypeError):
            continue
        candidates = payload.get("@graph", [payload]) if isinstance(payload, dict) else payload
        if not isinstance(candidates, list):
            candidates = [candidates]
        for node in candidates:
            if not isinstance(node, dict) or node.get("@type") != "Product":
                continue
            offers = node.get("offers") or {}
            out.append({
                "title": node.get("name"),
                "price": coerce_value(offers.get("price")),
                "currency": offers.get("priceCurrency"),
                "brand": (node.get("brand") or {}).get("name") if isinstance(node.get("brand"), dict) else node.get("brand"),
            })
    return out


# --------------------------------------------------------------------------
# HTML table (demo scenario 3)
# --------------------------------------------------------------------------

def extract_table(html: str, table_id: str | None = None) -> list[dict[str, Any]]:
    soup = _soup(html)
    table = soup.find("table", id=table_id) if table_id else soup.find("table")
    if table is None:
        return []
    headers = [th.get_text(strip=True).lower().replace(" ", "_") for th in table.select("thead th")]
    if not headers:
        rows = table.select("tr")
        if not rows:
            return []
        headers = [td.get_text(strip=True).lower().replace(" ", "_") for td in rows[0].select("th, td")]
        rows = rows[1:]
    else:
        rows = table.select("tbody tr") or table.select("tr")[1:]
    records: list[dict[str, Any]] = []
    for row in rows:
        cells = row.select("td, th")
        if not cells:
            continue
        record = {
            header: coerce_value(cell.get_text(strip=True))
            for header, cell in zip(headers, cells)
        }
        records.append(record)
    return records


# --------------------------------------------------------------------------
# RSS feed (demo scenario 4)
# --------------------------------------------------------------------------

def extract_rss(xml_text: str) -> list[dict[str, Any]]:
    root = ET.fromstring(xml_text)
    out: list[dict[str, Any]] = []
    for item in root.iter("item"):
        def text(tag: str) -> str | None:
            el = item.find(tag)
            return el.text.strip() if el is not None and el.text else None

        out.append({
            "title": text("title"),
            "url": text("link"),
            "guid": text("guid"),
            "published": text("pubDate"),
        })
    return out


# --------------------------------------------------------------------------
# Article page (demo scenario 5)
# --------------------------------------------------------------------------

def extract_article(html: str) -> dict[str, Any]:
    soup = _soup(html)
    title_el = soup.select_one("h1") or soup.title
    body_el = soup.select_one("article") or soup.select_one("main") or soup.body
    return {
        "title": title_el.get_text(" ", strip=True) if title_el else None,
        "body": body_el.get_text(" ", strip=True) if body_el else None,
    }


def extract_generic_text(html: str, selector: str = ".ok, h1") -> dict[str, Any]:
    soup = _soup(html)
    el = soup.select_one(selector)
    return {"text": el.get_text(" ", strip=True) if el else None}

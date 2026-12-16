"""Duplicate prevention: URL canonicalisation + content hashing.

Two records are duplicates when their canonical URLs match (tracking params,
fragments, trailing slashes and case differences normalised away) or when
their content hash collides (same article syndicated under different URLs).
The store enforces both as UNIQUE constraints; this module computes the keys.
"""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

TRACKING_PARAMS = {"utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "fbclid", "gclid", "mc_cid", "mc_eid"}


def canonicalize_url(url: str) -> str:
    parsed = urlparse(url.strip())
    scheme = (parsed.scheme or "http").lower()
    host = (parsed.hostname or "").lower()
    port = parsed.port
    if (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
        port = None
    netloc = host + (f":{port}" if port else "")
    path = re.sub(r"/+$", "", parsed.path) or "/"
    query = [
        (k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if k.lower() not in TRACKING_PARAMS
    ]
    query.sort(key=lambda kv: (kv[0], kv[1]))
    return urlunparse((scheme, netloc, path, "", urlencode(query), ""))


_WHITESPACE = re.compile(r"\s+")


def normalize_text(text: Any) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    return _WHITESPACE.sub(" ", text).strip()


def content_hash(record: dict[str, Any]) -> str:
    """Stable hash of a record's meaningful content (ignores provenance keys)."""
    stable = {
        k: v for k, v in record.items()
        if not k.startswith("_") and k not in ("scraped_at", "source_url")
    }
    payload = json.dumps(stable, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    # Normalise whitespace/case inside string values before hashing.
    payload = _WHITESPACE.sub(" ", payload.lower())
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()

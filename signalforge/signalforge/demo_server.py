"""Local, authorized demo data server (stdlib only).

Serves deterministic sample pages for every SignalForge scenario — no
external network, no third-party data. The same shapes mirror public
practice sites (books/product listings, RSS feeds, HTML tables).
"""

from __future__ import annotations

import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BOOK_TITLES = [
    "The Silent Archive", "Signals in the Noise", "A Field Guide to Data", "The Last Lighthouse",
    "Cobalt Skies", "The Cartographer's Daughter", "Wintering Animals", "The Glass Observatory",
    "Notes on a Small Blue Planet", "The Iron Orchard", "Harbor Lights", "The Midnight Atlas",
]
AUTHORS = ["M. Alvarez", "J. Okafor", "S. Lindqvist", "R. Haddad", "T. Nguyen", "E. Byrne"]


def _books():
    return [
        {
            "id": i + 1,
            "title": BOOK_TITLES[i],
            "price": round(8.99 + i * 1.37, 2),
            "rating": 3.5 + (i % 3) * 0.5,
            "author": AUTHORS[i % len(AUTHORS)] if (i + 1) % 5 != 0 else None,
        }
        for i in range(len(BOOK_TITLES))
    ]


def _esc(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


class _Handler(BaseHTTPRequestHandler):
    # per-server mutable counters (flaky endpoint)
    counters: dict[str, int] = {}
    lock = threading.Lock()

    def log_message(self, *args):  # silence
        pass

    def _send(self, body: str, status: int = 200, ctype: str = "text/html; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        path, qs = parsed.path, parse_qs(parsed.query)
        books = _books()

        if path == "/robots.txt":
            return self._send("User-agent: *\nDisallow: /private/\n", ctype="text/plain")

        if path == "/books":
            page = int(qs.get("page", ["1"])[0])
            per_page, total_pages = 4, 3
            chunk = books[(page - 1) * per_page: page * per_page]
            cards = "".join(
                f'<article class="book"><h2><a href="/books/{b["id"]}">{_esc(b["title"])}</a></h2>'
                f'<span class="price">${b["price"]:.2f}</span></article>'
                for b in chunk
            )
            nxt = f'<a rel="next" href="/books?page={page + 1}">next</a>' if page < total_pages else ""
            return self._send(f"<html><body>{cards}{nxt}</body></html>")

        if path.startswith("/books/") and path[7:].isdigit():
            b = books[int(path[7:]) - 1]
            author = f'<span class="author">{b["author"]}</span>' if b["author"] else ""
            return self._send(
                f"<html><body><h1>{_esc(b['title'])}</h1>"
                f'<span class="price">${b["price"]:.2f}</span><span class="rating">{b["rating"]}</span>{author}</body></html>'
            )

        if path == "/products":
            links = "".join(f'<a class="product" href="/product/{i}">{p}</a>' for i, p in [(1, "Trail Jacket"), (2, "Alpine Boots"), (3, "Storm Shell")])
            return self._send(f"<html><body>{links}</body></html>")

        if path.startswith("/product/") and path[9:].isdigit():
            pid = int(path[9:])
            names = {1: ("Trail Jacket", "NorthPeak", 129.50), 2: ("Alpine Boots", "NorthPeak", 210.00), 3: ("Storm Shell", "Vela", 349.99)}
            name, brand, price = names[pid]
            ld = (
                '{"@context":"https://schema.org","@type":"Product","name":"' + name + '",'
                '"brand":{"@type":"Brand","name":"' + brand + '"},'
                '"offers":{"@type":"Offer","price":"' + str(price) + '","priceCurrency":"USD"}}'
            )
            return self._send(
                f'<html><head><script type="application/ld+json">{ld}</script></head>'
                f"<body><h1>{name}</h1></body></html>"
            )

        if path == "/table":
            rows = "".join(
                f"<tr><td>{c}</td><td>{r}</td><td>{m}</td></tr>"
                for c, r, m in [("USD", "1.00", "+0.0%"), ("EUR", "0.92", "+0.4%"), ("GBP", "0.79", "-0.2%"), ("JPY", "151.20", "+1.1%"), ("CHF", "0.88", "0.0%")]
            )
            return self._send(
                '<html><body><table id="rates"><thead><tr><th>Currency</th><th>Rate</th><th>Movement</th></tr></thead>'
                f"<tbody>{rows}</tbody></table></body></html>"
            )

        if path == "/feed.xml":
            items = "".join(
                f"<item><title>Release note {i}</title><link>https://example.org/news/{i}</link>"
                f"<guid>news-{i}</guid><pubDate>Mon, 0{i} Jan 2026 09:00:00 GMT</pubDate></item>"
                for i in range(1, 5)
            )
            return self._send(
                f'<?xml version="1.0"?><rss version="2.0"><channel><title>Demo News</title>{items}</channel></rss>',
                ctype="application/rss+xml")

        if path == "/dup":
            return self._send(
                '<html><body>'
                '<a class="article" href="/article/1?utm_source=newsletter">One</a>'
                '<a class="article" href="/article/1#comments">One again</a>'
                '<a class="article" href="/article/2">Two</a>'
                "</body></html>"
            )

        if path.startswith("/article/") and path[9:].isdigit():
            aid = int(path[9:])
            bodies = {1: ("Signals, explained", "Every signal tells a story about where it came from."), 2: ("Noise, tolerated", "Not every blip deserves a response.")}
            title, body = bodies[aid]
            return self._send(f"<html><body><article><h1>{title}</h1><p>{body}</p></article></body></html>")

        if path == "/flaky":
            key = qs.get("key", ["default"])[0]
            fail_times = int(qs.get("failTimes", ["2"])[0])
            with _Handler.lock:
                _Handler.counters[key] = _Handler.counters.get(key, 0) + 1
                call = _Handler.counters[key]
            if call <= fail_times:
                return self._send('{"error":"temporarily unavailable"}', status=503, ctype="application/json")
            return self._send('<html><body><div class="ok">recovered after %d calls</div></body></html>' % call)

        if path == "/slow":
            ms = min(int(qs.get("ms", ["2000"])[0]), 5000)
            time.sleep(ms / 1000)
            return self._send('<html><body><div class="ok">slow but done</div></body></html>')

        if path == "/private/secret":
            return self._send("<html><body><h1>secret</h1></body></html>")

        return self._send("<html><body>not found</body></html>", status=404)


def start_demo_server(host: str = "127.0.0.1", port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    """Start the demo server on a thread; returns (server, base_url)."""
    _Handler.counters = {}
    server = ThreadingHTTPServer((host, port), _Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    actual_port = server.server_address[1]
    return server, f"http://{host}:{actual_port}"

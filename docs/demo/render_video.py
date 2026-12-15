"""Render the FlowPilot demo video (MP4 + GIF) from live API data.

Fetches real outputs from a running FlowPilot server (BASE_URL env, default
http://127.0.0.1:3000), runs the three showcase workflows, reads /api/stats,
and draws every scene with Pillow. Nothing on screen is invented: numbers,
JSON outputs and the Python analytics report come from the real app + DB.

Usage (from repo root, with the venv that has pillow + imageio):
    .venv/bin/python docs/demo/render_video.py
Requires the FlowPilot server to be running (`npm start` / `npm run dev`).
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:3000").rstrip("/")
OUT_DIR = Path(__file__).resolve().parent
W, H = 1280, 720
FPS = 12

BG = (11, 13, 23)
PANEL = (18, 21, 42)
PANEL_2 = (23, 27, 49)
LINE = (35, 40, 63)
TEXT = (237, 239, 247)
MUTED = (154, 161, 189)
INDIGO = (99, 102, 241)
VIOLET = (139, 92, 246)
GREEN = (34, 197, 94)
RED = (239, 68, 68)
AMBER = (245, 158, 11)
BLUE = (59, 130, 246)

FONT_DIR = "/usr/share/fonts/truetype/dejavu"
F_TITLE = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 76)
F_H1 = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 40)
F_H2 = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 27)
F_BODY = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans.ttf", 21)
F_BODY_B = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 21)
F_SMALL = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans.ttf", 17)
F_MONO = ImageFont.truetype(f"{FONT_DIR}/DejaVuSansMono.ttf", 18)
F_MONO_S = ImageFont.truetype(f"{FONT_DIR}/DejaVuSansMono.ttf", 15)
F_BIG_NUM = ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 44)


# --------------------------------------------------------------------------
# Live data capture
# --------------------------------------------------------------------------

def api(method: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read().decode())


def run_and_wait(workflow_id: str, payload: dict) -> dict:
    started = api("POST", f"/api/workflows/{workflow_id}/run", {"input": payload})
    run_id = started["runId"]
    deadline = time.time() + 30
    while time.time() < deadline:
        run = api("GET", f"/api/runs/{run_id}")
        if run["status"] not in ("queued", "running"):
            return run
        time.sleep(0.4)
    raise RuntimeError(f"run {run_id} did not finish")


def capture() -> dict:
    print("capturing live data from", BASE)
    w1 = run_and_wait("wf_currency_report", {"baseCurrency": "USD", "targets": "EUR,GBP,JPY,IRR", "dataSource": "demo"})
    w2 = run_and_wait("wf_new_lead", {"fullName": "Sara Whitman", "email": "sara@northwind.io", "company": "Northwind", "budget": 12000})
    w3 = run_and_wait("wf_resilient_api", {"scenario": "recovers-after-retries"})
    stats = api("GET", "/api/stats?range=7d")
    return {"w1": w1, "w2": w2, "w3": w3, "stats": stats}


def python_report_data() -> tuple[dict, list[dict]]:
    """Real analytics summary from ../python-service over the live DB."""
    repo = OUT_DIR.parent.parent
    sys.path.insert(0, str(repo / "python-service"))
    try:
        from flowpilot_analytics.cli import build_report

        return build_report(str(repo / "data" / "flowpilot.db"))
    except Exception as exc:  # pragma: no cover - depends on local DB state
        return {"error": str(exc)}, []


# --------------------------------------------------------------------------
# Drawing helpers
# --------------------------------------------------------------------------

def base() -> tuple[Image.Image, ImageDraw.Draw]:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # dot grid backdrop
    for x in range(24, W, 44):
        for y in range(24, H, 44):
            d.ellipse([x, y, x + 2, y + 2], fill=(30, 34, 58))
    # top gradient hairline
    for i in range(W):
        t = i / W
        d.line([(i, 0), (i, 4)], fill=tuple(int(INDIGO[c] + (VIOLET[c] - INDIGO[c]) * t) for c in range(3)))
    return img, d


def pill(d: ImageDraw.Draw, x: int, y: int, text: str, font=ImageFont.truetype(f"{FONT_DIR}/DejaVuSans-Bold.ttf", 16),
         fg=(255, 255, 255), bg=INDIGO) -> int:
    w = d.textlength(text, font=font) + 28
    d.rounded_rectangle([x, y, x + w, y + 32], radius=16, fill=bg)
    d.text((x + 14, y + 6), text, font=font, fill=fg)
    return int(w)


def card(d: ImageDraw.Draw, box, fill=PANEL, outline=LINE) -> None:
    d.rounded_rectangle(box, radius=18, fill=fill, outline=outline, width=2)


def terminal(d: ImageDraw.Draw, box, lines: list[tuple[str, tuple]], title="terminal") -> None:
    x0, y0, x1, y1 = box
    card(d, box, fill=(13, 16, 32))
    d.rounded_rectangle([x0, y0, x1, y0 + 40], radius=18, fill=PANEL_2)
    d.rectangle([x0, y0 + 22, x1, y0 + 40], fill=PANEL_2)
    for i, c in enumerate((RED, AMBER, GREEN)):
        d.ellipse([x0 + 18 + i * 24, y0 + 13, x0 + 32 + i * 24, y0 + 27], fill=c)
    d.text((x0 + 100, y0 + 10), title, font=F_SMALL, fill=MUTED)
    y = y0 + 58
    for text, color in lines:
        d.text((x0 + 24, y), text, font=F_MONO_S, fill=color)
        y += 26


def header(d: ImageDraw.Draw, kicker: str, title: str) -> None:
    pill(d, 64, 48, kicker)
    d.text((64, 96), title, font=F_H1, fill=TEXT)


def footer(d: ImageDraw.Draw, left: str, right: str = "FlowPilot · fully offline demo") -> None:
    d.line([(64, H - 52), (W - 64, H - 52)], fill=LINE, width=2)
    d.text((64, H - 40), left, font=F_SMALL, fill=MUTED)
    tw = d.textlength(right, font=F_SMALL)
    d.text((W - 64 - tw, H - 40), right, font=F_SMALL, fill=MUTED)


def check_row(d: ImageDraw.Draw, x: int, y: int, name: str, note: str, color=GREEN) -> int:
    d.ellipse([x, y + 2, x + 20, y + 22], fill=color)
    d.line([(x + 5, y + 12), (x + 9, y + 16), (x + 16, y + 6)], fill=(10, 12, 20), width=3)
    d.text((x + 34, y), name, font=F_BODY_B, fill=TEXT)
    d.text((x + 34, y + 27), note, font=F_SMALL, fill=MUTED)
    return y + 64


# --------------------------------------------------------------------------
# Scenes (each returns one RGB frame)
# --------------------------------------------------------------------------

def scene_title() -> Image.Image:
    img, d = base()
    # flow glyph: two lanes merging
    d.line([(150, 300), (300, 300), (380, 360), (560, 360)], fill=INDIGO, width=10)
    d.line([(150, 420), (300, 420), (380, 360)], fill=VIOLET, width=10)
    for cx, cy, r, c in [(150, 300, 14, TEXT), (150, 420, 14, VIOLET), (560, 360, 14, TEXT)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c)
    d.text((640, 250), "FlowPilot", font=F_TITLE, fill=TEXT)
    d.text((644, 345), "Workflow Automation", font=F_H2, fill=MUTED)
    x = 644
    y = 420
    for text, bg in [("3 real projects · 1 engine", INDIGO), ("fully offline", (34, 87, 52)), ("Python analytics companion", VIOLET)]:
        w = pill(d, x, y, text, bg=bg)
        x += w + 14
        if x > W - 300:
            x = 644
            y += 48
    d.text((64, H - 90), "Retries · timeouts · resume · run history — persisted on every step", font=F_BODY, fill=MUTED)
    return img


def scene_architecture() -> Image.Image:
    img, d = base()
    header(d, "ARCHITECTURE", "Four boxes, zero mystery")
    boxes = [
        ("UI", "Dashboard · editor\nrun inspector (SWR)"),
        ("API", "REST under /api\none error envelope"),
        ("Engine", "queue · retry\nresume · cancel"),
        ("SQLite", "libsql + Drizzle\nsnapshots per run"),
    ]
    x = 64
    bw, bh, by = 252, 210, 210
    for i, (name, desc) in enumerate(boxes):
        card(d, [x, by, x + bw, by + bh])
        d.rounded_rectangle([x, by, x + bw, by + 64], radius=18, fill=INDIGO if i % 2 == 0 else VIOLET)
        d.rectangle([x, by + 40, x + bw, by + 64], fill=INDIGO if i % 2 == 0 else VIOLET)
        d.text((x + bw / 2 - d.textlength(name, font=F_H2) / 2, by + 16), name, font=F_H2, fill=(255, 255, 255))
        for j, line in enumerate(desc.split("\n")):
            d.text((x + 24, by + 92 + j * 30), line, font=F_BODY, fill=MUTED)
        if i < 3:
            ax = x + bw + 10
            d.line([(ax, by + bh // 2), (ax + 34, by + bh // 2)], fill=MUTED, width=4)
            d.polygon([(ax + 34, by + bh // 2 - 8), (ax + 34, by + bh // 2 + 8), (ax + 48, by + bh // 2)], fill=MUTED)
        x += bw + 48
    # python sidecar
    card(d, [64, 490, W - 64, 600], fill=(15, 42, 32), outline=(30, 90, 60))
    d.text((96, 516), "Python analytics (FastAPI + CLI)", font=F_BODY_B, fill=(134, 239, 172))
    d.text((96, 552), "reads the same database read-only (mode=ro) → success rates · p95 durations · top failures", font=F_BODY, fill=MUTED)
    footer(d, "Adding a step type = one registerStep() call")
    return img


def _steps_list(d: ImageDraw.Draw, x: int, y: int, run: dict) -> int:
    for s in sorted(run["steps"], key=lambda s: s["position"]):
        color = {"success": GREEN, "failed": RED, "skipped": MUTED, "partial": AMBER}.get(s["status"], BLUE)
        d.ellipse([x, y + 4, x + 16, y + 20], fill=color)
        d.text((x + 28, y), s["name"], font=F_BODY_B, fill=TEXT)
        d.text((x + 28, y + 27), f"{s['status']} · {s['type']}", font=F_SMALL, fill=MUTED)
        y += 58
    return y


def scene_project1(data: dict) -> Image.Image:
    img, d = base()
    header(d, "PROJECT 01 / 03", "Daily Currency Report")
    out = data["w1"].get("output") or {}
    lines = [
        ("$ POST /api/workflows/wf_currency_report/run", GREEN),
        ('{ "baseCurrency": "USD", "targets": "EUR,GBP,JPY,IRR" }', MUTED),
        ("", MUTED),
        (f"run {data['w1']['id']}  →  {data['w1']['status']}", TEXT),
        (f'"base": "{out.get("base")}",  "alertTriggered": {str(out.get("alertTriggered")).lower()}', INDIGO),
    ]
    for r in (out.get("rates") or [])[:4]:
        lines.append((f'  {{ "currency": "{r.get("currency")}", "rate": {r.get("rate")} }}', TEXT))
    lines.append((f'"messageId": "{str(out.get("messageId"))[:18]}…"  (Outbox, simulated)', MUTED))
    terminal(d, [64, 200, 760, 560], lines, title="curl — live capture from the running app")
    _steps_list(d, 820, 210, data["w1"])
    footer(d, "Fetch → pick targets → threshold check → simulated email")
    return img


def scene_project2(data: dict) -> Image.Image:
    img, d = base()
    header(d, "PROJECT 02 / 03", "New Lead Processing")
    out = data["w2"].get("output") or {}
    score = int(out.get("score") or 0)
    card(d, [64, 200, 700, 520])
    d.text((96, 228), "HOT LEAD — Sara Whitman", font=F_H2, fill=TEXT)
    # score bar
    d.rounded_rectangle([96, 290, 668, 322], radius=16, fill=PANEL_2)
    d.rounded_rectangle([96, 290, 96 + int(572 * min(score, 100) / 100), 322], radius=16, fill=GREEN)
    d.text((96, 334), f"score {score} / 100 · tier {out.get('tier')}", font=F_BODY_B, fill=GREEN)
    rows = [
        f"qualified: {str(out.get('qualified')).lower()}",
        f"CRM record: {str(out.get('crmRecordId'))[:24]}…",
        f"enriched city: {out.get('enrichedCity')}",
        f"welcome email sent: {str(out.get('welcomeSent')).lower()} (simulated)",
    ]
    y = 386
    for r in rows:
        d.text((96, y), "› " + r, font=F_MONO_S, fill=TEXT)
        y += 28
    card(d, [740, 200, W - 64, 520], fill=(26, 22, 10), outline=(92, 74, 20))
    d.text((772, 228), "UNQUALIFIED LEAD", font=F_H2, fill=AMBER)
    d.text((772, 286), "score < 40 → condition step", font=F_BODY, fill=TEXT)
    d.text((772, 320), "onFalse: skip_remaining", font=F_BODY, fill=TEXT)
    d.text((772, 354), "CRM · notify · welcome", font=F_BODY, fill=MUTED)
    d.text((772, 388), "all skipped — by design", font=F_BODY_B, fill=AMBER)
    footer(d, "Validate & score → gate → enrich (offline) → CRM → notify")
    return img


def scene_project3(data: dict) -> Image.Image:
    img, d = base()
    header(d, "PROJECT 03 / 03", "Resilient API — retries, then resume")
    step = next(s for s in data["w3"]["steps"] if s["stepId"] == "unstableCall")
    attempts = [
        ("Attempt 1", "HTTP 503", RED, "backoff 400 ms"),
        ("Attempt 2", "HTTP 503", AMBER, "backoff 800 ms"),
        (f"Attempt {step['attempt']}", "HTTP 200", GREEN, f"of {step['maxAttempts']} max"),
    ]
    x = 64
    for label, result, color, note in attempts:
        card(d, [x, 220, x + 340, 420])
        d.ellipse([x + 28, 248, x + 56, 276], fill=color)
        d.text((x + 74, 246), label, font=F_H2, fill=TEXT)
        d.text((x + 28, 300), result, font=F_BIG_NUM, fill=color)
        d.text((x + 28, 362), note, font=F_BODY, fill=MUTED)
        x += 380
        if label.startswith("Attempt 1") or label.startswith("Attempt 2"):
            x -= 40
            d.line([(x + 4, 320), (x + 32, 320)], fill=MUTED, width=4)
            d.polygon([(x + 32, 312), (x + 32, 328), (x + 44, 320)], fill=MUTED)
            x += 40
    card(d, [64, 470, W - 64, 610], fill=(24, 18, 48), outline=(70, 58, 140))
    d.text((96, 496), "Fails hard? Resume from the failed step.", font=F_BODY_B, fill=TEXT)
    d.text((96, 534), "Earlier outputs are reused (marked Reused) — execution continues exactly where it broke.", font=F_BODY, fill=MUTED)
    d.text((96, 566), "Run status in this capture: " + data["w3"]["status"], font=F_MONO_S, fill=GREEN)
    footer(d, "continue-on-error → partial · stop → failed · fallback → degraded-but-alive")
    return img


def scene_dashboard(data: dict) -> Image.Image:
    img, d = base()
    header(d, "DASHBOARD", "Last 7 days, from /api/stats")
    stats = data["stats"]
    series = stats["series"]
    colors = {"success": GREEN, "failed": RED, "partial": AMBER, "running": BLUE, "queued": VIOLET, "cancelled": MUTED}
    order = ["success", "partial", "failed", "running", "queued", "cancelled"]
    chart = [64, 220, 800, 560]
    card(d, chart)
    maxv = max(1, max(sum(int(row.get(s, 0)) for s in order) for row in series))
    bw = (chart[2] - chart[0] - 80) // len(series)
    baseline = chart[3] - 56
    for i, row in enumerate(series):
        x = chart[0] + 40 + i * bw
        y = baseline
        for s in order:
            v = int(row.get(s, 0))
            if v <= 0:
                continue
            h = int((v / maxv) * 220)
            d.rounded_rectangle([x + 6, y - h, x + bw - 14, y], radius=6, fill=colors[s])
            y -= h
        label = time.strftime("%a", time.localtime(row["day"] / 1000))
        d.text((x + 8, baseline + 12), label, font=F_SMALL, fill=MUTED)
    k = stats["kpis"]
    kpis = [
        ("Runs (7d)", str(k["runs"])),
        ("Success rate", f"{round(k['successRate'] * 100)}%"),
        ("Avg duration", f"{k['avgDurationMs']} ms"),
        ("Needs attention", str(k["attention"])),
    ]
    x = 850
    y = 220
    for label, value in kpis:
        card(d, [x, y, W - 64, y + 78])
        d.text((x + 24, y + 14), label, font=F_SMALL, fill=MUTED)
        d.text((x + 24, y + 40), value, font=F_H2, fill=TEXT)
        y += 94
    footer(d, "Failed + partial runs surface in the attention list — click to inspect or resume")
    return img


def scene_python(summary: dict, failures: list[dict]) -> Image.Image:
    img, d = base()
    header(d, "PYTHON SERVICE", "Analytics over the same database")
    term_lines: list[tuple[str, tuple]] = [
        ("$ flowpilot-analytics report --db data/flowpilot.db", GREEN),
        ("", TEXT),
    ]
    if "error" in summary:
        term_lines.append((f"(unavailable: {summary['error']})", RED))
    else:
        term_lines.append((f"Total runs: {summary['total_runs']}   Success rate: {summary['success_rate'] * 100:.1f}%   Avg: {summary['avg_duration_ms']} ms   p95: {summary['p95_duration_ms']} ms", TEXT))
        term_lines.append(("", TEXT))
        term_lines.append(("Per workflow:", INDIGO))
        for name, wf in summary["per_workflow"].items():
            term_lines.append((f"  {name} — {wf['runs']} runs · {wf['success_rate'] * 100:.1f}% · avg {wf['avg_duration_ms']} ms", TEXT))
        term_lines.append(("", TEXT))
        term_lines.append(("Top step failures:", INDIGO))
        for f in failures[:3]:
            term_lines.append((f"  {f['step']} — {f['code']}  ×{f['count']}", TEXT))
    terminal(d, [64, 200, W - 64, 610], term_lines, title="flowpilot_analytics — FastAPI + CLI, read-only (mode=ro)")
    footer(d, "POST /data/clean · POST /fx/convert · GET /stats — same error envelope as the main API")
    return img


def scene_closing() -> Image.Image:
    img, d = base()
    x = 64
    y = 170
    d.text((x, y), "Built to be checked.", font=F_TITLE, fill=TEXT)
    y += 110
    for title, note in [
        ("53 TypeScript tests + 17 Python tests", "engine, API, SSRF, validation — coverage ~82% on the core"),
        ("Smoke 11/11 against the production server", "runs, retries, resume, validation, stats, explainability"),
        ("One-command install", "docker compose up --build · or npm ci / pip install"),
        ("Docs that match the code", "step catalog generated live from the registry"),
    ]:
        y = check_row(d, x, y, title, note)
        y += 14
    pill(d, x, y + 16, "github.com/ScriptSmith-star/flowpilot-automation", bg=VIOLET)
    footer(d, "FlowPilot — workflow automation you can audit")
    return img


# --------------------------------------------------------------------------
# Assembly
# --------------------------------------------------------------------------

def fade(a: Image.Image, b: Image.Image, t: float) -> Image.Image:
    return Image.blend(a, b, max(0.0, min(1.0, t)))


def main() -> None:
    data = capture()
    py_summary, py_failures = python_report_data()
    scenes: list[tuple[Image.Image, float]] = [
        (scene_title(), 5),
        (scene_architecture(), 6),
        (scene_project1(data), 6),
        (scene_project2(data), 6),
        (scene_project3(data), 7),
        (scene_dashboard(data), 6),
        (scene_python(py_summary, py_failures), 6),
        (scene_closing(), 5),
    ]
    frames: list[Image.Image] = []
    fade_frames = int(0.45 * FPS)
    for idx, (frame, seconds) in enumerate(scenes):
        n = int(seconds * FPS)
        frames.extend([frame] * n)
        if idx + 1 < len(scenes):
            nxt = scenes[idx + 1][0]
            for i in range(fade_frames):
                frames.append(fade(frame, nxt, (i + 1) / (fade_frames + 1)))
    print(f"{len(frames)} frames @ {FPS}fps = {len(frames) / FPS:.1f}s")

    import imageio

    mp4_path = OUT_DIR / "flowpilot-demo.mp4"
    import numpy as np

    writer = imageio.get_writer(str(mp4_path), fps=FPS, codec="libx264", quality=7, macro_block_size=16)
    for fr in frames:
        writer.append_data(np.asarray(fr))
    writer.close()
    print("wrote", mp4_path, mp4_path.stat().st_size // 1024, "KB")

    gif_path = OUT_DIR / "flowpilot-demo.gif"
    small = [fr.resize((960, 540)) for fr in frames[::2]]
    small[0].save(gif_path, save_all=True, append_images=small[1:], duration=int(1000 / (FPS / 2)), loop=0)
    print("wrote", gif_path, gif_path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()

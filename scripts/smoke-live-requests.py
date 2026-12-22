#!/usr/bin/env python3
"""Check Live requests against a temporary sibling Core and a gated loopback SSE server."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import queue
import re
import secrets
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from panel_browser import PanelBrowser, launch_chromium

spec = importlib.util.spec_from_file_location("core_smoke", Path(__file__).with_name("smoke-lts-panel-core.py"))
core = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = core
spec.loader.exec_module(core)

LIVE = "/v0/management/live-requests"
MODEL = "live-demo"
TARGET = "local-upstream"
PROMPT = "private-input-" + secrets.token_hex(12)
OUTPUT = "private-output-" + secrets.token_hex(12)
REASONING = "private-reasoning-" + secrets.token_hex(12)


class Stream:
    """The test, not elapsed time, decides when each SSE message reaches Core."""

    def __init__(self):
        self.accepted = threading.Event()
        self.chunks = queue.Queue()

    def wait(self):
        if not self.accepted.wait(12):
            raise AssertionError("Core did not dispatch the expected request to the local fixture")


@contextmanager
def upstream():
    streams = [Stream() for _ in range(3)]
    pending = queue.Queue()
    for stream in streams:
        pending.put(stream)

    class Chat(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if self.path != "/v1/chat/completions" or body.get("model") != TARGET or not body.get("stream"):
                self.send_error(400)
                return
            try:
                stream = pending.get_nowait()
            except queue.Empty:
                self.send_error(429)
                return
            stream.accepted.set()
            try:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                while True:
                    chunk = stream.chunks.get(timeout=90)
                    delta = {"reasoning_content": chunk} if chunk == REASONING else {"content": chunk}
                    event = {
                        "id": "chatcmpl-local", "object": "chat.completion.chunk",
                        "model": TARGET, "created": int(time.time()),
                        "choices": [{"index": 0, "delta": delta if chunk else {},
                                     "finish_reason": None if chunk else "stop"}],
                    }
                    self.wfile.write(b"data: " + json.dumps(event).encode() + b"\n\n")
                    if chunk is None:
                        self.wfile.write(b"data: [DONE]\n\n")
                        return
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, queue.Empty):
                return

    with ThreadingHTTPServer(("127.0.0.1", 0), Chat) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/v1", streams
        finally:
            for stream in streams:
                stream.chunks.put(None)
            server.shutdown()
            thread.join(timeout=3)


def configure(api, base_url):
    core.write_config(api, "/config/api-keys/openai-compatibility", [{
        "name": "local-live", "base-url": base_url,
        "keys": [{"api-key": secrets.token_hex(16)}],
        "models": [{"alias": MODEL, "name": TARGET}],
    }])
    core.write_config(api, "/config/flow-control", {
        "version": 3, "enabled": True,
        "queue": {"max-waiting": 2, "max-wait-ms": 90000},
        "rules": [{"id": "live-limit", "stage": "attempt", "scope": "account", "max-concurrent": 2}],
    })
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        applied = core.request_json(api, "/v0/management/flow-control")
        if MODEL in applied["models"] and applied["policy"].get("enabled"):
            return
        time.sleep(0.1)
    raise AssertionError("Temporary Core did not apply the local model and Flow policy")


def connect(page, app, api):
    page.goto(app + "#/login")
    page.get_by_label("Custom Connection URL:", exact=True).check(force=True)
    page.get_by_role("textbox", name="Custom Connection URL:", exact=True).fill(api)
    page.locator('input[name="cpa-management-key"]').fill(core.MANAGEMENT_KEY)
    page.get_by_label("Remember password").check(force=True)
    page.get_by_role("button", name="Login", exact=True).click()
    page.wait_for_url(re.compile(r".*#/$"))
    page.goto(app + "?live-check#/analytics/live-requests")
    expect(page.get_by_test_id("live-empty")).to_be_visible(timeout=15000)


def start_stream(stack, api):
    # Send the request now. Reading the response would block until the first gate opens.
    conn = HTTPConnection("127.0.0.1", urlsplit(api).port, timeout=15)
    stack.callback(conn.close)
    conn.request("POST", "/v1/chat/completions", json.dumps({
        "model": MODEL, "stream": True, "messages": [{"role": "user", "content": PROMPT}],
    }), {"Content-Type": "application/json", "Authorization": "Bearer " + core.CLIENT_API_KEY})
    return conn


def check_workspace(page, api, streams, artifacts):
    first, second, third = streams
    summary = page.get_by_test_id("live-summary")
    rows = page.get_by_test_id("live-request")
    account = page.get_by_test_id("live-account")
    refresh = page.get_by_test_id("live-refresh")
    toggle = page.get_by_test_id("live-toggle")

    def capture(label):
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        content = page.get_by_test_id("live-requests").inner_text()
        if any(value in content for value in (PROMPT, OUTPUT, REASONING, core.CLIENT_API_KEY, core.MANAGEMENT_KEY)):
            raise AssertionError("Live requests exposed private data")
        if artifacts:
            page.screenshot(path=artifacts / f"{label}.png", animations="disabled", full_page=True)

    def totals(total, active, streaming, queued=0):
        expect(summary).to_have_attribute("data-total", str(total), timeout=12000)
        expect(summary).to_have_attribute("data-streaming", str(streaming))
        expect(summary).to_have_attribute("data-queued", str(queued))
        expect(summary).to_have_attribute("data-active-accounts", str(int(active > 0)))
        expect(rows).to_have_count(total)
        expect(account).to_have_count(int(active > 0))
        if active:
            expect(account).to_have_attribute("data-active", str(active))

    totals(0, 0, 0)
    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    with ExitStack() as stack:
        a = start_stream(stack, api)
        first.wait()
        refresh.press("Enter")
        totals(1, 1, 0)
        expect(refresh).to_be_focused()
        expect(rows).to_have_attribute("data-stage", "waiting")
        expect(rows).to_have_attribute("data-attempts", "1")
        expect(rows).to_have_attribute("data-bytes", "0")
        expect(rows).to_contain_text(MODEL)
        expect(rows).to_contain_text(TARGET)
        request_id = rows.get_attribute("data-id")
        assert request_id
        capture("waiting")

        first.chunks.put(REASONING)
        response = stack.enter_context(a.getresponse())
        assert response.status == 200
        toggle.click()
        expect(toggle).to_have_attribute("aria-pressed", "false")
        totals(1, 1, 1)
        expect(rows).to_have_attribute("data-stage", "streaming")
        expect(rows).to_have_attribute("data-id", request_id)
        initial = int(rows.get_attribute("data-bytes"))
        assert initial > 0
        expect(rows).to_contain_text("TTFT")
        expect(rows).not_to_contain_text("TTFA")
        first.chunks.put(OUTPUT)
        expect(rows).not_to_have_attribute("data-bytes", str(initial), timeout=12000)
        assert int(rows.get_attribute("data-bytes")) > initial
        expect(rows).to_contain_text("TTFA")

        b = start_stream(stack, api)
        second.wait()
        second.chunks.put(OUTPUT)
        cancelled = stack.enter_context(b.getresponse())
        assert cancelled.status == 200
        totals(2, 2, 2)
        c = start_stream(stack, api)
        totals(3, 2, 2, queued=1)
        queued = page.locator('[data-testid="live-request"][data-stage="queued"]')
        expect(queued).to_have_count(1)
        queued_id = queued.get_attribute("data-id")
        assert queued_id and queued_id != request_id and not third.accepted.is_set()
        sample = core.request_json(api, LIVE + "?limit=1")
        assert sample["partial"] and len(sample["requests"]) == 1 and sample["total"] == 3
        assert sample["requests"][0]["id"] == request_id and sample["accounts"][0]["active"] == 2
        assert "first_byte_ms" in sample["requests"][0] and "last_activity_ms" in sample["requests"][0]
        assert 0 <= sample["requests"][0]["ttft_ms"] <= sample["requests"][0]["ttfa_ms"]
        if any(value in json.dumps(sample) for value in (PROMPT, OUTPUT, REASONING, core.CLIENT_API_KEY)):
            raise AssertionError("Live request API exposed private data")
        capture("streaming-and-queued")
        links = rows.get_by_role("link")
        expect(links).to_have_count(3)
        assert len(set(links.evaluate_all("items => items.map(a => a.getAttribute('aria-label'))"))) == 3

        # Follow the request's real diagnostic record while its stream is still open.
        diagnostic = sample["requests"][0]["diagnostics_id"]
        detail_path = "/v0/management/cache-diagnostics/requests/" + diagnostic
        with page.expect_response(lambda item: urlsplit(item.url).path == detail_path) as detail:
            rows.first.get_by_role("link").click()
        assert detail.value.status == 200
        expect(page.locator("#cache-inspection-heading")).to_contain_text(re.compile(f"{MODEL}|{TARGET}"))
        page.locator('nav a[href$="/analytics/live-requests"]').last.click()
        totals(3, 2, 2, queued=1)
        expect(rows.first).to_have_attribute("data-id", request_id)

        for language in ("ru", "zh-TW", "zh-CN"):
            page.evaluate("""language => localStorage.setItem('cli-proxy-language',
                JSON.stringify({state:{language},version:0}))""", language)
            page.reload()
            totals(3, 2, 2, queued=1)
            expect(rows.first).to_have_attribute("data-id", request_id)
            capture("live-" + language)
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_function("document.getElementById('main-sidebar')?.getBoundingClientRect().right <= 1")
        capture("live-mobile")
        for target in (toggle, refresh, rows.first.get_by_role("link")):
            assert target.evaluate("el => el.offsetHeight >= 44")
        rows.first.scroll_into_view_if_needed()
        expect(rows.first).to_be_in_viewport()
        if artifacts:
            # The instance shell scrolls inside an iframe. Expand only the
            # screenshot viewport to include all three cards at phone width.
            page.set_viewport_size({"width": 390, "height": 1600})
            expect(rows.last).to_be_in_viewport()
        capture("streaming-mobile")
        page.set_viewport_size({"width": 390, "height": 844})

        # No terminal frame is sent for b. Only downstream cancellation frees this slot.
        cancelled.close()
        b.close()
        third.wait()
        totals(2, 2, 1)
        expect(page.locator('[data-testid="live-request"][data-stage="waiting"]')).to_have_attribute(
            "data-id", queued_id)
        first.chunks.put(None)
        assert b"[DONE]" in response.read()
        totals(1, 1, 0)
        expect(rows).to_have_attribute("data-id", queued_id)
        third.chunks.put(OUTPUT)
        third.chunks.put(None)
        with c.getresponse() as final:
            assert final.status == 200 and b"[DONE]" in final.read()
        totals(0, 0, 0)
        expect(page.get_by_test_id("live-empty")).to_be_visible()
        capture("empty")

    # Only the unsupported-backend response is mocked. Retry against the real server.
    route = re.compile(re.escape(api + LIVE) + r"(?:\?.*)?$")
    page.route(route, lambda item: item.fulfill(status=404, body="Not found",
                                                headers={"Access-Control-Allow-Origin": "*"}))
    expect(page.get_by_test_id("live-error")).to_be_visible(timeout=12000)
    page.unroute(route)
    refresh.click()
    expect(page.get_by_test_id("live-error")).not_to_be_visible()
    expect(page.get_by_test_id("live-empty")).to_be_visible()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core-dir", type=Path, default=core.DEFAULT_CORE_DIR)
    parser.add_argument("--artifacts-dir", type=Path)
    args = parser.parse_args()
    if not core.INDEX_HTML.is_file():
        raise SystemExit("Build the Panel with npm run build before this smoke.")
    if args.artifacts_dir:
        args.artifacts_dir.mkdir(parents=True, exist_ok=True)
    for name in tuple(os.environ):
        if name.upper() in {"HOME_JWT", "DEPLOY", "CLIPROXYAPI_PANEL_GITHUB_TOKEN", "MANAGEMENT_STATIC_PATH",
                            "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"} or name.upper().startswith(
                ("PGSTORE_", "OBJECTSTORE_", "GITSTORE_")):
            os.environ.pop(name)
    os.environ.update(GOPROXY="off", GONOPROXY="none", NO_PROXY="127.0.0.1,localhost")
    with tempfile.TemporaryDirectory(prefix="cpa-live-") as tmp, upstream() as (base_url, streams), \
            core.run_core(args.core_dir.resolve(), Path(tmp)) as runtime:
        api = runtime.api_url
        configure(api, base_url)
        port = core.find_free_port()
        app = f"http://127.0.0.1:{port}/management.html"
        with core.run_static_server(port), sync_playwright() as pw:
            browser = launch_chromium(pw, headless=True)
            try:
                context = browser.new_context(locale="en-US", has_touch=True, viewport={"width": 1440, "height": 960})
                context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(
                    (api + "/", f"http://127.0.0.1:{port}/")) else route.abort())
                context.add_init_script("""if (!localStorage.getItem('cli-proxy-language')) localStorage.setItem('cli-proxy-language',
                    JSON.stringify({state:{language:'en'},version:0}));""")
                page = PanelBrowser(context.new_page())
                page.set_default_timeout(15000)
                connect(page, app, api)
                check_workspace(page, api, streams, args.artifacts_dir)
            finally:
                browser.close()
    print("PASS: real loopback Core and SSE, pause/refresh/resume, waiting, bytes, concurrency, "
          "diagnostic link and return, queue promotion, cancellation and completion, "
          "mobile layout, mock 404 and live recovery")


if __name__ == "__main__":
    main()

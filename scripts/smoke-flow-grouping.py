#!/usr/bin/env python3
"""On-demand Flow observation regression with synthetic Core responses only."""
from __future__ import annotations

import copy
import importlib.util
import json
import re
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from queue import Empty, Queue
from urllib.parse import parse_qs, urlparse

from panel_browser import PanelBrowser, launch_chromium
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("panel_smoke", ROOT / "scripts/smoke-lts-panel.py")
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
FIXTURE = json.loads((ROOT / "src/lts/flowControl/fixtures/grouped-summary.json").read_text())
OUTPUT = ROOT / "local/flow-grouping-smoke"


def flow_payload(state, view="total"):
    payload = copy.deepcopy(FIXTURE)
    payload.update({"events-supported": True, "events-enabled": True, "events-interval-ms": 500})
    payload["policy"] = {"version": 3, "enabled": True, "rules": []}
    sample = payload["state"]
    sample["sampled-at"] = datetime.now(timezone.utc).isoformat()
    sample["process-id"] = state.flow_process
    if not state.flow_grouping:
        payload["features"] = ["grouped-summary"]  # Old draft capability must not enable new views.
    if view == "total" or not state.flow_grouping:
        sample.pop("breakdown", None)
    else:
        breakdown = sample["breakdown"]
        if view != "model":
            # Preserve the shared fixture's stage totals; only the chosen identity is emitted.
            first = FIXTURE["accounts" if view == "account" else "keys"][0]["ref"] if view != "provider" else "p"
            breakdown["view"] = view
            breakdown["groups"] = [
                {"stage": "attempt", view: first, "active": 4, "waiting": 2},
                {"stage": "request", **({view: first} if view == "key" else {}), "active": 2, "waiting": 0},
            ]
        if view == "model" and getattr(state, "many_models", False):
            for i in range(8):
                breakdown["groups"].append({"stage": "attempt", "model": f"extra-{i}", "provider": "p", "active": 1, "waiting": 0})
                sample["active-attempts"] += 1
        if state.flow_partial:
            sample["active-attempts"] += 1
            breakdown["omitted"]["active-attempts"] = 1
            breakdown["truncated"] = True
    return payload


class GroupedCore(base.MockCoreHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/v0/management/flow-control":
            self.state.record("GET", parsed.path, parsed.query)
            payload = flow_payload(self.state)
            assert "breakdown" not in payload["state"]
            self._send_json(payload)
        elif parsed.path == "/v0/management/flow-control/events":
            view = parse_qs(parsed.query).get("view", ["total"])[0]
            self.state.record("GET", parsed.path, parsed.query)
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            with self.state.flow_lock:
                self.state.flow_open += 1
            try:
                while not self.state.flow_stop.is_set():
                    frames = getattr(self.state, "model_frames", None) if view == "model" else None
                    if frames is not None:
                        try:
                            sample = frames.get(timeout=0.2)
                        except Empty:
                            continue
                    else:
                        sample = flow_payload(self.state, "model" if self.state.flow_wrong_view and view == "account" else view)["state"]
                    frame = {"schema-version": 3, "state": sample}
                    self.wfile.write(("event: snapshot\ndata: " + json.dumps(frame) + "\n\n").encode())
                    self.wfile.flush()
                    if frames is None:
                        self.state.flow_stop.wait(0.2)
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                with self.state.flow_lock:
                    self.state.flow_open -= 1
        else:
            super().do_GET()


def check_live_picker_focus(page, state, trend, trigger, picker):
    # Advance the same subscription on demand so the focused row expires exactly on frame 61.
    state.model_frames = Queue()
    start = datetime.now(timezone.utc) + timedelta(seconds=1)

    def emit(index, *, beta_active=False):
        sample = flow_payload(state, "model")["state"]
        sample["sampled-at"] = (start + timedelta(milliseconds=500 * index)).isoformat()
        if not beta_active:
            sample["breakdown"]["groups"] = [g for g in sample["breakdown"]["groups"] if g["model"] != "beta"]
            sample["active-attempts"] -= 1
            sample["waiting"] -= 1
        state.model_frames.put(sample)

    for index in range(60):
        emit(index, beta_active=index == 0)
    trigger.focus()
    page.keyboard.press("Enter")
    close = picker.get_by_role("button", name="Close", exact=True)
    auto = picker.get_by_role("button", name="Auto", exact=True)
    manual = picker.get_by_role("button", name="Manual", exact=True)
    beta = picker.get_by_role("checkbox", name="p · beta", exact=True)
    expect(close).to_be_focused()
    auto.click()
    expect(trend).to_have_attribute("data-samples", "60")
    expect(picker.get_by_role("checkbox")).to_have_count(2)
    close.focus()
    page.keyboard.press("Shift+Tab")
    expect(beta).to_be_focused()
    emit(60)
    expect(beta).to_have_count(0)
    expect(auto).to_be_focused()
    page.keyboard.press("Tab")
    expect(manual).to_be_focused()
    page.keyboard.press("Enter")
    expect(manual).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".sidebar.open")).to_have_count(0)

    # A control can also become disabled without leaving the DOM.
    clear = picker.get_by_role("button", name="Clear selection", exact=True)
    clear.focus()
    page.keyboard.press("Enter")
    expect(clear).to_be_disabled()
    expect(manual).to_be_focused()
    close.focus()
    page.keyboard.press("Shift+Tab")
    expect(picker.get_by_role("checkbox", name="p · alpha", exact=True)).to_be_focused()
    page.keyboard.press("Tab")
    expect(close).to_be_focused()

    # Beta stays focused while eligible, then falls outside the eight automatic lines.
    auto.click()
    emit(61, beta_active=True)
    beta.focus()
    state.many_models = True
    emit(62)
    expect(picker.get_by_role("searchbox")).to_be_visible()
    expect(beta).to_be_focused()
    emit(63)
    expect(beta).to_be_disabled()
    expect(auto).to_be_focused()
    page.keyboard.press("Escape")
    expect(picker).to_have_count(0)
    expect(trigger).to_be_focused()
    state.many_models = False
    state.model_frames = None


def run():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    state = base.MockCoreState()
    state.flow_grouping, state.flow_partial, state.flow_wrong_view = True, False, False
    state.flow_process, state.flow_open = "grouped-fixture", 0
    state.flow_lock, state.flow_stop = threading.Lock(), threading.Event()
    app_port, api_port = base.find_free_port(), base.find_free_port()
    app_url, api_url = f"http://127.0.0.1:{app_port}/management.html", f"http://127.0.0.1:{api_port}"
    errors = []
    with base.run_server(base.StaticPanelHandler, app_port), base.run_server(GroupedCore, api_port, state), sync_playwright() as p:
        browser = launch_chromium(p)
        context = browser.new_context(locale="en-US", viewport={"width": 1440, "height": 1100})
        context.add_init_script("localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language:'en'},version:0}));")
        page = PanelBrowser(context.new_page())
        page.set_default_timeout(15000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        events = lambda: [request for request in state.requests if "/flow-control/events" in request]
        try:
            page.goto(app_url + "#/login")
            page.get_by_label("Custom Connection URL:").check(force=True)
            page.get_by_placeholder("Eg: https://example.com:8317").fill(api_url)
            page.locator('input[name="cpa-management-key"]').fill("smoke-management-key")
            page.get_by_role("button", name=re.compile(r"^(Login|Connect)$", re.I)).click()
            page.wait_for_url(re.compile(r".*#/$"))
            page.goto(app_url + "#/analytics/flow")
            monitor = page.get_by_role("region", name="Runtime status", exact=True)
            trend = page.get_by_test_id("flow-trend")
            expect(trend).to_have_attribute("data-view", "total")
            expect(trend).to_have_attribute("data-samples", "0")
            page.wait_for_timeout(700)
            assert not events(), events()
            # Choosing a view while stopped does not begin observation.
            trend.get_by_role("combobox", name="Observation view", exact=True).select_option("model")
            trend.get_by_role("combobox", name="Observation view", exact=True).select_option("total")
            trend.get_by_role("combobox", name="Metric", exact=True).select_option("overview")
            page.wait_for_timeout(300)
            assert not events(), events()
            monitor.get_by_role("button", name="Observe live", exact=True).click()
            expect(trend.locator("canvas")).to_be_visible()
            expect(trend.locator("[data-series-label]")).to_have_count(3)
            assert events()[-1].endswith("/events"), events()
            trend.get_by_role("combobox", name="Observation view", exact=True).select_option("model")
            expect(trend.locator("[data-series-label]")).to_have_count(2)
            assert events()[-1].endswith("?view=model"), events()
            assert sorted(trend.locator("[data-series-label]").evaluate_all("nodes => nodes.map(n => n.dataset.seriesLabel)")) == ["p · alpha", "p · beta"]
            before = len(events())
            trend.get_by_role("combobox", name="Metric", exact=True).select_option("requests")
            expect(trend.locator('[data-series-label="public-alpha"] strong')).to_have_text("2")
            trend.get_by_role("combobox", name="Metric", exact=True).select_option("attempts")
            plot = trend.locator("canvas")
            expect(plot).to_be_visible()
            assert plot.bounding_box()["height"] >= 300
            assert trend.bounding_box()["height"] < 600
            expect(trend.get_by_role("searchbox")).to_have_count(0)
            beta = trend.locator('[data-series-label="p · beta"] i')
            color = beta.evaluate("el => getComputedStyle(el).borderTopColor")
            trend.get_by_role("checkbox", name="p · alpha", exact=True).uncheck()
            expect(trend.get_by_role("button", name="Manual", exact=True)).to_have_attribute("aria-pressed", "true")
            assert color == beta.evaluate("el => getComputedStyle(el).borderTopColor")
            trend.get_by_role("button", name="Auto", exact=True).click()
            expect(trend.get_by_role("checkbox", name="p · alpha", exact=True)).to_be_checked()
            state.many_models = True
            expect(trend.locator("[data-series-label]")).to_have_count(9)
            expect(trend.locator('[data-series-label="Other"] strong')).to_have_text("2")
            expect(trend.get_by_role("checkbox", name="p · extra-7", exact=True)).to_be_disabled()
            trend.get_by_role("button", name="Clear selection", exact=True).click()
            expect(trend.locator("[data-series-label]")).to_have_count(0)
            trend.get_by_label("Search lines", exact=True).fill("no-such-model")
            expect(trend.get_by_text("No matching lines.", exact=True)).to_be_visible()
            trend.get_by_label("Search lines", exact=True).fill("alpha")
            trend.get_by_role("checkbox", name="p · alpha", exact=True).check()
            expect(trend.locator("[data-series-label]")).to_have_count(1)
            expect(trend.locator('[data-series-label="p · alpha"] strong')).to_have_text("3")
            page.set_viewport_size({"width": 390, "height": 844})
            if page.locator('.sidebar.open').count():
                page.locator('button.mobile-menu-btn').click()
            trigger = trend.get_by_role("button", name=re.compile("Choose lines"))
            trigger.click()
            picker = page.get_by_role("dialog", name="Chart lines")
            expect(picker).to_be_visible()
            picker.get_by_role("checkbox", name="p · beta", exact=True).check()
            page.keyboard.press("Escape")
            expect(picker).to_have_count(0)
            expect(trigger).to_be_focused()
            expect(trend.locator("[data-series-label]")).to_have_count(2)
            assert plot.bounding_box()["height"] >= 220
            state.many_models = False
            check_live_picker_focus(page, state, trend, trigger, picker)
            page.set_viewport_size({"width": 1440, "height": 1100})
            assert len(events()) == before, events()

            # Keep sending old-view frames after the new subscription: none may enter history.
            state.flow_wrong_view = True
            trend.get_by_role("combobox", name="Observation view", exact=True).select_option("account")
            expect(trend).to_have_attribute("data-samples", "0")
            page.wait_for_timeout(600)
            expect(trend).to_have_attribute("data-samples", "0")
            assert events()[-1].endswith("?view=account"), events()
            state.flow_wrong_view = False
            expect(trend.locator('[data-series-label="Credential A"]')).to_have_count(1)
            expect(trend.get_by_role("option", name="Active requests", exact=True)).to_have_attribute("disabled", "")

            # Exercise late failures and disabled frames even when a transport ignores abort.
            # The real stream's abort behavior cannot prove the hook's generation guard alone.
            for failure in ["http", "disabled"]:
                page.evaluate("""kind => {
                  const original = window.fetch;
                  window.__flowRaceDelivered = false;
                  window.__flowRaceStarted = false;
                  window.fetch = (url, options) => {
                    if (!String(url).includes('/flow-control/events?view=provider')) return original(url, options);
                    window.fetch = original;
                    window.__flowRaceStarted = true;
                    if (kind === 'http') return new Promise(resolve => setTimeout(() => {
                      window.__flowRaceDelivered = true;
                      resolve(new Response('', {status:409}));
                    }, 700));
                    return Promise.resolve(new Response(new ReadableStream({ start(controller) {
                      setTimeout(() => {
                        controller.enqueue(new TextEncoder().encode('event: snapshot\\ndata: {"realtime-disabled":true}\\n\\n'));
                        window.__flowRaceDelivered = true;
                        controller.close();
                      }, 700);
                    }}), {headers:{'Content-Type':'text/event-stream'}}));
                  };
                }""", failure)
                trend.get_by_role("combobox", name="Observation view", exact=True).select_option("provider")
                page.wait_for_function("window.__flowRaceStarted === true")
                trend.get_by_role("combobox", name="Observation view", exact=True).select_option("account")
                page.wait_for_function("window.__flowRaceDelivered === true")
                expect(monitor.locator('[data-state="live"]')).to_be_visible()
                expect(trend.locator('[data-series-label="Credential A"]')).to_have_count(1)

            # Each other dimension uses only its own explicit subscription query.
            for dimension, label in [("key", "Caller A"), ("provider", "p"), ("account", "Credential A")]:
                trend.get_by_role("combobox", name="Observation view", exact=True).select_option(dimension)
                expect(trend.locator(f'[data-series-label="{label}"]')).to_have_count(1)
                assert events()[-1].endswith(f"?view={dimension}"), events()

            for theme in ["", "aurora-nebula", "aurora-dawn"]:
                page.evaluate("theme => theme ? document.documentElement.setAttribute('data-theme', theme) : document.documentElement.removeAttribute('data-theme')", theme)
                for width in [1440, 390]:
                    page.set_viewport_size({"width": width, "height": 1100})
                    if width == 390 and page.locator('.sidebar.open').count():
                        page.locator('button.mobile-menu-btn').click()
                    page.evaluate("async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); }")
                    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), (theme, width)
                    trend.scroll_into_view_if_needed()
                    trend.screenshot(path=str(OUTPUT / f"{theme or 'white'}-{width}.png"), animations="disabled")
            page.set_viewport_size({"width": 1440, "height": 1100})

            # Stop retains samples and closes the server connection; resume adds a discontinuity.
            monitor.get_by_role("button", name="Stop live updates", exact=True).click()
            samples = trend.get_attribute("data-samples")
            page.wait_for_timeout(700)
            assert state.flow_open == 0, state.flow_open
            expect(trend).to_have_attribute("data-samples", samples)
            monitor.get_by_role("button", name="Observe live", exact=True).click()
            expect(trend).not_to_have_attribute("data-samples", samples)
            # The flat line must have a visible break spanning the stopped interval.
            page.wait_for_function(r"""() => {
              const root = document.querySelector('[data-testid="flow-trend"]');
              const el = root?.querySelector('canvas');
              const line = root?.querySelector('[data-series-label] i');
              if (!el || !line) return false;
              const [red, green, blue] = getComputedStyle(line).borderTopColor.match(/\d+/g).map(Number);
              const {width, height} = el;
              const pixels = el.getContext('2d').getImageData(0, 0, width, height).data;
              const columns = new Set();
              for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3] > 150 && Math.abs(pixels[i] - red) < 5 &&
                    Math.abs(pixels[i + 1] - green) < 5 && Math.abs(pixels[i + 2] - blue) < 5) {
                  columns.add((i / 4) % width);
                }
              }
              const xs = Array.from(columns).sort((a, b) => a - b);
              return xs.length > 20 && xs.some((x, i) => i && x - xs[i - 1] > 8);
            }""")

            # Exercise the document visibility event independently of instance visibility.
            page.evaluate("() => { Object.defineProperty(document, 'hidden', {configurable:true,value:true}); document.dispatchEvent(new Event('visibilitychange')); }")
            page.wait_for_timeout(700)
            assert state.flow_open == 0, state.flow_open
            expect(monitor.locator('[data-state="paused"]')).to_be_visible()
            page.evaluate("() => { Object.defineProperty(document, 'hidden', {configurable:true,value:false}); document.dispatchEvent(new Event('visibilitychange')); }")
            expect(monitor.locator('[data-state="live"]')).to_be_visible()

            # Hiding a connected instance cancels the subscription; restoring it reconnects.
            page.raw.locator('iframe[data-active=true]').evaluate("node => node.setAttribute('data-active', 'false')")
            page.raw.wait_for_timeout(700)
            assert state.flow_open == 0, state.flow_open
            page.raw.locator('iframe[data-active=false]').evaluate("node => node.setAttribute('data-active', 'true')")
            expect(monitor.locator('[data-state="live"]')).to_be_visible()
            assert state.flow_open == 1, state.flow_open

            # Truncation is a gap, and switching to total gets an ungrouped stream.
            state.flow_partial, state.flow_process = True, "partial-process"
            expect(trend.get_by_text("Some samples have incomplete group data.", exact=False)).to_be_visible()
            expect(trend.locator("canvas")).to_have_count(0)
            expect(trend.locator("[data-series-label]")).to_have_count(0)
            trend.get_by_role("combobox", name="Observation view", exact=True).select_option("total")
            trend.get_by_role("combobox", name="Metric", exact=True).select_option("overview")
            expect(trend.locator("canvas")).to_be_visible()
            expect(trend.locator("[data-series-label]")).to_have_count(3)
            state.flow_partial = False
            monitor.get_by_role("button", name="Stop live updates", exact=True).click()
            state.flow_grouping = False
            monitor.get_by_role("button", name="Refresh status and references", exact=True).click()
            expect(trend.get_by_text("Upgrade Core to compare separate lines", exact=False)).to_be_visible()
            expect(trend.get_by_role("option", name="Upstream credential", exact=True)).to_have_attribute("disabled", "")
            monitor.get_by_role("button", name="Observe live", exact=True).click()
            expect(trend.locator("canvas")).to_be_visible()
            expect(trend.locator("[data-series-label]")).to_have_count(3)
            page.goto(app_url + "#/analytics/flow/config")
            page.wait_for_timeout(700)
            assert state.flow_open == 0, state.flow_open
            assert not any("/flow-control/details" in request for request in state.requests)
            assert not state.config_yaml_puts
            assert not errors, errors
        except Exception:
            page.screenshot(path=str(OUTPUT / "failure.png"), full_page=True)
            raise
        finally:
            state.flow_stop.set()
            context.close()
            browser.close()
    print("Flow on-demand smoke passed: idle has no SSE, total/model/account/key/provider queries, delayed HTTP/disabled races, local metrics/selection, view reset and stale-frame isolation, stop/resume/hidden/unmount, truncation gaps, old Core, three themes at 1440/390; no detail polling or config writes.")


if __name__ == "__main__":
    run()

#!/usr/bin/env python3
"""Exercise cache diagnostics in the built Panel against local synthetic Core data."""
from __future__ import annotations
import argparse
import importlib.util
import json
import os
import re
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse
from playwright.sync_api import sync_playwright
from panel_browser import PanelBrowser, launch_chromium

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("panel_smoke", Path(__file__).with_name("smoke-lts-panel.py"))
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Exercise cache diagnostics in the built Panel against local synthetic Core data.")
    parser.add_argument("dist_dir", nargs="?", default=None, help="Built dist directory (default: dist)")
    parser.add_argument("--dist", dest="dist_flag", default=None, help="Built dist directory override")
    parser.add_argument("--skip-build", action="store_true", help="Reuse an existing dist/index.html build")
    parser.add_argument(
        "--artifacts-dir",
        default=os.environ.get("CPA_SMOKE_ARTIFACTS_DIR", "").strip() or None,
        help="Directory for browser screenshots (default: CPA_SMOKE_ARTIFACTS_DIR or OS temp dir)",
    )
    return parser.parse_args(argv)


def resolve_artifacts_dir(configured: str | None) -> Path:
    if configured:
        target = Path(configured).expanduser().resolve()
        target.mkdir(parents=True, exist_ok=True)
        return target
    return Path(tempfile.mkdtemp(prefix="cpa-cache-diagnostics-"))
TRACE = "a" * 64
BASELINE = "b" * 64
INSTANCE = "synthetic-cache-instance"
SESSION = "c" * 64
NOW = datetime.now(timezone.utc).isoformat()
OBS = {"version": 1, "read": {"state": "absent"}, "write": {"state": "present", "value": 0, "source": "input_tokens_details.cache_write_tokens"}}

def request_event_styles(page):
    # 读取浏览器最终样式，捕获独立页覆盖共享表格配色的情况。
    return page.get_by_role("region", name="Request events table").evaluate("""table => {
        const read = selector => {
            const node = table.querySelector(selector);
            if (!node) throw new Error('Missing request event element: ' + selector);
            const s = getComputedStyle(node);
            return {
                color: s.color, background: s.backgroundColor, weight: Number(s.fontWeight),
                border: s.borderTopColor, width: parseFloat(s.borderTopWidth),
                radius: parseFloat(s.borderTopLeftRadius)
            };
        };
        return {
            success: read('[data-request-result="success"] > span'),
            failed: read('[data-request-result="failed"] > span'),
            max: read('[data-reasoning-effort-tone="max"]'),
            ultra: read('[data-reasoning-effort-tone="ultra"]'),
            tier: read('[data-cyber-program="standard"]'),
            micro: read('[data-request-cost-tone="micro"]'),
            critical: read('[data-request-cost-tone="critical"]'),
            total: read('td[class*="requestEventsTokenTotal"] > span')
        };
    }""")


def assert_row_highlights(page):
    row = page.locator('tr[data-request-execution="measured-high"]')
    toggle = row.get_by_role("button").first

    def backgrounds():
        return row.evaluate("""row => ['[data-context-band="long"]', '[data-cache-rate-tone="high"]']
            .map(selector => getComputedStyle(row.querySelector(selector)).backgroundColor)""")

    normal = backgrounds()
    assert len(set(normal)) == 2 and "rgba(0, 0, 0, 0)" not in normal, normal
    toggle.hover()
    assert backgrounds() == normal, "Hover obscured cache or long-context highlighting"
    toggle.click()
    page.mouse.move(0, 0)
    row.locator('button[aria-expanded="true"]').first.wait_for()
    assert backgrounds() == normal, "Expanded row obscured cache or long-context highlighting"
    toggle.click()


def assert_request_event_colors(page, *, workspace=False):
    preset = page.get_by_test_id("request-events-cache-preset")
    styles = {}
    views = (
        ("Full view", "Custom columns", "Investigate cache", "Standard view")
        if workspace else ("Inline", "Investigate cache")
    )
    for view in views:
        if workspace:
            page.get_by_label("Table view", exact=True).click()
            page.get_by_role("option", name=view, exact=True).click()
        elif view == "Investigate cache":
            preset.click()
        for theme in (None, "aurora-nebula", "aurora-dawn"):
            page.evaluate("""theme => {
                if (theme) document.documentElement.dataset.theme = theme;
                else delete document.documentElement.dataset.theme;
            }""", theme)
            colors = []
            for tone, label in (("low", "Abnormal"), ("medium", "Borderline"), ("high", "Normal")):
                cell = page.locator(
                    f'tr[data-request-execution="measured-{tone}"] td[data-cache-rate-tone="{tone}"]'
                )
                colors.append(cell.evaluate("""cell => {
                    const {color, backgroundColor} = getComputedStyle(cell);
                    const value = getComputedStyle(cell.querySelector('span'));
                    return {color, backgroundColor, valueColor: value.color, weight: value.fontWeight,
                            rateColor: getComputedStyle(cell.querySelector('small')).color};
                }"""))
                assert label in cell.get_attribute("aria-label"), (theme, view, tone)
            missing = page.locator(
                'tr[data-request-execution="execution-B"] td[data-cache-rate-tone="unavailable"]'
            )
            missing_bg = missing.evaluate("cell => getComputedStyle(cell).backgroundColor")
            assert len({color['backgroundColor'] for color in colors}) == 3, (theme, view, colors)
            assert len({color['color'] for color in colors}) == 3, (theme, view, colors)
            assert all(color['backgroundColor'] != missing_bg for color in colors), (theme, view, colors)
            assert all(c['color'] == c['valueColor'] == c['rateColor'] for c in colors), (theme, view, colors)
            assert [c['weight'] for c in colors] == ['800', '750', '650'], (theme, view, colors)
            reference = styles.setdefault(theme, {"cache": colors})
            assert colors == reference["cache"], (theme, view, colors)
            if view == "Investigate cache":
                continue
            appearance = request_event_styles(page)
            for badge in ("success", "failed", "max", "tier"):
                style = appearance[badge]
                assert "rgba(0, 0, 0, 0)" not in (style["background"], style["border"]), (theme, view, badge, style)
                assert style["width"] > 0 and style["radius"] >= 10, (theme, view, badge, style)
            maximum = appearance["max"]
            assert maximum == appearance["ultra"]
            assert (maximum["color"], maximum["background"]) == ("rgb(252, 211, 77)", "rgb(41, 37, 36)"), maximum
            assert appearance["micro"]["color"] != appearance["critical"]["color"]
            assert appearance["critical"]["weight"] > appearance["micro"]["weight"] >= 600
            assert appearance["total"]["weight"] >= 700
            if "details" in reference:
                assert reference["details"] == appearance, (theme, view, appearance)
            reference["details"] = appearance
        if view == "Full view":
            assert_row_highlights(page)
    if not workspace:
        preset.click()
    page.evaluate("() => delete document.documentElement.dataset.theme")
    return styles

def payload(effort="high"):
    return {"known": True, "bytes": 2048, "fields": {"input": {"digest": "1" * 64}, "reasoning.effort": {"digest": ("2" if effort == "high" else "3") * 64, "value": effort}, "prompt_cache_key": {"digest": "4" * 64}}}

def trace(identifier=TRACE):
    created_at = "" if identifier == BASELINE else NOW
    return {"version": 1, "id": identifier, "instance_id": INSTANCE, "logical_request_id": "logical-request", "session_hash": SESSION, "trace_id": "shared-log", "model": "gpt-5.6-sol", "source_format": "openai-response", "created_at": created_at, "updated_at": NOW, "input": payload("low" if identifier == BASELINE else "high"), "truncated": False,
        "events": [{"sequence": 1, "decision_id": "decision-A", "layer": "account", "method": "lcp", "result": "not_run", "reason": "explicit_identity"}, {"sequence": 2, "decision_id": "decision-B", "layer": "account", "method": "session_binding", "result": "created", "auth_index": "B"}],
        "attempts": [{"number": 1, "decision_id": "decision-A", "execution_id": "execution-A", "provider": "codex", "model": "gpt-5.6-sol", "auth_type": "api_key", "auth_index": "A", "transport": "http", "endpoint": "openai_public", "status": 503, "outcome": "body_consumed", "request": payload(), "comparison_id_sent": "absent", "observation_state": "not_observed", "diagnostic_returned": False, "response_truncated": False},
        {"number": 2, "decision_id": "decision-B", "execution_id": "execution-B", "provider": "codex", "model": "gpt-5.6-sol", "auth_type": "api_key", "auth_index": "B", "transport": "websocket", "endpoint": "openai_public", "outcome": "completed", "request": payload(), "response_id": "resp_synthetic", "response_model": "gpt-5.6-sol", "response_status": "completed", "observation_state": "observed", "comparison_id_sent": "present", "diagnostic_returned": True, "diagnostic": {"type": "comparison_response_not_found"}, "cache_observation": OBS, "response_truncated": False}]}

def trace_search_page():
    return {
        "version": 1,
        "current_instance_id": INSTANCE,
        "history_included": True,
        "items": [
            {
                "at": NOW,
                "model": "gpt-5.6-sol",
                "available": True,
                "instance_id": INSTANCE,
                "diagnostics_id": TRACE,
                "request_id": "execution-B",
                "trace_id": "shared-log",
                "auth_index": "B",
                "matched": ["trace_id"],
                "input_tokens": 100,
                "cache_observation": OBS,
                "attempt_count": 2,
                "status": 200,
                "outcome": "completed",
                "previous": {"instance_id": INSTANCE, "diagnostics_id": BASELINE},
            },
            {
                "at": NOW,
                "model": "gpt-5.6-sol",
                "available": True,
                "instance_id": INSTANCE,
                "diagnostics_id": BASELINE,
                "request_id": "execution-baseline",
                "trace_id": "shared-log",
                "auth_index": "A",
                "matched": ["trace_id"],
                "input_tokens": 90,
                "cache_observation": OBS,
                "attempt_count": 1,
                "status": 200,
                "outcome": "completed",
            },
        ],
    }

def plugin_trace(identifier):
    current = identifier == TRACE
    items = ["1" * 64, "2" * 64] + (["3" * 64] if current else [])
    marker = {"path": "system[0].cache_control", "mode": "ephemeral"}
    content = {
        "known": True, "fields": {"system": {"digest": "4" * 64}, "messages": {"digest": ("5" if current else "6") * 64}},
        "cache_markers": {"items": [marker]},
        "sections": {"system": {"count": 1, "digests": ["4" * 64]}, "messages": {"count": len(items), "digests": items}},
    }
    send = {
        "number": 1, "execution_id": "fixture-new" if current else "fixture-old",
        "provider": "zcode-coding-plan", "plugin_id": "zcode-coding-plan", "model": "glm-5.4",
        "protocol": "messages", "transport": "http", "status": 200, "outcome": "body_consumed",
        "auth_index": "sample", "input": content, "request": content, "input_tokens": 20000,
        "observation_state": "observed", "comparison_id_sent": "absent",
        "cache_references": [{"kind": "outbound_session", "method": "outbound", "digest": SESSION, "source": "X-Session-Id"}],
        "cache_observation": {"version": 1, "read": {"state": "present", "value": 19008 if current else 0, "source": "cache_read_input_tokens"}, "write": {"state": "absent"}},
    }
    send["decision_id"] = "fixture-selection"
    events = [
        {"sequence": 1, "decision_id": "fixture-selection", "layer": "account", "method": "lcp",
         "result": "candidate_found" if current else "no_candidate", "object_hash": "d" * 64 if current else "",
         "input_length": len(items), "prefix_length": 2 if current else 0, "prefix_unit": "canonical_turns"},
        {"sequence": 2, "decision_id": "fixture-selection", "layer": "account", "method": "lcp_binding",
         "result": "reused" if current else "committed", "auth_index": "sample"},
        {"sequence": 3, "decision_id": "fixture-selection", "layer": "account", "method": "selection",
         "result": "selected", "auth_index": "sample"},
    ]
    return {**trace(identifier), "source_format": "claude", "model": "glm-5.4", "input": content, "attempts": [send], "events": events}


def inventory_page(query):
    params = parse_qs(query)
    kind, offset = params["kind"][0], int(params["offset"][0])
    assert params["instance_id"] == [INSTANCE] and params["limit"] == ["30"]
    page = {"version": 1, "kind": kind, "instance_id": INSTANCE, "at": NOW, "offset": offset,
            "limit": 30, "status": "available", "total": 0, "rows": []}
    if kind == "oauth_binding":
        page["status"] = "unsupported"
    elif kind == "lcp":
        for i in range(2):
            expires = datetime.fromisoformat(NOW) + timedelta(minutes=45 if i == 0 else -1)
            page["rows"].append({"object_hash": ("d" if i == 0 else "e") * 64, "provider": "zcode-coding-plan",
                                 "auth_index": "sample", "model": "glm-5.4", "prefix_length": 3 - i,
                                 "expired": i == 1, "expires_at": expires.isoformat()})
        page["total"] = 2
    elif kind == "session_binding":
        page["total"] = 31
        for i in range(offset, min(offset + 30, 31)):
            page["rows"].append({"object_hash": f"{i:064x}", "auth_index": f"fixture-{i}", "expired": False,
                                 "expires_at": (datetime.fromisoformat(NOW) + timedelta(minutes=25)).isoformat()})
    return page


def check_plugin_analysis(page, app_url, artifacts, details):
    # 旧的插件诊断可能只保留入站。仍然能从用量明细展示比例，不能猜测断点。
    CacheHandler.mode = "no-sends"
    details[0].update(cache_observation=plugin_trace(TRACE)["attempts"][0]["cache_observation"],
                      tokens={"input_tokens": 20000, "output_tokens": 1, "total_tokens": 20001, "cached_tokens": 19008})
    page.goto(app_url + "?route=cache-usage-only#/usage/events?range=all", wait_until="domcontentloaded")
    row = page.locator('tr[data-request-execution="execution-B"]').first
    row.locator("td").first.get_by_role("button").click()
    page.get_by_role("button", name="Analyze this request").click()
    page.get_by_text("The inbound request is available. Its outbound trace is missing.", exact=True).wait_for()
    metrics = page.get_by_test_id("cache-analysis-observed-result")
    metrics.get_by_text("95.04%", exact=True).wait_for()
    metrics.get_by_text("Execution usage", exact=True).wait_for()
    assert not metrics.get_by_test_id("cache-policy").count()

    CacheHandler.mode = "plugin"
    page.goto(app_url + "?route=plugin-cache#/analytics/cache?diagnostics=" + TRACE, wait_until="domcontentloaded")
    metrics = page.get_by_test_id("cache-analysis-observed-result")
    metrics.get_by_text("95.04%", exact=True).wait_for()
    for amount in ("19,008", "20,000", "992"):
        metrics.get_by_text(amount, exact=True).wait_for()
    assert "system[0].cache_control" in metrics.inner_text()
    assert "Present on input" in metrics.inner_text()
    assert "zcode-coding-plan" in metrics.inner_text()
    page.get_by_role("button", name="Choose from recent requests").click()
    page.get_by_test_id("cache-reference-action").click()
    comparison = page.get_by_test_id("cache-comparison")
    comparison.get_by_text("First 2 match, 1 added", exact=True).wait_for()
    smoke.expand_header_toolbar(page)
    page.locator(".language-menu > button").click()
    page.get_by_role("menuitemradio", name="中文", exact=True).click()
    metrics.get_by_text("输入复用比例", exact=True).wait_for()
    metrics.get_by_text("未上报", exact=True).wait_for()
    metrics.get_by_text("未指定有效期", exact=True).wait_for()
    if page.locator(".toolbar-toggle").get_attribute("aria-expanded") == "true":
        page.locator(".toolbar-toggle").click()
    card = page.locator('section[aria-labelledby="cache-inspection-heading"]')
    for width in (1360, 390):
        page.set_viewport_size({"width": width, "height": 3100})
        comparison.get_by_text("前 2 项相同，新增 1 项", exact=True).wait_for()
        page.wait_for_function("() => document.getAnimations().every(a => !Number.isFinite(a.effect?.getTiming().iterations) || a.playState !== 'running')")
        assert card.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), f"Cache details overflow at {width}px"
        card.screenshot(path=str(artifacts / f"plugin-cache-{width}.png"), animations="disabled")
    page.set_viewport_size({"width": 1360, "height": 1600})
    page.get_by_test_id("cache-match-flow").get_by_text("找到前缀候选", exact=True).wait_for()
    page.get_by_test_id("cache-match-flow").get_by_text("3 轮中前 2 轮匹配", exact=True).wait_for()
    page.get_by_test_id("cache-match-flow").get_by_text("采用候选绑定的凭据", exact=True).wait_for()
    page.get_by_role("button", name="近期请求", exact=True).click()
    table = page.get_by_test_id("cache-records")
    table.get_by_text("95.04%", exact=True).wait_for()
    assert not page.get_by_test_id("cache-inventory").count()
    page.locator("summary").filter(has_text="当前实例的本地匹配清单").click()
    inventory = page.get_by_test_id("cache-inventory")
    inventory.get_by_text("fixture-0", exact=True).wait_for()
    inventory.get_by_role("button", name="下一页").click()
    inventory.get_by_text("fixture-30", exact=True).wait_for()
    inventory.get_by_role("button", name="Codex OAuth 绑定").click()
    inventory.get_by_text("当前调度器或执行器未提供这类清单。", exact=True).wait_for()
    inventory.get_by_role("button", name="Codex 严格前缀").click()
    inventory.get_by_text("当前没有保留这类记录。", exact=True).wait_for()
    inventory.get_by_role("button", name="账号前缀（LCP）").click()
    inventory.get_by_text("记录已过期", exact=True).wait_for()
    for width in (1360, 390):
        page.set_viewport_size({"width": width, "height": 1800})
        page.wait_for_function("() => document.getAnimations().every(a => !Number.isFinite(a.effect?.getTiming().iterations) || a.playState !== 'running')")
        for name, target in (("local", inventory), ("records", card)):
            assert target.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), (width, name)
            assert target.get_by_role("region").evaluate("el => el.scrollWidth <= el.clientWidth + 1"), (width, name, "table")
            target.screenshot(path=str(artifacts / f"{name}-{width}.png"), animations="disabled")
    table.get_by_role("button", name=re.compile("匹配过程")).first.click()
    page.get_by_test_id("cache-match-flow").get_by_text("找到前缀候选", exact=True).wait_for()


class CacheHandler(smoke.MockCoreHandler):
    mode = "ready"
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        prefix = "/v0/management/cache-diagnostics/"
        if path.startswith(prefix):
            self.state.record("GET", path, parsed.query)
            if path.endswith("capabilities"):
                payload_caps = {"version": 1, "recording_enabled": True, "trace_search_version": 1, "store": {"instance_id": INSTANCE, "active": 2}} if type(self).mode in ("search", "plugin") else {"version": 1}
                if type(self).mode == "disabled":
                    payload_caps["recording_enabled"] = False
                if type(self).mode == "plugin":
                    payload_caps["inventory_version"] = 1
                self._send_json(payload_caps, status=404 if type(self).mode == "unsupported" else 200)
            elif path.endswith("inventory"):
                self._send_json(inventory_page(parsed.query))
            elif path.endswith("traces"):
                result = trace_search_page()
                if type(self).mode == "plugin":
                    if "q=" in parsed.query:
                        result["items"] = result["items"][:1]
                    for index, row in enumerate(result["items"]):
                        send = plugin_trace(row["diagnostics_id"])["attempts"][0]
                        row.update(model=send["model"], request_id=send["execution_id"], auth_index=send["auth_index"],
                                   provider=send["provider"], plugin_id=send["plugin_id"],
                                   cache_route={"version": 1, "attempt_count": 1, "references": send["cache_references"]},
                                   input_tokens=send["input_tokens"], cache_observation=send["cache_observation"],
                                   attempt=1, attempt_count=1, at=(datetime.fromisoformat(NOW) - timedelta(minutes=index)).isoformat())
                        row.pop("previous", None)
                self._send_json(result)
            elif type(self).mode in ("missing", "disabled"):
                self._send_json({"error": "unavailable"}, status=404)
            else:
                value = trace(path.rsplit("/", 1)[-1])
                if type(self).mode == "plugin":
                    value = plugin_trace(value["id"])
                if type(self).mode == "no-sends":
                    value["attempts"] = []
                    value["events"] = [{
                        "sequence": 1, "layer": "account", "method": "luna_reserve",
                        "decision_id": "blocked-before-pick", "mode": "auto", "check_source": "local",
                        "result": "blocked", "reason": "auth_not_found", "target_model": "gpt-reserve",
                    }]
                elif type(self).mode in ("ready", "search") and value["id"] == TRACE:
                    value["events"].append({
                        "sequence": 3, "layer": "account", "method": "luna_reserve",
                        "decision_id": "skipped-reserve", "mode": "auto", "check_source": "cache",
                        "source_model": "gpt-5.6-sol", "target_model": "gpt-reserve", "auth_index": "C",
                        "duration_ms": 0, "result": "probe_error", "reason": "http_status", "http_status": 503,
                    })
                if type(self).mode == "foreign": value["instance_id"] = "other-instance"
                self._send_json(value)
            return
        super().do_GET()
    def do_POST(self):
        if urlparse(self.path).path == "/v0/management/cache-diagnostics/session":
            body = json.loads(self._read_body_text())
            assert body["diagnostics_id"] == TRACE and body["session_hash"] == SESSION
            self.state.record("POST", urlparse(self.path).path, "")
            self._send_json({"instance_id": INSTANCE, "status": "bound", "at": NOW, "session_hash": SESSION, "bindings": [{"kind": "session_binding", "auth_index": "B", "expires_at": NOW, "expired": False}], "truncated": False, "oauth": {"status": "not_recorded", "at": NOW, "rows": [], "truncated": False}})
            return
        super().do_POST()

def main(argv: list[str] | None = None):
    args = parse_args(argv)
    dist = Path(args.dist_flag or args.dist_dir).resolve() if (args.dist_flag or args.dist_dir) else ROOT / "dist"
    smoke.DIST = dist
    smoke.INDEX_HTML = dist / "index.html"
    if not smoke.INDEX_HTML.is_file():
        raise FileNotFoundError(f"Missing built panel at {smoke.INDEX_HTML}; run 'npm run build' first.")
    state = smoke.MockCoreState()
    state.usage_payload = {"usage": {"apis": {"POST /v1/responses": {"models": {
        "gpt-5.6-sol": {"details": [{"timestamp": NOW, "source": "synthetic", "auth_index": "B", "request_id": "execution-B", "diagnostics_id": TRACE, "diagnostics_instance_id": INSTANCE, "cache_observation": OBS, "tokens": {"input_tokens": 100, "output_tokens": 1, "total_tokens": 101, "cached_tokens": 0}, "failed": False}]},
        "gpt-5.6-shared": {"details": [{"timestamp": "2026-11-25T00:00:00Z", "source": "synthetic", "auth_index": "A", "trace_id": "shared-log", "diagnostics_instance_id": INSTANCE, "cache_observation": OBS, "tokens": {"input_tokens": 90, "output_tokens": 1, "total_tokens": 91, "cached_tokens": 0}, "failed": False}]},
    }}}}}
    details = state.usage_payload["usage"]["apis"]["POST /v1/responses"]["models"]["gpt-5.6-sol"]["details"]
    cases = (("low", 0, "max"), ("medium", 92, "high"), ("high", 97, "ultra"))
    for offset, (tone, rate, effort) in enumerate(cases, start=1):
        inputs = 500_000 if tone == "high" else 100
        value = inputs * rate // 100
        details.append({
            "timestamp": (datetime.fromisoformat(NOW) - timedelta(seconds=offset)).isoformat(),
            "request_id": f"measured-{tone}",
            "reasoning_effort": effort,
            "response_cyber_program": "standard",
            "cache_observation": {**OBS, "read": {"state": "present", "value": value}},
            "tokens": {"input_tokens": inputs, "output_tokens": 1, "total_tokens": inputs + 1, "cached_tokens": value},
            "failed": tone == "medium",
        })
    app_port, api_port = smoke.find_free_port(), smoke.find_free_port()
    app_url, api_url = f"http://127.0.0.1:{app_port}/management.html", f"http://127.0.0.1:{api_port}"
    artifacts = resolve_artifacts_dir(args.artifacts_dir)
    with smoke.run_server(smoke.StaticPanelHandler, app_port), smoke.run_server(CacheHandler, api_port, state), sync_playwright() as playwright:
        browser = launch_chromium(playwright, headless=True)
        context = browser.new_context(locale="en-US", viewport={"width": 1360, "height": 1000})
        context.add_init_script("localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language:'en'},version:0}));")
        page = PanelBrowser(context.new_page())
        page.set_default_timeout(15000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        try:
            page.goto(app_url + "#/login", wait_until="domcontentloaded")
            page.locator('input[type="checkbox"]').first.check(force=True)
            page.locator("input.input").first.fill(api_url)
            page.locator('input[name="cpa-management-key"]').fill("smoke-management-key")
            page.get_by_label("Remember password").check(force=True)
            page.get_by_role("button", name=re.compile(r"^(Login|Connect)$", re.I)).click()
            page.wait_for_url(re.compile(r".*#/$"), timeout=20000)
            page.goto(app_url + "?route=cache-smoke#/usage?range=all", wait_until="domcontentloaded")
            page.get_by_role("button", name="Show details here").click()
            inline_styles = assert_request_event_colors(page)
            row = page.locator('tr[data-request-row-expanded]').first
            row.click()
            panel = page.locator('[data-cache-diagnostics="ready"]')
            panel.wait_for()
            decision = panel.locator('[data-reserve-result="probe_error"]')
            decision.get_by_text("Check time 0 ms", exact=True).wait_for()
            assert "Quota probe HTTP 503" in decision.inner_text()
            assert "Cached result" in decision.inner_text() and "skipped-reserve" in decision.inner_text()
            assert panel.locator("details[data-current-execution]").count() == 2
            disclosure = panel.locator('summary').first
            disclosure.focus()
            disclosure.press('Enter')
            if disclosure.locator('..').get_attribute('open') is None:
                raise AssertionError("Disclosure did not open from the keyboard")
            disclosure.press('Enter')
            panel.get_by_text("Field not provided upstream", exact=True).first.wait_for()
            panel.locator("summary").filter(has_text="Outbound attempt 1").click()
            panel.locator("summary").filter(has_text="Outbound attempt 2").click()
            panel.locator('details[data-current-execution="false"]').get_by_text("decision-A", exact=True).wait_for()
            panel.locator('details[data-current-execution="true"]').get_by_text("decision-B", exact=True).wait_for()
            panel.get_by_text("resp_synthetic", exact=True).wait_for()
            panel.get_by_role("button", name="Query current session binding", exact=True).click()
            panel.get_by_text("Active binding found", exact=False).wait_for()
            panel.get_by_label("Diagnostic record ID for local comparison").fill(BASELINE.upper())
            panel.get_by_role("button", name="Compare field digests", exact=True).click()
            panel.locator('[role="status"]').filter(has_text="reasoning.effort").wait_for()
            if f"GET /v0/management/cache-diagnostics/requests/{BASELINE}" not in state.requests:
                raise AssertionError("Uppercase diagnostic ID was not normalized to lowercase")
            panel.locator('dl').first.scroll_into_view_if_needed()
            page.screenshot(path=str(artifacts / "desktop.png"))
            if panel.bounding_box()["width"] < 600: raise AssertionError("Desktop diagnostics collapsed into a narrow column")
            page.set_viewport_size({"width": 390, "height": 844})
            panel.locator('dl').first.scroll_into_view_if_needed()
            page.screenshot(path=str(artifacts / "mobile.png"))
            if panel.bounding_box()["width"] > 390: raise AssertionError("Mobile diagnostics exceed the viewport")
            decision.screenshot(path=str(artifacts / "reserve-mobile.png"))
            if page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1"):
                raise AssertionError("diagnostic details overflow the document")
            for mode, result in [("missing", "unavailable"), ("disabled", "unavailable"),
                                 ("foreign", "unavailable"), ("unsupported", "unsupported")]:
                row.click()
                CacheHandler.mode = mode
                row.click()
                page.locator(f'[data-cache-diagnostics="{result}"]').wait_for()
                assert not page.locator('[data-reserve-result]').count()
                if mode == "disabled":
                    page.get_by_text("Usage recording is off.", exact=True).wait_for()
            CacheHandler.mode = "ready"
            page.set_viewport_size({"width": 1360, "height": 1000})
            page.goto(app_url + "?route=cache-details#/usage/events?range=all", wait_until="domcontentloaded")
            workspace_styles = assert_request_event_colors(page, workspace=True)
            assert workspace_styles == inline_styles, "Request details and inline table use different visual styles"
            event_row = page.locator('tr[data-request-row-expanded]').first
            event_row.locator("td").first.get_by_role("button").click()
            page.locator('[data-cache-diagnostics]').wait_for(state="detached")
            page.get_by_role("button", name="Analyze this request").press("Enter")
            page.get_by_text("Outbound attempt 2 · WebSocket", exact=False).wait_for()
            page.get_by_role("button", name="Back to request events").click()
            page.wait_for_function("() => document.activeElement?.hasAttribute('data-cache-analysis-trigger')")
            CacheHandler.mode = "legacy"
            page.goto(app_url + "?route=legacy-cache-analysis#/analytics/cache", wait_until="domcontentloaded")
            page.get_by_text("This Core can open a single diagnostic ID.", exact=True).wait_for()
            field = page.get_by_role("searchbox", name="Diagnostic record ID")
            field.fill(TRACE.upper())
            field.press("Enter")
            page.get_by_text("Outbound attempt 2 · WebSocket", exact=False).wait_for()
            assert not page.locator("[data-reserve-result]").count()
            CacheHandler.mode = "no-sends"
            field.fill(BASELINE)
            field.press("Enter")
            blocked = page.locator('[data-reserve-result="blocked"]')
            blocked.get_by_text("blocked-before-pick", exact=True).wait_for()
            assert "No matching credential" in blocked.inner_text()
            assert "Check time" not in blocked.inner_text() and "Credential" not in blocked.inner_text()
            page.get_by_text("No outbound sends recorded.", exact=True).wait_for()
            assert not page.locator("[data-current-execution]").count()
            blocked.screenshot(path=str(artifacts / "reserve-no-send.png"))

            CacheHandler.mode = "search"
            state.requests.clear()
            page.goto(app_url + "?route=cache-diagnostic-link#/analytics/cache?diagnostics=" + TRACE.upper(), wait_until="domcontentloaded")
            page.get_by_text("Outbound attempt 2 · WebSocket", exact=False).wait_for()
            if not any(req.startswith("GET /v0/management/cache-diagnostics/traces?") and "q=" + TRACE in req for req in state.requests):
                raise AssertionError("The diagnostic link did not query its canonical digest")
            state.requests.clear()
            page.goto(app_url + "?route=cache-trace-link#/analytics/cache?trace=shared-log", wait_until="domcontentloaded")
            page.locator("#cache-timeline-heading").wait_for()
            if page.locator("#cache-timeline-heading").inner_text() != "Matching requests":
                raise AssertionError(f"Mode A heading mismatch: {page.locator('#cache-timeline-heading').inner_text()!r}")
            if not any("GET /v0/management/cache-diagnostics/traces?" in req and "q=shared-log" in req for req in state.requests):
                raise AssertionError(f"Mode A did not query /traces with q=shared-log: {state.requests}")
            page.locator('[data-testid="cache-trace-candidate"]').first.click()
            page.get_by_text("Outbound attempt 2 · WebSocket", exact=False).wait_for()
            page.locator('li[data-kind="changed"]').filter(has_text="reasoning.effort").wait_for()
            page.locator('[data-reserve-result="probe_error"]').get_by_text("Quota probe HTTP 503").wait_for()

            page.goto(app_url + "?route=cache-mode-b#/usage/events?range=all", wait_until="domcontentloaded")
            shared_row = page.locator('tr[data-request-row-expanded]').filter(has_text="gpt-5.6-shared").first
            shared_row.locator("td").first.get_by_role("button").click()
            page.get_by_role("button", name="Analyze this request").click()
            page.locator("#cache-timeline-heading").wait_for()
            if page.locator("#cache-timeline-heading").inner_text() != "Matching requests":
                raise AssertionError(f"Mode B desktop heading mismatch: {page.locator('#cache-timeline-heading').inner_text()!r}")
            if page.locator('[data-testid="cache-trace-candidate"]').count() < 2:
                raise AssertionError("Mode B expected at least 2 matching candidates")
            if page.get_by_text("Usage summary available. This instance has no trace for this request.", exact=True).count() != 0:
                raise AssertionError("Mode B unexpectedly displayed history_only notice while matches exist")

            page.set_viewport_size({"width": 390, "height": 844})
            mobile_details = page.locator("details").filter(has=page.locator("summary", has_text="Matching requests")).first
            mobile_details.wait_for()
            if mobile_details.get_attribute("open") is None:
                raise AssertionError("Mode B mobile candidate disclosure should default to open")
            mobile_details.locator('[data-testid="cache-trace-candidate"]').first.click()
            page.get_by_text("Outbound attempt 2 · WebSocket", exact=False).wait_for()
            page.set_viewport_size({"width": 1360, "height": 1000})
            if page.locator("#cache-timeline-heading").inner_text() != "Related requests":
                raise AssertionError(f"Expected Related requests after candidate selection, got: {page.locator('#cache-timeline-heading').inner_text()!r}")

            check_plugin_analysis(page, app_url, artifacts, details)
            if errors: raise AssertionError(errors)
            print(f"Artifacts written to {artifacts}", flush=True)
            print("Cache diagnostics browser smoke passed: attempts, field presence, query, comparison, instance mismatch, old Core, search Mode A/B, uppercase ID, empty created_at, desktop and mobile.")
        except Exception:
            page.screenshot(path=str(artifacts / "failure.png"), full_page=True)
            (artifacts / "failure.html").write_text(page.content())
            raise
        finally:
            context.close()
            browser.close()

if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""PAT 表单和额度的 mock-Core 浏览器回归，不连接真实账号。"""
from panel_browser import PanelBrowser, launch_chromium
from email.parser import BytesParser
from email.policy import default
import importlib.util
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright
from panel_browser import PanelBrowser

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("panel_smoke", ROOT / "scripts/smoke-lts-panel.py")
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)


def main():
    app_port, api_port = smoke.find_free_port(), smoke.find_free_port()
    state = smoke.MockCoreState()
    auths = {}
    plugin_enabled = True
    quota_rejected = False
    standard_pat = False
    quota_calls = []
    summary_calls = []
    zcode_version = "0.6.0"
    zcode_upstream = "bigmodel"
    fail_auth_download = False
    secrets_used = ["pt-fixture-create-only", "pt-fixture-update-only"]

    def api(route):
        nonlocal auths
        request = route.request
        url = urlparse(request.url)
        if url.path.startswith("/v8/management"):
            # v8 routes: credentials replace auth-files; plugin config is a v8 config node.
            path = re.sub(r"^/credentials", "/auth-files", url.path.removeprefix("/v8/management"))
            path = re.sub(r"^/config/plugins/configs/([^/]+)$", r"/plugins/\1/config", path)
        else:
            path = url.path.removeprefix("/v0/management")
        query = parse_qs(url.query)
        result = None
        if path == "/plugins":
            result = {"plugins_enabled": True, "plugins_dir": "/opt/cpa-pat-plugins", "plugins": [
                {"id": f"cpa-provider-{provider}", "registered": plugin_enabled, "effective_enabled": plugin_enabled,
                 "enabled": plugin_enabled, "configured": True,
                 "supports_auth": provider == "ollama-cloud",
                 "supports_quota": standard_pat or provider == "ollama-cloud",
                 "quota_provider": provider if standard_pat or provider == "ollama-cloud" else "",
                 **({"runtime_generation": 2, "fused": False, "management_routes": [
                       {"method": "GET", "path": f"/v0/management/plugins/{provider}/summary"}
                    ]} if standard_pat else {}),
                 "metadata": {"name": f"cpa-provider-{provider}", "version": "0.1.0", "author": "Fixture"}}
                for provider in ("codebuddy", "qoder", "ollama-cloud")
            ] + [{"id": "zcode-coding-plan", "registered": plugin_enabled, "effective_enabled": plugin_enabled,
                  "enabled": plugin_enabled, "configured": True,
                  "metadata": {"name": "zcode-coding-plan", "version": zcode_version, "author": "Fixture"}}]}
        elif path in ("/plugins/cpa-provider-codebuddy/quota", "/plugins/cpa-provider-qoder/quota"):
            provider = path.split("/")[2].removeprefix("cpa-provider-")
            assert standard_pat and request.method == "POST"
            assert request.post_data_json == {"auth_index": next(k for k, v in auths.items() if v["type"] == provider)}
            quota_calls.append(provider)
            if quota_rejected:
                route.fulfill(status=502, json={"error": "failed to fetch quota: CodeBuddy quota: auth_rejected"},
                              headers={"Access-Control-Allow-Origin": "*"})
                return
            remaining = 73.125 if provider == "codebuddy" else 0
            result = {
                "subscription": {"plan": provider + "-plan"},
                "summary": [{"key": "pat_" + key, "label": key, "value": value, "unit": "credits"}
                            for key, value in (("total", 100), ("used", 100 - remaining), ("remaining", remaining))],
                "groups": [{"displayName": provider, "buckets": [{
                    "window": "package-1", "description": "enterprise" if provider == "codebuddy" else "user_quota",
                    "remainingFraction": remaining / 100,
                }]}],
            }
        elif path == "/plugins/zcode-coding-plan/config":
            result = {"upstream": zcode_upstream}
        elif path == "/plugins/cpa-provider-ollama-cloud/quota":
            result = {
                "summary": [
                    {"key": "ollama_purchased_balance", "label": "Purchased balance", "value": 12.5, "format": "currency", "currency": "USD"},
                    {"key": "ollama_requests_7d", "label": "Requests", "value": 42},
                    {"key": "ollama_usage_usd_7d", "label": "Usage", "value": 1.25, "format": "currency", "currency": "USD"},
                ],
                "groups": [{
                    "id": "ollama-cloud",
                    "displayName": "Ollama Cloud",
                    "buckets": [{"window": "Session", "description": "Session", "remainingFraction": 0.8}],
                }],
            }
        elif path.startswith("/plugins/") and path.endswith("/config"):
            result = {"transport": "direct_openai", "openapi_endpoint": "https://openapi.qoder.com.cn"}
        elif path.endswith("/summary"):
            provider = path.split("/")[-2]
            if standard_pat:
                assert path == f"/plugin-routes/cpa-provider-{provider}/plugins/{provider}/summary"
                assert request.headers["x-cpa-plugin-generation"] == "2"
            summary_calls.append(provider)
            result = {"provider": provider, "auth_index": query["auth_index"][0], "label": "Fixture account",
                      "account": {"status": "fallback"}, "plan": {"name": "free", "status": "available"},
                      "quota": {"status": "auth_rejected"} if quota_rejected else
                        {"status": "available", "remaining_exact": "0", "total_exact": "100.125", "used_exact": "100.125", "unit": "credits",
                         "packages": [{"name": "enterprise", "total_exact": "100.125", "used_exact": "100.125", "remaining_exact": "0", "unit": "credits", "cycle_end": "2026-12-31 23:59:59"}]},
                      "updated_at": "2026-09-09T00:00:00Z", "cached": True}
        elif path == "/auth-files" and request.method == "POST":
            message = BytesParser(policy=default).parsebytes(
                f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + request.post_data_buffer)
            for part in message.iter_parts():
                name = part.get_filename()
                auths[name] = json.loads(part.get_payload(decode=True))
            result = {"status": "ok"}
        elif path == "/auth-files":
            result = {"files": [{"name": name, "type": value["type"], "label": value.get("label", ""),
                                 "auth_index": name, "status": "active", "size": 200, "disabled": False,
                                 **({"supports_quota": True, "quota_plugin_id": "cpa-provider-" + value["type"], "quota_provider": value["type"]}
                                    if value["type"] == "ollama-cloud" or (standard_pat and value["type"] in ("codebuddy", "qoder")) else {})}
                                for name, value in auths.items()]}
        elif path == "/auth-files/models":
            result = {"models": [
                {"id": "auto", "display_name": "Auto", "type": "agent"},
                {"id": "qmodel_38max", "display_name": "Qwen3.8-Max", "type": "agent"},
                {"id": "qfmodel", "display_name": "Qwen3.8-Flash", "type": "agent"},
                {"id": "qmodel_latest", "display_name": "Qwen3.7-Max", "type": "agent"},
                {"id": "qmodel", "display_name": "Qwen3.7-Plus", "type": "agent"},
                {"id": "q37fmodel", "display_name": "Qwen3.7-Flash", "type": "agent"},
                {"id": "dmodel", "display_name": "DeepSeek-V4-Pro", "type": "agent"},
                {"id": "dfmodel", "display_name": "DeepSeek-Flash", "type": "agent"},
                {"id": "gmodel", "display_name": "GLM-5.3", "type": "agent"},
                {"id": "gfmodel", "display_name": "GLM-5.3-Flash", "type": "agent"},
                {"id": "gm51model", "display_name": "GLM-5.2", "type": "agent"},
                {"id": "kmodel_latest", "display_name": "Kimi-K3", "type": "agent"},
                {"id": "kmodel", "display_name": "Kimi-K2.8-Preview", "type": "agent"},
                {"id": "mmodel", "display_name": "MiniMax-M2.7", "type": "agent"},
            ]}
        elif path == "/auth-files/download":
            if fail_auth_download:
                route.fulfill(status=503, content_type="application/json", body='{"error":"fixture unavailable"}',
                              headers={"Access-Control-Allow-Origin": "*"})
                return
            result = auths[query["name"][0]]
        if result is None:
            route.continue_()
        else:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(result),
                          headers={"Access-Control-Allow-Origin": "*", "x-cpa-support-plugin": "true",
                                   "Access-Control-Expose-Headers": "etag,x-cpa-support-plugin",
                                   "ETag": state.etag()})

    with smoke.run_server(smoke.StaticPanelHandler, app_port), smoke.run_server(smoke.MockCoreHandler, api_port, state):
        with sync_playwright() as playwright:
            browser = launch_chromium(playwright)
            context = browser.new_context(locale="en-US", viewport={"width": 1440, "height": 1000})
            context.add_init_script("if (!localStorage.getItem('cli-proxy-language')) localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language:'en'},version:0}));")
            page = PanelBrowser(context.new_page())
            page.set_default_timeout(15000)
            output = ROOT / "output/playwright"
            output.mkdir(parents=True, exist_ok=True)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.route("**/v0/management/**", api)
            page.route("**/v8/management/**", api)
            base = f"http://127.0.0.1:{app_port}/management.html"
            page.goto(base + "#/login")
            page.locator('input[type="checkbox"]').first.check(force=True)
            page.locator("input.input").first.fill(f"http://127.0.0.1:{api_port}")
            page.locator('input[name="cpa-management-key"]').fill("smoke-management-key")
            page.get_by_label("Remember password").check(force=True)
            page.get_by_role("button", name=re.compile(r"^(Login|Connect)$", re.I)).click()
            page.wait_for_url(re.compile(r".*#/$"))
            page.goto(base + "#/auth-files")

            def provider_icon(control):
                icon = control.locator("img")
                icon.wait_for(state="visible")
                icon.evaluate("img => img.decode()")
                return icon.get_attribute("src")

            page.get_by_role("button", name="Add plugin account", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add plugin account")
            provider = dialog.get_by_role("button", name="Provider", exact=True)
            provider.click()
            logos = {
                name: provider_icon(page.get_by_role("option", name=name, exact=True))
                for name in ("CodeBuddy", "Qoder", "Ollama Cloud", "ZCode")
            }
            assert len(set(logos.values())) == len(logos)
            provider.press("Escape")
            assert provider_icon(provider) == logos["CodeBuddy"]
            dialog.get_by_label("Account label").fill("Fixture account")
            dialog.get_by_label("PAT", exact=True).fill(secrets_used[0])
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert len(auths) == 1
            name = next(iter(auths))
            assert auths[name]["type"] == "codebuddy" and auths[name]["pat"] == secrets_used[0]
            auths[name]["priority"] = 7
            page.get_by_role("button", name="Update credentials", exact=True).click()
            dialog = page.get_by_role("dialog", name="Update credentials")
            assert provider_icon(dialog.get_by_role("button", name="Provider", exact=True)) == logos["CodeBuddy"]
            assert dialog.get_by_label("PAT", exact=True).input_value() == ""
            dialog.get_by_label("PAT", exact=True).fill(secrets_used[1])
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert len(auths) == 1 and auths[name]["priority"] == 7 and auths[name]["pat"] == secrets_used[1]
            page.get_by_role("button", name="CodeBuddy 1", exact=True).click()
            page.get_by_role("button", name="View account and quota", exact=True).click()
            page.get_by_text("100.125 credits", exact=True).first.wait_for()
            page.get_by_text("0 credits", exact=True).first.wait_for()
            page.locator('time[datetime="2026-09-09T00:00:00Z"]').wait_for()
            page.get_by_text(re.compile(r"Data as of:.*Server cache")).wait_for()
            quota_rejected = True
            page.get_by_role("button", name="Refresh account and quota", exact=True).click()
            page.get_by_text("Credential rejected; update PAT", exact=True).wait_for()
            assert page.get_by_text("0 credits", exact=True).count() == 0

            page.get_by_role("button", name="Add plugin account", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add plugin account")
            dialog.get_by_role("button", name="Provider", exact=True).click()
            page.get_by_role("option", name="Qoder", exact=True).click()
            assert provider_icon(dialog.get_by_role("button", name="Provider", exact=True)) == logos["Qoder"]
            dialog.get_by_label("PAT", exact=True).fill("invalid-fixture")
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.get_by_text("Enter a valid single-line PAT. Qoder PATs must start with pt-.", exact=True).wait_for()
            dialog.get_by_label("PAT", exact=True).fill("pt-qoder-fixture")
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert len(auths) == 2
            qoder = next(value for value in auths.values() if value["type"] == "qoder")
            assert "transport" not in qoder and "region" not in qoder

            # 同一份账号从旧版 Summary 升级到标准配额。筛选刷新不能影响其他供应商的缓存。
            standard_pat = True
            quota_rejected = False
            summary_calls.clear()
            page.goto(base + "#/quota?provider=codebuddy")
            button = lambda label: page.get_by_role("button", name=label, exact=True)
            button("Plugins 2").wait_for()
            assert button("All 2").count() == 1
            assert button("CodeBuddy 1").get_attribute("aria-pressed") == "true"
            button("CodeBuddy · Refresh page quota (1)").click()
            page.get_by_text("73.125", exact=True).wait_for()
            assert quota_calls == ["codebuddy"] and not summary_calls
            button("Qoder 1").click()
            button("Click here to refresh quota").click()
            page.get_by_text("0% remaining", exact=True).wait_for()
            assert quota_calls == ["codebuddy", "qoder"] and not summary_calls
            button("Plugins 2").click()
            page.get_by_text("73.125", exact=True).wait_for()
            page.get_by_text("0% remaining", exact=True).wait_for()
            page.wait_for_function("document.querySelectorAll('.notification-container .notification').length === 0")
            page.get_by_text("2 loaded", exact=True).wait_for()
            for width in (1440, 390):
                page.set_viewport_size({"width": width, "height": 960})
                assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
                page.screenshot(path=str(output / f"pat-quota-{width}.png"), animations="disabled")
            page.set_viewport_size({"width": 1440, "height": 1000})
            button("CodeBuddy 1").click()
            quota_rejected = True
            button("CodeBuddy · Refresh page quota (1)").click()
            page.get_by_text(re.compile("Credential rejected; update PAT")).first.wait_for()
            assert not page.get_by_text("73.125", exact=True).count()
            assert quota_calls == ["codebuddy", "qoder", "codebuddy"]
            quota_rejected = False
            page.goto(base + "#/auth-files?provider=codebuddy")
            button("Refresh quota").click()
            page.get_by_text("73.125", exact=True).wait_for()
            button("View account details").click()
            page.get_by_text("100.125 credits", exact=True).first.wait_for()
            card = page.get_by_test_id("auth-file-card").first
            card.locator("summary").click()
            card.get_by_text("Enterprise member", exact=True).nth(1).wait_for()
            assert card.get_by_text(re.compile(r"\bunknown\b")).count() == 0
            assert not button("View account and quota").count()
            assert summary_calls == ["codebuddy"]
            page.wait_for_function("document.querySelectorAll('.notification-container .notification').length === 0")
            page.set_viewport_size({"width": 390, "height": 1100})
            assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
            page.screenshot(path=str(output / "pat-account-details-mobile.png"), full_page=True, animations="disabled")
            page.set_viewport_size({"width": 1440, "height": 1000})
            button("Hide account details").click()
            standard_pat = False
            page.goto(base + "#/auth-files?provider=qoder")
            page.reload()
            button("View account and quota").wait_for()

            page.get_by_role("button", name="Models", exact=True).last.click()
            models_dialog = page.get_by_role("dialog").filter(has_text="Supported models")
            models_dialog.get_by_test_id("auth-file-model-item").last.wait_for()
            assert models_dialog.get_by_test_id("auth-file-model-item").count() == 14
            first_model = models_dialog.get_by_test_id("auth-file-model-item").first
            assert first_model.evaluate("el => el.tagName === 'BUTTON' && el.tabIndex === 0")
            first_model.focus()
            first_model.press("Tab")
            assert models_dialog.get_by_test_id("auth-file-model-item").nth(1).evaluate("el => document.activeElement === el")
            desktop_layout = models_dialog.evaluate("""dialog => {
                const rows = [...dialog.querySelectorAll('[data-testid="auth-file-model-item"]')];
                const typeRightEdges = rows.map(row => row.lastElementChild?.getBoundingClientRect().right ?? 0);
                const fileName = dialog.querySelector('[data-testid="auth-file-modal-file-name"]');
                return {
                    dialogWidth: dialog.getBoundingClientRect().width,
                    viewportWidth: document.documentElement.clientWidth,
                    gridDisplays: rows.map(row => getComputedStyle(row).display),
                    typeRightEdges,
                    fileNameWidth: fileName?.clientWidth ?? 0,
                    fileNameScrollWidth: fileName?.scrollWidth ?? 0,
                };
            }""")
            assert desktop_layout["dialogWidth"] <= desktop_layout["viewportWidth"]
            assert set(desktop_layout["gridDisplays"]) == {"grid"}
            assert max(desktop_layout["typeRightEdges"]) - min(desktop_layout["typeRightEdges"]) <= 1
            assert desktop_layout["fileNameScrollWidth"] <= desktop_layout["fileNameWidth"] + 1, desktop_layout
            page.screenshot(path=str(output / "auth-file-models-desktop.png"), animations="disabled")
            models_dialog.get_by_role("button", name="Close", exact=True).last.click()
            models_dialog.wait_for(state="detached")

            storage = page.evaluate("JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)])")
            assert all(value not in storage for value in [*secrets_used, "pt-qoder-fixture"])
            page.wait_for_function("document.querySelectorAll('.notification-container .notification').length === 0")
            page.screenshot(path=str(output / "pat-accounts-desktop.png"), full_page=True, animations="disabled")
            plugin_enabled = False
            page.set_viewport_size({"width": 390, "height": 844})
            page.get_by_role("button", name="Models", exact=True).last.click()
            models_dialog = page.get_by_role("dialog").filter(has_text="Supported models")
            models_dialog.get_by_test_id("auth-file-model-item").last.wait_for()
            assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
            mobile_layout = models_dialog.evaluate("""dialog => ({
                dialogWidth: dialog.getBoundingClientRect().width,
                viewportWidth: document.documentElement.clientWidth,
                rowDisplays: [...dialog.querySelectorAll('[data-testid="auth-file-model-item"]')]
                    .map(row => getComputedStyle(row).display),
            })""")
            assert mobile_layout["dialogWidth"] <= mobile_layout["viewportWidth"]
            assert set(mobile_layout["rowDisplays"]) == {"grid"}
            page.screenshot(path=str(output / "auth-file-models-mobile.png"), animations="disabled")
            models_dialog.get_by_role("button", name="Close", exact=True).last.click()
            models_dialog.wait_for(state="detached")
            page.get_by_role("button", name="Add plugin account", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add plugin account")
            dialog.get_by_text(re.compile("Core plugin support is unconfirmed")).wait_for()
            assert dialog.get_by_role("button", name="Save", exact=True).is_disabled()
            assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
            dialog.get_by_role("button", name="Retry", exact=True).wait_for()
            page.screenshot(path=str(output / "pat-accounts-mobile.png"), animations="disabled")
            plugin_enabled = True
            dialog.get_by_role("button", name="Retry", exact=True).click()
            dialog.get_by_text(re.compile("Instance: direct_https")).wait_for()
            dialog.get_by_role("button", name="Cancel", exact=True).click()
            # 新建、编辑及清除额外模型；编辑不重新填写账号凭据。
            page.get_by_role("button", name="Add plugin account", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add plugin account")
            dialog.get_by_role("button", name="Provider", exact=True).click()
            page.get_by_role("option", name="ZCode", exact=True).click()
            assert provider_icon(dialog.get_by_role("button", name="Provider", exact=True)) == logos["ZCode"]
            notice = dialog.get_by_text("You can save this account, but requests are blocked", exact=True)
            notice.wait_for()
            assert notice.evaluate("el => el.getBoundingClientRect().bottom <= el.closest('.modal-body').getBoundingClientRect().bottom")
            assert not dialog.locator("details[open]").count()
            dialog.get_by_label("Account label").fill("ZCode fixture")
            dialog.get_by_label("API key", exact=True).fill("zcode-fixture.synthetic-secret")
            dialog.get_by_label("Extra models", exact=True).fill(" glm-5.3-highspeed, glm-5.3-flashx, glm-5.3-highspeed ")
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            zcode_name = next(name for name, value in auths.items() if value["type"] == "zcode-coding-plan")
            original_key, original_device = auths[zcode_name]["api_key"], auths[zcode_name]["device_id"]
            assert auths[zcode_name]["exmodel"] == ["glm-5.3-highspeed", "glm-5.3-flashx"]
            secrets_used.append(original_key)
            page.get_by_role("button", name="ZCode 1", exact=True).click()

            def open_zcode_editor():
                page.get_by_test_id("auth-file-card").filter(has_text="ZCode fixture").get_by_role("button", name="Update credentials", exact=True).click()
                return page.get_by_role("dialog", name="Update credentials", exact=True)

            for zcode_upstream, endpoint in [("zai", "https://api.z.ai/api/anthropic/v1/messages"), ("bigmodel", "https://open.bigmodel.cn/api/anthropic/v1/messages")]:
                dialog = open_zcode_editor()
                dialog.get_by_text(re.compile(re.escape(endpoint))).wait_for()
                dialog.get_by_role("button", name="Cancel", exact=True).click()

            for value, expected in [("glm-5.3-flashx", ["glm-5.3-flashx"]), ("", [])]:
                dialog = open_zcode_editor()
                dialog.get_by_label("Extra models", exact=True).fill(value)
                assert dialog.get_by_label("API key", exact=True).input_value() == ""
                auths[zcode_name]["note"] = "preserve-new-server-field"
                assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
                if expected:
                    page.wait_for_function("document.querySelectorAll('.notification-container .notification').length === 0")
                    dialog.get_by_label("Account label").scroll_into_view_if_needed()
                    page.screenshot(path=str(output / "zcode-extra-models-mobile.png"), animations="disabled")
                dialog.get_by_role("button", name="Save", exact=True).click()
                dialog.wait_for(state="detached")
                assert auths[zcode_name]["exmodel"] == expected
                assert auths[zcode_name]["api_key"] == original_key and auths[zcode_name]["device_id"] == original_device
                assert auths[zcode_name]["note"] == "preserve-new-server-field"

            # 旧插件不能编辑新字段，但保存其他设置不能丢失既有列表。
            zcode_version = "0.5.0"
            auths[zcode_name]["exmodel"] = ["glm-5.3-highspeed"]
            dialog = open_zcode_editor()
            dialog.get_by_text("Extra models require ZCode plugin 0.6.0 or later. Existing settings will be preserved.", exact=True).wait_for()
            assert dialog.get_by_label("Extra models", exact=True).is_disabled()
            assert dialog.get_by_label("Extra models", exact=True).input_value() == "glm-5.3-highspeed"
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert auths[zcode_name]["exmodel"] == ["glm-5.3-highspeed"]

            # 账号读取失败时不能把空值保存成删除列表；重试后回显原值。
            zcode_version = "0.6.0"
            fail_auth_download = True
            dialog = open_zcode_editor()
            dialog.get_by_role("alert").filter(has_text="Could not load the account settings. Retry before saving.").wait_for()
            assert dialog.get_by_role("button", name="Save", exact=True).is_disabled()
            fail_auth_download = False
            dialog.get_by_role("button", name="Retry", exact=True).click()
            dialog.get_by_text(re.compile("Instance: direct_anthropic")).wait_for()
            assert dialog.get_by_label("Extra models", exact=True).input_value() == "glm-5.3-highspeed"
            page.set_viewport_size({"width": 1440, "height": 1000})
            page.wait_for_function("document.querySelectorAll('.notification-container .notification').length === 0")
            dialog.get_by_label("Account label").scroll_into_view_if_needed()
            page.screenshot(path=str(output / "zcode-extra-models-desktop.png"), animations="disabled")
            auths[zcode_name]["exmodel"] = ["glm-5.3-flashx"]
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert auths[zcode_name]["exmodel"] == ["glm-5.3-flashx"], "unedited list overwrote newer server settings"
            # Ollama Cloud: create, validate blank/space key, preserve key on label-only edit, verify quota & icon.
            quota_rejected = False
            page.get_by_role("button", name="Add plugin account", exact=True).click()
            dialog = page.get_by_role("dialog", name="Add plugin account")
            dialog.get_by_role("button", name="Provider", exact=True).click()
            page.get_by_role("option", name="Ollama Cloud", exact=True).click()
            assert provider_icon(dialog.get_by_role("button", name="Provider", exact=True)) == logos["Ollama Cloud"]
            dialog.get_by_label("Account label").fill("Ollama fixture")
            dialog.get_by_label("API key", exact=True).fill("invalid key with space")
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.get_by_text("Enter an Ollama Cloud API key without spaces or line breaks.", exact=True).wait_for()
            ollama_secret = "ollama-fixture-api-key"
            secrets_used.append(ollama_secret)
            dialog.get_by_label("API key", exact=True).fill(ollama_secret)
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            ollama_name = next(name for name, value in auths.items() if value["type"] == "ollama-cloud")
            assert auths[ollama_name]["api_key"] == ollama_secret
            page.get_by_role("button", name="Ollama Cloud 1", exact=True).click()
            ollama_card = page.get_by_test_id("auth-file-card").filter(has_text="Ollama fixture")
            ollama_card.get_by_role("button", name="Update credentials", exact=True).click()
            dialog = page.get_by_role("dialog", name="Update credentials", exact=True)
            assert dialog.get_by_label("API key", exact=True).input_value() == ""
            dialog.get_by_label("Account label").fill("Ollama fixture renamed")
            dialog.get_by_role("button", name="Save", exact=True).click()
            dialog.wait_for(state="detached")
            assert auths[ollama_name]["label"] == "Ollama fixture renamed"
            assert auths[ollama_name]["api_key"] == ollama_secret
            ollama_card = page.get_by_test_id("auth-file-card").filter(has_text="Ollama fixture renamed")
            ollama_card.get_by_role("button", name="Click here to refresh quota", exact=True).click()
            ollama_card.get_by_text("$12.50", exact=True).wait_for()

            storage = page.evaluate("JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)])")
            assert all(value not in storage for value in secrets_used)
            for locale in ("en", "zh-CN", "zh-TW", "ru"):
                catalog = json.loads((ROOT / f"src/i18n/locales/{locale}.json").read_text())
                page.evaluate("language => localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language},version:0}))", locale)
                page.reload()
                page.get_by_role("button", name=catalog["pat_accounts"]["add"], exact=True).click()
                zcode_dialog = page.get_by_role("dialog", name=catalog["pat_accounts"]["add"], exact=True)
                zcode_dialog.get_by_role("button", name=catalog["pat_accounts"]["provider"], exact=True).click()
                page.get_by_role("option", name="ZCode", exact=True).click()
                assert zcode_dialog.get_by_role("button", name=catalog["pat_accounts"]["provider"], exact=True).inner_text() == "ZCode"
                zcode_dialog.get_by_text(catalog["pat_accounts"]["hint_zcode-coding-plan"], exact=True).wait_for()
                zcode_dialog.get_by_label(catalog["pat_accounts"]["api_key_label"], exact=True).fill("invalid-fixture")
                zcode_dialog.get_by_role("button", name=catalog["common"]["save"], exact=True).click()
                zcode_dialog.get_by_text(catalog["pat_accounts"]["invalid_api_key"], exact=True).wait_for()
                before_count = len(auths)
                zcode_dialog.get_by_label(catalog["pat_accounts"]["api_key_label"], exact=True).fill("synthetic.fixture")
                zcode_dialog.get_by_label(catalog["pat_accounts"]["device_id_label"], exact=True).fill("<invalid-device>")
                zcode_dialog.get_by_role("button", name=catalog["common"]["save"], exact=True).click()
                zcode_dialog.get_by_text(catalog["pat_accounts"]["invalid_device_id"], exact=True).wait_for()
                assert len(auths) == before_count
                zcode_dialog.get_by_role("button", name=catalog["common"]["cancel"], exact=True).click()
                page.get_by_role("button", name="ZCode 1", exact=True).click()
                page.get_by_test_id("auth-file-card").filter(has_text="ZCode fixture").get_by_role("button", name=catalog["pat_accounts"]["update"], exact=True).click()
                update_dialog = page.get_by_role("dialog", name=catalog["pat_accounts"]["update"], exact=True)
                provider = update_dialog.get_by_role("button", name=catalog["pat_accounts"]["provider"], exact=True)
                assert provider.inner_text() == "ZCode" and provider.is_disabled()
                update_dialog.get_by_label(catalog["pat_accounts"]["device_id_label"], exact=True).fill("<invalid-device>")
                update_dialog.get_by_role("button", name=catalog["common"]["save"], exact=True).click()
                update_dialog.get_by_text(catalog["pat_accounts"]["invalid_device_id"], exact=True).wait_for()
                assert auths[zcode_name]["device_id"] == original_device
                update_dialog.get_by_role("button", name=catalog["common"]["cancel"], exact=True).click()
            assert not errors, "Browser reported JavaScript errors"
            browser.close()
    print("PASS: PAT create/update, Qoder validation, quota states/cache, dependency gate, mobile layout, ZCode exmodel create/edit/clear, preserved credentials, old-plugin gate, failed-load retry, four locales, no browser credential persistence (mock Core)")


if __name__ == "__main__":
    main()

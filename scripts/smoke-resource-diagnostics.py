"""Exercise the built resource workspace against an isolated sibling Core."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import secrets
import sys
import tempfile
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from panel_browser import PanelBrowser, launch_chromium

spec = importlib.util.spec_from_file_location("core_smoke", Path(__file__).with_name("smoke-lts-panel-core.py"))
core = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = core
spec.loader.exec_module(core)

REPORT = "/v0/management/resource-diagnostics"
ACCESS = "/v8/management/config/access/resource-allowlists"
MODEL = "daily-coding"


def configure(api):
    guest = secrets.token_hex(16)
    core.write_config(api, "/config/access/api-keys", [core.CLIENT_API_KEY, guest])
    core.write_config(api, "/config/api-keys/openai-compatibility", [{
        "name": "local-fixture",
        "base-url": "http://127.0.0.1:1/v1",
        "keys": [{"api-key": secrets.token_hex(16), "credential-id": name} for name in ("east", "west")],
        "models": [{"alias": MODEL, "name": "upstream-text"}, {"name": "shared-model"}]
                  + [{"name": f"model-{i:02d}"} for i in range(30)],
    }])
    core.write_config(api, "/config/flow-control", {
        "version": 3, "enabled": True, "rules": [
            {"id": "caller-check", "stage": "request", "scope": "key", "max-concurrent": 4},
            {"id": "account-check", "stage": "attempt", "scope": "account", "max-concurrent": 2},
        ],
    })
    for _ in range(60):
        report = core.request_json(api, REPORT, "POST", {"model": MODEL})
        if len(report["accounts"]) == 2 and len(report["keys"]) == 2 and report.get("request_flow", {}).get("enabled"):
            break
        time.sleep(0.1)
    else:
        raise AssertionError("Core did not register the two local credential routes and Flow policy")
    assert report["credential_ids"] == ["east", "west"]
    return guest


def open_workspace(page, app, api):
    page.goto(app + "#/login")
    page.get_by_label("Custom Connection URL:", exact=True).check(force=True)
    page.get_by_role("textbox", name="Custom Connection URL:", exact=True).fill(api)
    page.locator('input[name="cpa-management-key"]').fill(core.MANAGEMENT_KEY)
    page.get_by_label("Remember password").check(force=True)
    page.get_by_role("button", name="Login", exact=True).click()
    page.wait_for_url(re.compile(r".*#/$"))
    page.goto(app + "?resource-check#/analytics/resources")
    page.get_by_test_id("resource-results").get_by_role("button", name=MODEL).wait_for()


def check_workspace(page, api, guest, artifacts):
    results = page.get_by_test_id("resource-results")
    editor = page.locator("[data-resource-editor]")
    save = editor.locator("[data-save-rules]")

    def select_key(n):
        page.locator("#resource-key").click()
        page.get_by_role("option", name=f"API Key {n}", exact=True).click()
        page.get_by_test_id("resource-query").click()
        results.wait_for()

    def capture(label):
        assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1")
        if artifacts:
            page.screenshot(path=artifacts / f"{label}.png", animations="disabled")

    def review_and_save(status):
        save.click()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text(MODEL)
        with page.expect_response(lambda r: r.url.endswith(ACCESS) and r.request.method == "PUT") as write:
            dialog.get_by_role("button", name="Save", exact=True).click()
        assert write.value.status == status
        assert core.ETAG_PATTERN.match(write.value.request.headers.get("if-match", ""))

    # The editor must still offer page one when opened from page two.
    results.get_by_role("button", name="Next", exact=True).press("Enter")
    expect(results.locator("h2")).to_be_focused()
    expect(results.get_by_role("button", name=MODEL)).to_have_count(0)
    page.get_by_test_id("resource-access").click()
    field = editor.get_by_role("combobox")
    field.click()
    options = page.locator(".autocomplete-dropdown [role=option]")
    expect(options).to_have_count(32)
    expect(options.first).to_have_text(MODEL)
    for _ in range(14):
        field.press("ArrowDown")
    assert field.evaluate("""e => {
        const list = document.getElementById(e.getAttribute('aria-controls'));
        const item = document.getElementById(e.getAttribute('aria-activedescendant'));
        const box = list.getBoundingClientRect(), option = item.getBoundingClientRect();
        return list.contains(item) && list.scrollTop > 0 && option.top >= box.top && option.bottom <= box.bottom;
    }""")
    for props in ({"isComposing": True}, {"keyCode": 229}):
        field.dispatch_event("keydown", {"key": "Enter", **props})
        expect(field).to_have_value("")
        expect(field).to_have_attribute("aria-expanded", "true")
    field.press("Enter")
    expect(field).to_have_value("model-12")
    field.fill("bad*")
    expect(field).to_have_attribute("aria-invalid", "true")
    assert field.evaluate("""e => document.getElementById(e.getAttribute('aria-describedby')).textContent.length > 0""")

    for language in ("zh-CN", "zh-TW", "ru", "en"):
        catalog = Path(__file__).resolve().parents[1] / "src/lts/i18n" / f"{language}.lts.json"
        labels = json.loads(catalog.read_text())["resource_diagnostics"]["view"]
        page.evaluate("""language => localStorage.setItem('cli-proxy-language',
            JSON.stringify({state:{language},version:0}))""", language)
        page.reload()
        expect(page.get_by_test_id("resource-access")).to_have_text(labels["access"])
        results.get_by_role("button", name=MODEL).wait_for()
        select_key(1)
        results.get_by_role("button", name=MODEL).click()
        expect(results.locator("h2")).to_be_focused()
        expect(results).to_contain_text("upstream-text")
        expect(results).to_contain_text("caller-check")
        expect(results).to_contain_text("account-check")
        expect(results).to_contain_text(labels["eligible"])
        capture("routes" if language == "en" else f"routes-{language}")
    # Rotate the display order after diagnostics but before the editor's first GET.
    # The new ETag alone cannot protect a selection made with the old labels.
    old_refs = core.request_json(api, REPORT, "POST", {})["keys"]
    core.write_config(api, "/config/access/api-keys", [guest, core.CLIENT_API_KEY])
    refs = core.request_json(api, REPORT, "POST", {})["keys"]
    assert refs[0]["ref"] == old_refs[1]["ref"]
    with page.expect_response(lambda r: r.url.endswith(REPORT) and r.request.method == "POST"
                              and r.request.post_data_json.get("view") == "directory") as catalog_read:
        page.get_by_test_id("resource-access").click()
    directory = catalog_read.value
    assert directory.status == 200
    assert core.ETAG_PATTERN.match(directory.headers.get("etag", ""))
    assert directory.request.headers.get("if-match") == directory.headers["etag"]
    editor.locator("input.input").first.fill(MODEL)
    editor.locator("[data-add-rule]").click()
    expect(save).to_be_disabled()
    editor.locator("[data-rule] label").filter(has_text="API Key 1").first.click()
    expect(save).to_be_enabled()
    capture("permissions")
    save.press("Enter")
    page.get_by_role("dialog").wait_for()
    page.keyboard.press("Escape")
    expect(save).to_be_focused()
    review_and_save(200)
    expect(save).to_be_disabled()
    expect(editor.get_by_role("status")).to_be_focused()
    rules = core.request_json(api, ACCESS)
    assert rules["models"][MODEL] == [refs[0]["ref"]]
    page.get_by_test_id("resource-diagnostics").click()
    results.wait_for()
    select_key(2)
    expect(results).to_contain_text("Resource access denied")
    for token, visible in [(guest, True), (core.CLIENT_API_KEY, False)]:
        rows = core.request_json(api, "/v1/models", token=token)["data"]
        assert any(row["id"] == MODEL for row in rows) == visible
        assert any(row["id"] == "shared-model" for row in rows)
    denied = core.request_json(api, "/v1/chat/completions", "POST", {
        "model": MODEL, "messages": [{"role": "user", "content": "hello"}],
    }, token=core.CLIENT_API_KEY, expected=(403,))
    assert "resource_access_denied" in json.dumps(denied)
    page.get_by_test_id("resource-accounts").click()
    expect(results.locator("li")).to_have_count(2)
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_function("document.getElementById('main-sidebar')?.getBoundingClientRect().right <= 1")
    results.scroll_into_view_if_needed()
    capture("accounts-mobile")
    page.get_by_test_id("resource-access").click()
    rule = editor.locator("[data-rule] button[aria-expanded]").first
    if rule.get_attribute("aria-expanded") == "false":
        rule.click()
    editor.locator("[data-mode=deny]").click()
    capture("permissions-mobile")
    assert editor.locator("button").evaluate_all("items => items.every(b => b.offsetHeight >= 44)")
    # Simulate another administrator writing after this page's GET.
    core.write_config(api, "/config/access/resource-allowlists", {"models": {MODEL: [refs[1]["ref"]]}})
    review_and_save(412)
    expect(editor.get_by_role("alert")).to_be_visible()
    expect(editor.locator("[data-mode=deny]")).to_have_attribute("aria-pressed", "true")
    assert core.request_json(api, ACCESS)["models"][MODEL] == [refs[1]["ref"]]

    # A backend downgrade on the same connection must block access to the
    # stale editor. Restore the original backend without discarding the draft.
    page.route("**" + REPORT, lambda route: route.fulfill(
        status=404, body="not found", headers={"Access-Control-Allow-Origin": "*"}))
    page.get_by_test_id("resource-diagnostics").click()
    expect(page.get_by_text(labels["unsupported"], exact=True)).to_be_visible()
    expect(page.get_by_test_id("resource-access")).to_be_disabled()
    page.unroute("**" + REPORT)
    page.get_by_role("button", name="Retry", exact=True).click()
    expect(results.locator("li")).to_have_count(2)
    expect(results.locator("li").first).to_contain_text("Authorized models 32")
    page.get_by_test_id("resource-access").click()
    expect(editor.locator("[data-mode=deny]")).to_have_attribute("aria-pressed", "true")
    page.get_by_role("button", name="Reload", exact=True).click()
    page.get_by_role("dialog").get_by_role("button", name="Confirm", exact=True).click()
    expect(editor.get_by_role("checkbox", name="API Key 2")).to_be_checked()
    expect(save).to_be_disabled()
    with page.expect_response(lambda r: r.url.endswith(REPORT) and r.request.method == "POST"):
        page.get_by_test_id("resource-diagnostics").click()
    expect(results.locator("li").first).to_contain_text("Authorized models 32")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--core-dir", type=Path, default=core.DEFAULT_CORE_DIR)
    parser.add_argument("--artifacts-dir", type=Path)
    args = parser.parse_args()
    if args.artifacts_dir:
        args.artifacts_dir.mkdir(parents=True, exist_ok=True)
    if not core.INDEX_HTML.is_file():
        raise SystemExit("Build the Panel with npm run build before this smoke.")
    # Core gives Home and remote stores precedence over its --config file.
    # Only this smoke process and its children should use the isolated setup.
    for name in tuple(os.environ):
        if name.upper() in ("HOME_JWT", "DEPLOY") or name.upper().startswith(("PGSTORE_", "OBJECTSTORE_", "GITSTORE_")):
            os.environ.pop(name)
    with tempfile.TemporaryDirectory(prefix="cpa-resources-") as tmp, core.run_core(args.core_dir.resolve(), Path(tmp)) as runtime:
        api = runtime.api_url
        guest = configure(api)
        port = core.find_free_port()
        with core.run_static_server(port), sync_playwright() as pw:
            browser = launch_chromium(pw, headless=True)
            try:
                context = browser.new_context(locale="en-US", has_touch=True, viewport={"width": 1440, "height": 960})
                context.add_init_script("""if (!localStorage.getItem('cli-proxy-language'))
                    localStorage.setItem('cli-proxy-language',JSON.stringify({state:{language:'en'},version:0}));""")
                page = PanelBrowser(context.new_page())
                page.set_default_timeout(10000)
                open_workspace(page, f"http://127.0.0.1:{port}/management.html", api)
                check_workspace(page, api, guest, args.artifacts_dir)
            finally:
                browser.close()
    print("PASS: four locales, mobile layout, route and account eligibility, Flow, reordered client keys, "
          "versioned directory, access save/readback, catalog and direct-request enforcement, "
          "stale-write protection, backend downgrade and draft recovery")


if __name__ == "__main__":
    main()

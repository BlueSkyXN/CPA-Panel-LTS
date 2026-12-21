#!/usr/bin/env python3
"""Auth-file display, sorting, menu, and upload/delete receipt-safety regression against synthetic mock Core data."""
import argparse
import importlib.util
import json
from pathlib import Path
import re
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright
from panel_browser import PanelBrowser, launch_chromium

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('panel_smoke', ROOT / 'scripts/smoke-lts-panel.py')
smoke = importlib.util.module_from_spec(spec)
spec.loader.exec_module(smoke)
FILES = [
    {'name': 'account-10.json', 'label': 'Account 2', 'type': 'zcode-coding-plan', 'priority': 10, 'modtime': '2026-10-07T12:00:00Z'},
    {'name': 'account-2.json', 'label': 'Account 10', 'type': 'zcode-coding-plan', 'priority': 3, 'modtime': '2026-10-08T12:00:00Z'},
    {'name': 'codebuddy.json', 'label': 'Buddy', 'type': 'codebuddy', 'disabled': True},
    {'name': 'codex.json', 'type': 'codex', 'priority': 10},
    {'name': 'copilot.json', 'type': 'copilot', 'priority': -1, 'modtime': '2026-09-01T12:00:00Z'},
    {'name': 'qoder.json', 'type': 'qoder', 'unavailable': True, 'status_message': 'Fixture unavailable'},
    {'name': 'xai.json', 'type': 'xai', 'modtime': '2026-10-06T12:00:00Z'},
]


def parse_args():
    parser = argparse.ArgumentParser(
        description='Auth-file display, sorting, menu, and receipt-safety smoke test.'
    )
    parser.add_argument('--skip-build', action='store_true', help='Reuse existing dist/index.html build')
    return parser.parse_args()


def clear_toasts(page):
    page.evaluate(
        """() => {
            document.querySelectorAll('.notification-container .notification .close-btn').forEach((btn) => btn.click());
        }"""
    )
    page.wait_for_function("() => document.querySelectorAll('.notification-container .notification').length === 0")


def run_receipt_safety_checks(page, context, base):
    """Verify malformed upload/delete receipts NEVER show false success or drop local rows, and trigger server resync."""
    server_files = [
        {'name': 'a.json', 'type': 'codex', 'size': 128, 'success': 1, 'failed': 0, 'auth_index': 'receipt-a'},
        {'name': 'b.json', 'type': 'codex', 'size': 128, 'success': 1, 'failed': 0, 'auth_index': 'receipt-b'},
    ]
    list_requests = []
    upload_requests = []
    list_status = 200
    hold_list = False
    held_lists = []
    next_post_reply = {'status': 200, 'body': {'status': 'ok'}}
    next_delete_reply = {'status': 200, 'body': {'status': 'ok'}}

    cors_headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, If-Match',
    }

    def receipt_route(route):
        req = route.request
        path = urlparse(req.url).path
        if req.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors_headers, body='')
            return
        if path == '/v8/management/credentials' and req.method == 'GET':
            list_requests.append(len(server_files))
            if hold_list:
                held_lists.append(route)
                return
            route.fulfill(
                status=list_status,
                content_type='application/json',
                headers=cors_headers,
                body=json.dumps({'files': server_files}),
            )
            return
        if path == '/v8/management/credentials' and req.method == 'POST':
            upload_requests.append(len(list_requests))
            reply = next_post_reply
            if 'add_file' in reply:
                server_files.append(reply['add_file'])
            route.fulfill(
                status=reply['status'],
                content_type='application/json',
                headers=cors_headers,
                body=json.dumps(reply['body']),
            )
            return
        if path == '/v8/management/credentials' and req.method == 'DELETE':
            reply = next_delete_reply
            route.fulfill(
                status=reply['status'],
                content_type='application/json',
                headers=cors_headers,
                body=json.dumps(reply['body']),
            )
            return
        route.continue_()

    context.unroute('**/v8/management/**')
    context.route('**/v8/management/credentials*', receipt_route)

    # Reset language to English and reset filter/compact state, then reload so the new mock list loads.
    page.evaluate(
        """() => {
            localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language:'en'},version:0}));
            localStorage.setItem('authFilesPage.uiState', JSON.stringify({filter:'all', statusFilter:'all', sortMode:'name', sortDirection:'asc', compactMode:false, page:1, pageSize:20}));
            localStorage.setItem('authFilesPage.compactMode', 'false');
        }"""
    )
    page.goto(base + '?receipt=1#/auth-files')
    cards = page.get_by_test_id('auth-file-card')
    try:
        page.wait_for_function(
            """() => JSON.stringify([...document.querySelectorAll('[data-testid="auth-file-card"] [class*="fileName"]')].map(e => e.textContent)) === JSON.stringify(['a.json', 'b.json'])"""
        )
    except Exception as exc:
        got = page.evaluate(
            """() => ({
                hash: location.hash,
                names: [...document.querySelectorAll('[data-testid="auth-file-card"] [class*="fileName"]')].map(e => e.textContent),
                body: document.body.innerText.slice(0, 400),
            })"""
        )
        raise AssertionError(f'Receipt fixture did not load: got={got}, list_requests={list_requests}') from exc

    file_input = page.locator('input[type="file"][accept*=".json"]')
    two_files = [
        {'name': 'a.json', 'mimeType': 'application/json', 'buffer': b'{"synthetic":1}'},
        {'name': 'b.json', 'mimeType': 'application/json', 'buffer': b'{"synthetic":2}'},
    ]

    # 浏览器会把双引号改成 %22。清单中即使已有编码后的名称，也不能发出替换请求。
    server_files.append({'name': 'demo%22name.json', 'type': 'codex'})
    quoted = dict(two_files[0], name='demo"name.json')
    for selection in ([quoted], [dict(two_files[1], name='new.json'), quoted]):
        file_input.set_input_files(selection)
        page.get_by_text('Rename files containing', exact=False).wait_for()
        assert not upload_requests and not page.get_by_role('dialog').count()
        clear_toasts(page)
    server_files.pop()

    # 同批重名不能互相覆盖，取消已有凭据覆盖确认也不能产生 POST。
    file_input.set_input_files([two_files[0], two_files[0]])
    page.get_by_text('The selection contains duplicate filenames', exact=False).wait_for()
    assert not upload_requests
    clear_toasts(page)
    file_input.set_input_files(two_files)
    dialog = page.get_by_role('dialog')
    dialog.get_by_text('Uploading will replace existing credentials', exact=False).wait_for()
    dialog.get_by_role('button', name='Cancel', exact=True).focus()
    page.keyboard.press('Control+k')
    assert page.locator('.command-palette').count() == 0
    dialog.get_by_role('button', name='Cancel', exact=True).click()
    dialog.wait_for(state='hidden')
    page.wait_for_function("() => !document.body.classList.contains('modal-open') && document.body.style.position !== 'fixed'")
    assert not upload_requests

    # 同批文件只在大小写或 Unicode 规范形式上有差异，也不能直接写入。
    for left, right in [('sample.json', 'SAMPLE.JSON'), ('Café.json', 'CAFE\u0301.json')]:
        file_input.set_input_files([dict(two_files[0], name=left), dict(two_files[1], name=right)])
        page.get_by_text('The selection contains duplicate filenames', exact=False).wait_for()
        assert not upload_requests
        clear_toasts(page)

    # 选择文件之后再核对清单。列表失败时即使已有页面缓存也不写入。
    incoming = [dict(two_files[0], name='SAMPLE.json')]
    list_status = 503
    file_input.set_input_files(incoming)
    page.get_by_text('Could not check existing credentials', exact=False).wait_for()
    assert not upload_requests
    list_status = 200
    clear_toasts(page)

    # 页面初次读取后才出现的文件也必须确认，核对过程中重复选取不能产生第二次请求。
    server_files.append({'name': 'sample.json', 'type': 'codex'})
    hold_list = True
    with page.expect_request(lambda req: req.method == 'GET' and urlparse(req.url).path == '/v8/management/credentials'):
        file_input.set_input_files(incoming)
    file_input.set_input_files(incoming)
    assert len(held_lists) == 1 and not upload_requests
    hold_list = False
    held_lists.pop().fulfill(status=200, headers=cors_headers, json={'files': server_files})
    dialog.get_by_text('These filenames may match existing credentials', exact=False).wait_for()
    assert 'SAMPLE.json' in dialog.inner_text() and 'sample.json' in dialog.inner_text()
    assert not upload_requests
    dialog.get_by_role('button', name='Cancel', exact=True).click()
    dialog.wait_for(state='hidden')
    assert not upload_requests

    # 允许区分大小写的服务器在用户确认后保留原名上传，成功后重新拉取列表。
    file_input.set_input_files(incoming)
    dialog.get_by_role('button', name='Confirm', exact=True).click()
    dialog.wait_for(state='hidden')
    assert len(upload_requests) == 1 and len(list_requests) > upload_requests[-1]
    server_files.pop()

    # 1-3. Three malformed multi-file upload receipts must all fail closed (error toast, NO success toast, resync GET)
    malformed_upload_cases = [
        ('unknown_filename', 200, {'status': 'ok', 'uploaded': 2, 'files': ['a.json', 'c.json']}),
        ('duplicate_filename', 200, {'status': 'ok', 'uploaded': 2, 'files': ['a.json', 'a.json']}),
        (
            'overlap_success_failed',
            207,
            {
                'status': 'partial',
                'uploaded': 1,
                'files': ['a.json'],
                'failed': [{'name': 'a.json', 'error': 'conflict'}],
            },
        ),
    ]
    for case_name, status_code, body in malformed_upload_cases:
        clear_toasts(page)
        before_gets = len(list_requests)
        next_post_reply = {'status': status_code, 'body': body}
        file_input.set_input_files(two_files)
        page.get_by_role('dialog').get_by_role('button', name='Confirm', exact=True).click()
        page.wait_for_function(
            """() => [...document.querySelectorAll('.notification-container .notification.error .message')].some(e => e.textContent.includes('Invalid credential upload receipt'))"""
        )
        # Wait until the resync GET completes
        deadline_checks = 0
        while len(list_requests) <= before_gets + 1 and deadline_checks < 50:
            page.wait_for_timeout(50)
            deadline_checks += 1
        assert len(list_requests) > before_gets + 1, f'Upload error case {case_name} did not resync credential list'
        assert page.locator('.notification-container .notification.success').count() == 0, (
            f'Upload error case {case_name} falsely displayed a success notification'
        )
        assert page.locator('.notification-container .notification.warning').count() == 0, (
            f'Upload error case {case_name} falsely displayed a partial-success warning'
        )

    # 207 部分成功仅发起一次上传，展示分项结果并重新读取列表。
    clear_toasts(page)
    before_gets, before_posts = len(list_requests), len(upload_requests)
    next_post_reply = {'status': 207, 'body': {
        'status': 'partial', 'uploaded': 1, 'files': ['a.json'],
        'failed': [{'name': 'b.json', 'error': 'fixture failure'}],
    }}
    file_input.set_input_files(two_files)
    page.get_by_role('dialog').get_by_role('button', name='Confirm', exact=True).click()
    page.locator('.notification.warning').filter(has_text='1/2').wait_for()
    page.locator('.notification.error').filter(has_text='b.json: fixture failure').wait_for()
    assert len(list_requests) > before_gets + 1 and len(upload_requests) == before_posts + 1

    # 4. Malformed batch delete: HTTP 200 with status="error", deleted=2, files=["a.json","b.json"]
    #    MUST reject receipt, show error (NO success), resync server state, AND keep a.json & b.json visible!
    clear_toasts(page)
    cards.filter(has_text='a.json').get_by_role('checkbox').first.check(force=True)
    cards.filter(has_text='b.json').get_by_role('checkbox').first.check(force=True)
    before_gets = len(list_requests)
    next_delete_reply = {
        'status': 200,
        'body': {'status': 'error', 'deleted': 2, 'files': ['a.json', 'b.json']},
    }
    page.locator('button', has_text=re.compile(r'^Delete$')).last.click()
    dialog = page.get_by_role('dialog')
    dialog.wait_for()
    dialog.get_by_role('button', name='Confirm', exact=True).click()
    page.wait_for_function(
        """() => [...document.querySelectorAll('.notification-container .notification.error .message')].some(e => e.textContent.includes('Invalid credential delete receipt'))"""
    )
    deadline_checks = 0
    while len(list_requests) <= before_gets and deadline_checks < 50:
        page.wait_for_timeout(50)
        deadline_checks += 1
    assert len(list_requests) > before_gets, 'Malformed delete receipt did not resync credential list'
    assert page.locator('.notification-container .notification.success').count() == 0, (
        'Malformed delete receipt falsely displayed a success notification'
    )
    remaining = cards.locator('[class*="fileName"]').all_text_contents()
    assert remaining == ['a.json', 'b.json'], (
        f'Malformed delete receipt wrongly removed local rows: {remaining}'
    )

    # 4b. Contradictory single-file upload: HTTP 200 with `{status: "ok", error: "synthetic failure"}`
    #     MUST reject receipt, show error (NO success), and resync server state!
    clear_toasts(page)
    before_gets = len(list_requests)
    next_post_reply = {
        'status': 200,
        'body': {'status': 'ok', 'error': 'synthetic failure'},
    }
    file_input.set_input_files(
        [{'name': 'single-bad.json', 'mimeType': 'application/json', 'buffer': b'{"synthetic":9}'}]
    )
    page.wait_for_function(
        """() => [...document.querySelectorAll('.notification-container .notification.error .message')].some(e => e.textContent.includes('Invalid credential upload receipt'))"""
    )
    deadline_checks = 0
    while len(list_requests) <= before_gets + 1 and deadline_checks < 50:
        page.wait_for_timeout(50)
        deadline_checks += 1
    assert len(list_requests) > before_gets + 1, 'Contradictory single-file upload receipt did not resync credential list'
    assert page.locator('.notification-container .notification.success').count() == 0, (
        'Contradictory single-file upload receipt falsely displayed a success notification'
    )

    # 4c. Contradictory single-file delete: HTTP 200 with `{status: "ok", error: "synthetic failure"}`
    #     MUST reject receipt, show error (NO success), resync server state, AND keep a.json visible!
    clear_toasts(page)
    before_gets = len(list_requests)
    next_delete_reply = {
        'status': 200,
        'body': {'status': 'ok', 'error': 'synthetic failure'},
    }
    cards.filter(has_text='a.json').get_by_role('button', name='More', exact=True).click()
    page.get_by_role('menuitem', name='Delete', exact=True).click()
    dialog = page.get_by_role('dialog')
    dialog.wait_for()
    dialog.get_by_role('button', name='Confirm', exact=True).click()
    page.wait_for_function(
        """() => [...document.querySelectorAll('.notification-container .notification.error .message')].some(e => e.textContent.includes('Invalid credential delete receipt'))"""
    )
    deadline_checks = 0
    while len(list_requests) <= before_gets and deadline_checks < 50:
        page.wait_for_timeout(50)
        deadline_checks += 1
    assert len(list_requests) > before_gets, 'Contradictory single-file delete receipt did not resync credential list'
    assert page.locator('.notification-container .notification.success').count() == 0, (
        'Contradictory single-file delete receipt falsely displayed a success notification'
    )
    remaining = cards.locator('[class*="fileName"]').all_text_contents()
    assert remaining == ['a.json', 'b.json'], (
        f'Contradictory single-file delete receipt wrongly removed local row: {remaining}'
    )

    # 5. Valid single-file shorthand `{status: "ok"}` upload & delete still succeed
    clear_toasts(page)
    next_post_reply = {
        'status': 200, 'body': {'status': 'ok'},
        'add_file': {'name': 'single.json', 'type': 'codex', 'size': 128, 'success': 0, 'failed': 0, 'auth_index': 'receipt-s'},
    }
    file_input.set_input_files(
        [{'name': 'single.json', 'mimeType': 'application/json', 'buffer': b'{"synthetic":3}'}]
    )
    page.wait_for_function(
        """() => document.querySelectorAll('.notification-container .notification.success').length > 0"""
    )
    page.wait_for_function(
        """() => [...document.querySelectorAll('[data-testid="auth-file-card"] [class*="fileName"]')].map(e => e.textContent).includes('single.json')"""
    )

    clear_toasts(page)
    next_delete_reply = {'status': 200, 'body': {'status': 'ok'}}
    server_files[:] = [f for f in server_files if f['name'] != 'single.json']
    single_card = cards.filter(has_text='single.json')
    single_card.get_by_role('button', name='More', exact=True).click()
    page.get_by_role('menuitem', name='Delete', exact=True).click()
    dialog = page.get_by_role('dialog')
    dialog.wait_for()
    dialog.get_by_role('button', name='Confirm', exact=True).click()
    page.wait_for_function(
        """() => document.querySelectorAll('.notification-container .notification.success').length > 0"""
    )
    page.wait_for_function(
        """() => JSON.stringify([...document.querySelectorAll('[data-testid="auth-file-card"] [class*="fileName"]')].map(e => e.textContent)) === JSON.stringify(['a.json', 'b.json'])"""
    )


def main():
    parse_args()
    app_port, api_port = smoke.find_free_port(), smoke.find_free_port()
    state = smoke.MockCoreState()
    with smoke.run_server(smoke.StaticPanelHandler, app_port), smoke.run_server(smoke.MockCoreHandler, api_port, state), sync_playwright() as p:
        browser = launch_chromium(p)
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        context.add_init_script("""
            if (!localStorage.getItem('cli-proxy-language')) localStorage.setItem('cli-proxy-language', JSON.stringify({state:{language:'en'},version:0}));
        """)
        page = PanelBrowser(context.new_page())
        page.set_default_timeout(10000)
        errors = []
        page.raw.on('pageerror', lambda error: errors.append(str(error)))
        base = f'http://127.0.0.1:{app_port}/management.html'
        page.goto(base + '#/login')
        page.get_by_label('Custom Connection URL:', exact=True).check(force=True)
        page.get_by_role('textbox', name='Custom Connection URL:', exact=True).fill(f'http://127.0.0.1:{api_port}')
        page.locator('input[name="cpa-management-key"]').fill('smoke-management-key')
        page.get_by_label('Remember password').check(force=True)
        page.get_by_role('button', name='Login', exact=True).click()
        page.wait_for_url(re.compile(r'.*#/$'))
        smoke.run_auth_file_using_api_smoke(page, base)

        reads = []
        writes = []
        def api(route):
            path = urlparse(route.request.url).path
            if route.request.method != 'GET':
                writes.append(path)
            else:
                reads.append(path)
            if path == '/v8/management/credentials':
                payload = {'files': [dict(size=197, success=3, failed=3, auth_index=f'fixture-{i}', **file) for i, file in enumerate(FILES)]}
                route.fulfill(status=200, content_type='application/json', body=json.dumps(payload))
            elif path == '/v8/management/credentials/models':
                route.fulfill(status=200, content_type='application/json', body=json.dumps({'models': [{'id': 'fixture-model'}]}))
            else:
                route.continue_()
        context.route('**/v8/management/**', api)
        page.evaluate('localStorage.setItem("authFilesPage.uiState", JSON.stringify({sortMode:"priority", problemOnly:true, disabledOnly:true}))')
        page.goto(base + '#/auth-files')
        cards = page.get_by_test_id('auth-file-card')
        def choose(label, value):
            page.get_by_role('button', name=label, exact=True).click()
            page.get_by_role('option', name=value, exact=True).click()
        def titles():
            return cards.locator('[class*="fileName"]').all_text_contents()
        def expect_titles(expected):
            page.wait_for_function('(expected) => JSON.stringify([...document.querySelectorAll(\'[data-testid="auth-file-card"] [class*="fileName"]\')].map(e=>e.textContent)) === JSON.stringify(expected)', arg=expected)
        expect_titles(['Buddy'])
        assert page.get_by_role('button', name='Status', exact=True).inner_text() == 'Disabled only'
        assert page.get_by_role('button', name=re.compile('Sort direction: Highest first')).count() == 1
        choose('Status', 'All statuses')
        expect_titles(['Account 2', 'codex.json', 'Account 10', 'Buddy', 'qoder.json', 'xai.json', 'copilot.json'])
        # Scroll restoration can queue an event that arrives after the next menu opens.
        # The menu must stay usable at its measured position, then close on a real move.
        trigger = cards.first.get_by_role('button', name='More', exact=True)
        trigger.evaluate("""async button => {
          const content = button.closest('.content');
          const start = content.scrollTop;
          const scrolled = new Promise(resolve => content.addEventListener('scroll', resolve, { once: true }));
          content.scrollTop = start ? 0 : 48;
          if (content.scrollTop === start) throw new Error('Expected a scrollable credential list');
          button.click();
          await scrolled;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }""")
        assert trigger.get_attribute('aria-expanded') == 'true', 'A queued scroll dismissed the newly opened menu'
        trigger.evaluate("button => { button.closest('.content').scrollTop += 32; }")
        page.get_by_role('menu', name='More').wait_for(state='hidden')
        assert trigger.get_attribute('aria-expanded') == 'false'
        tags = page.locator('[class*="filterTags"] button').all_text_contents()
        choose('Sort', 'File name')
        expect_titles(['Account 10', 'Account 2', 'Buddy', 'codex.json', 'copilot.json', 'qoder.json', 'xai.json'])
        page.get_by_role('button', name=re.compile('Sort direction: A')).click()
        assert titles()[0] == 'xai.json'
        choose('Sort', 'Account name')
        assert titles()[:2] == ['Account 2', 'Account 10']
        choose('Sort', 'Modified time')
        assert titles()[:3] == ['Account 10', 'Account 2', 'xai.json']
        page.get_by_role('spinbutton', name='Per page').fill('3')
        page.get_by_role('spinbutton', name='Per page').press('Tab')
        expect_titles(['Account 10', 'Account 2', 'xai.json'])
        page.get_by_role('button', name='Next', exact=True).click()
        expect_titles(['copilot.json', 'Buddy', 'codex.json'])
        choose('Sort', 'Routing priority')
        expect_titles(['Account 2', 'codex.json', 'Account 10'])
        cards.filter(has_text='account-10.json').get_by_role('checkbox').first.check(force=True)
        choose('Sort', 'File name')
        assert cards.filter(has_text='account-10.json').get_by_role('checkbox').first.is_checked()
        assert page.locator('[class*="filterTags"] button').all_text_contents() == tags
        search = page.get_by_role('textbox', name='Search configs')
        search.fill('Account *0')
        expect_titles(['Account 10'])
        search.fill('')
        page.get_by_role('button', name='ZCode 2', exact=True).click()
        assert page.locator('[class*="filterTags"] button').all_text_contents() == tags
        expect_titles(['Account 10', 'Account 2'])
        page.reload()
        expect_titles(['Account 10', 'Account 2'])
        assert page.get_by_role('button', name='Sort', exact=True).inner_text() == 'File name'
        card = cards.filter(has_text='account-10.json')
        trigger = card.get_by_role('button', name='More', exact=True)
        trigger.click()
        menu = page.get_by_role('menu', name='More')
        assert menu.get_by_role('menuitem').count() == 5, menu.get_by_role('menuitem').all_text_contents()
        page.keyboard.press('Escape')
        assert trigger.get_attribute('aria-expanded') == 'false'
        trigger.press('ArrowDown')
        page.get_by_role('menuitem', name='Download', exact=True).wait_for()
        page.keyboard.press('End')
        assert page.get_by_role('menuitem', name='Delete', exact=True).evaluate('el=>el===document.activeElement')
        page.keyboard.press('Escape')
        trigger.click()
        page.get_by_role('heading', name='Auth Files Management').click()
        assert page.get_by_role('menu').count() == 0
        card.get_by_role('button', name='Models', exact=True).click()
        page.get_by_role('dialog').get_by_text('fixture-model', exact=True).wait_for()
        page.get_by_role('dialog').get_by_role('button', name='Close', exact=True).last.click()
        assert not writes, 'Sort/filter/menu display must not mutate credentials'

        for language in ('en', 'zh-CN', 'zh-TW', 'ru'):
            catalog = json.loads((ROOT / f'src/i18n/locales/{language}.json').read_text())['auth_files']
            page.evaluate('(language)=>localStorage.setItem("cli-proxy-language", JSON.stringify({state:{language},version:0}))', language)
            page.reload()
            cards.first.wait_for()
            choose(catalog['sort_label'], catalog['sort_priority'])
            compact = page.get_by_role('checkbox', name=catalog['compact_mode_label'], exact=True)
            if not compact.is_checked():
                page.get_by_text(catalog['compact_mode_label'], exact=True).click()
            assert compact.is_checked()
            for width in (1440, 1024, 390):
                page.set_viewport_size({'width': width, 'height': 1000})
                assert page.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1'), (language, width)
                geometry = cards.evaluate_all("""cards => cards.every(card => {
                  const r = card.getBoundingClientRect();
                  const buttons = [...card.querySelectorAll('button')].filter(el => el.getClientRects().length);
                  return buttons.every(el => {
                    const b = el.getBoundingClientRect();
                    return b.left >= r.left && b.right <= r.right + 1 && el.scrollWidth <= el.clientWidth + 1;
                  }) && buttons.every((a, i) => buttons.slice(i + 1).every(b => {
                    const x=a.getBoundingClientRect(), y=b.getBoundingClientRect();
                    return Math.min(x.right,y.right)-Math.max(x.left,y.left)<=1 || Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top)<=1;
                  }));
                })""")
                assert geometry, f'Card actions clipped/overlapping: {language}, {width}'

        # Reset viewport & exercise upload/delete receipt-safety counterexamples in real browser
        page.set_viewport_size({'width': 1440, 'height': 1000})
        run_receipt_safety_checks(page, context, base)

        assert not errors, errors
        browser.close()
    print('PASS: auth-file editor, legacy preferences, five sorts, direction, pagination, selection, label search, stable tabs, 5-item menu keyboard/close, model dialog, four-locale responsive layout, and upload/delete receipt safety (mock Core)')


if __name__ == '__main__':
    main()

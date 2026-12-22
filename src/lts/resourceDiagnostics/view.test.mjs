import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstance } from 'i18next';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { createServer } from 'vite';

const oldWindow = globalThis.window;
globalThis.window = new EventTarget();
globalThis.window.location = { host: 'diagnostics.invalid' };
const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const [api, { ltsExtensionClient: client }, { ResourceReportView }] = await Promise.all([
  vite.ssrLoadModule('/src/services/api/resourceDiagnostics.ts'),
  vite.ssrLoadModule('/src/services/api/client.ts'),
  vite.ssrLoadModule('/src/lts/resourceDiagnostics/ResourceReportView.tsx'),
]);
const i18n = createInstance();
await i18n.init({ lng: 'cimode' });
const capture = client.captureConnection;
test.after(async () => {
  client.captureConnection = capture;
  await vite.close();
  globalThis.window = oldWindow;
});

const key = 'a'.repeat(64);
const query = { key_ref: key, protocol: 'chat', model: 'alias', offset: 0 };
const summary = {
  model: query.model,
  registered: 1,
  authorized: 1,
  eligible: 1,
  cooling: 0,
  disabled: 0,
  reauth_required: 1,
  unknown: 0,
};
const flow = {
  enabled: true,
  complete: true,
  can_start: true,
  matches: ['request-rule'],
  blocking: [],
};
const fixture = {
  ...query,
  schema_version: 1,
  keys: [{ ref: key, label: 'API Key 1' }],
  credential_ids: ['pool-a'],
  sampled_at: '2026-01-01T00:00:00Z',
  limit: 25,
  total: 1,
  partial: false,
  warnings: [],
  models: [summary],
  request_flow: flow,
  accounts: [
    {
      ref: 'b'.repeat(64),
      provider: 'example',
      auth_kind: 'oauth',
      authorized: true,
      eligible: true,
      reauth_required: true,
      reason: 'eligible',
      targets: [
        {
          model: 'actual-model',
          authorized: true,
          eligible: true,
          reason: 'eligible',
          flow: {
            ...flow,
            can_start: false,
            matches: ['attempt-rule'],
            blocking: ['attempt-rule'],
          },
        },
      ],
    },
  ],
};
const render = (report) =>
  renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n },
      createElement(ResourceReportView, { report, detail: true, scoped: true })
    )
  );
const request = (payload, input = query) => {
  client.captureConnection = () => ({ post: async () => payload });
  return api.queryResourceDiagnostics(input, new AbortController().signal);
};

test('scoped read sends only query fields and keeps eligibility independent from reauth and flow', async () => {
  const { signal } = new AbortController();
  client.captureConnection = () => ({
    post: async (path, body, config) => {
      assert.equal(path, '/resource-diagnostics');
      assert.deepEqual(body, { key_ref: key, model: 'alias', protocol: 'chat', limit: 25 });
      assert.equal(config.signal, signal);
      return { ...fixture, untrusted: 'unexpected' };
    },
  });
  const report = await api.queryResourceDiagnostics({ ...query, untrusted: 'unexpected' }, signal);
  assert.equal(report.untrusted, undefined);
  const html = render(report);
  for (const value of [
    'view.eligible',
    'view.reauth_hint',
    'actual-model',
    'request-rule',
    'attempt-rule',
    'view.blocking',
    'flow.blocked',
    'flow.ready',
  ]) {
    assert.ok(html.includes(value), value);
  }
});

test('the permission picker pages through the global inventory and stops on incomplete or aborted reads', async () => {
  const controller = new AbortController();
  const calls = [];
  const models = Array.from({ length: 203 }, (_, index) => ({ ...summary, model: `m-${index}` }));
  const page = (offset) => ({
    ...fixture,
    key_ref: '',
    protocol: 'any',
    model: '',
    accounts: [],
    offset,
    total: models.length,
    limit: 200,
    models: models.slice(offset, offset + 200),
  });
  client.captureConnection = () => ({
    post: async (path, body, { signal }) => {
      assert.equal(path, '/resource-diagnostics');
      assert.equal(signal, controller.signal);
      calls.push(body);
      return page(body.offset ?? 0);
    },
  });
  assert.deepEqual(await api.loadResourceModels(controller.signal), {
    names: models.map(({ model }) => model),
    partial: false,
  });
  assert.deepEqual(calls, [{ limit: 200 }, { limit: 200, offset: 200 }]);
  client.captureConnection = () => ({ post: async () => ({ ...page(0), models: [] }) });
  assert.deepEqual(await api.loadResourceModels(controller.signal), { names: [], partial: true });
  client.captureConnection = () => ({
    post: async () => {
      controller.abort();
      return page(0);
    },
  });
  assert.equal(await api.loadResourceModels(controller.signal), null);
});

test('a denied or unresolved detail never becomes a global query', async () => {
  const report = await request({
    ...fixture,
    model: '',
    accounts: [],
    total: 0,
    models: [
      { ...summary, model: '', registered: 0, eligible: 0, authorized: 0, reauth_required: 0 },
    ],
    warnings: ['no_route', 'future_notice'],
    request_flow: undefined,
  });
  const html = render(report);
  for (const value of [
    'warning.no_route',
    'warning.unknown',
    'view.no_accounts',
    'view.unresolved',
    'flow.unavailable',
  ]) {
    assert.ok(html.includes(value), value);
  }
  assert.ok(!html.includes('future_notice'));
  for (const mismatch of [
    { key_ref: '' },
    { protocol: 'any' },
    { offset: 25 },
    { schema_version: 2 },
    { models: [] },
    { keys: [{ ref: 'bad-reference', label: 'API Key 1' }] },
    { accounts: [null] },
    { request_flow: { ...flow, complete: 'false' } },
  ]) {
    await assert.rejects(request({ ...fixture, ...mismatch }), api.InvalidResourceReport);
  }
});

test('disabled and incomplete flow are distinct, unknown reasons do not echo backend text', async () => {
  const account = fixture.accounts[0];
  const report = await request({
    ...fixture,
    partial: true,
    request_flow: { ...flow, enabled: false },
    accounts: [
      {
        ...account,
        eligible: false,
        authorized: false,
        reason: 'opaque-detail',
        targets: [
          {
            ...account.targets[0],
            eligible: false,
            reason: 'cooldown',
            flow: { ...flow, complete: false },
          },
        ],
      },
    ],
  });
  const html = render(report);
  for (const value of [
    'warning.partial',
    'view.granted',
    'reason.unknown',
    'reason.cooldown',
    'flow.disabled',
    'flow.incomplete',
  ]) {
    assert.ok(html.includes(value), value);
  }
  assert.ok(!html.includes('opaque-detail'));
  assert.ok(!html.includes('view.denied'));
});

test('connection ABA and cancellation suppress late successes and failures', async () => {
  const setInstance = (host) =>
    client.setConfig({ apiBase: `https://${host}.invalid`, managementKey: 'synthetic' });
  setInstance('first');
  const controller = new AbortController();
  let finish;
  client.captureConnection = () => ({
    post: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const pending = api.queryResourceDiagnostics(query, controller.signal);
  setInstance('second');
  setInstance('first');
  finish(fixture);
  assert.equal(await pending, null);
  client.captureConnection = () => ({
    post: () =>
      new Promise((_, reject) => {
        finish = reject;
      }),
  });
  const cancelled = api.queryResourceDiagnostics(query, controller.signal);
  controller.abort();
  finish(new Error('late'));
  assert.equal(await cancelled, null);
});

const accountsQuery = { ...query, view: 'accounts', model: '', offset: 25 };
const emptyAccount = {
  ...fixture.accounts[0],
  targets: [],
  registered_models: 0,
  authorized_models: 0,
  eligible_models: 0,
  authorized: false,
  eligible: false,
  reason: 'unregistered',
};
const inventory = {
  ...fixture,
  model: '',
  models: [],
  accounts: [emptyAccount, { ...emptyAccount, ref: 'c'.repeat(64), reason: 'disabled' }],
  offset: 25,
  total: 27,
  request_flow: undefined,
};
const renderAccounts = (report, scoped = true) =>
  renderToStaticMarkup(
    createElement(
      I18nextProvider,
      { i18n },
      createElement(ResourceReportView, { report, detail: false, scoped })
    )
  );

test('account inventory keeps the protocol and key scope without interpreting missing registrations as denials', async () => {
  client.captureConnection = () => ({
    post: async (path, body) => {
      assert.equal(path, '/resource-diagnostics');
      assert.deepEqual(body, {
        view: 'accounts',
        key_ref: key,
        protocol: 'chat',
        offset: 25,
        limit: 25,
      });
      return inventory;
    },
  });
  const report = await api.queryResourceDiagnostics(accountsQuery, new AbortController().signal);
  const html = renderAccounts(report);
  for (const value of [
    'view.account_list',
    'reason.unregistered',
    'reason.disabled',
    'view.reauth_hint',
    'view.registered_models',
    '26–27 / 27',
  ]) {
    assert.ok(html.includes(value), value);
  }
  for (const value of [
    'view.denied',
    'view.no_targets',
    'view.request',
    'view.authorized_models',
    'view.no_accounts',
  ]) {
    assert.ok(!html.includes(value), value);
  }
});

test('account counts, cooldown and reauthentication are independent and require a complete inventory shape', async () => {
  const row = {
    ...emptyAccount,
    registered_models: 4,
    authorized_models: 2,
    authorized: true,
    reason: 'cooldown',
    next_retry_at: '2026-01-01T01:00:00Z',
  };
  const payload = { ...inventory, accounts: [row], total: 26 };
  const report = await request(payload, accountsQuery);
  const html = renderAccounts(report);
  for (const value of [
    'view.registered_models 4',
    'view.authorized_models 2',
    'view.eligible_models 0',
    'view.reauth_hint',
    'reason.cooldown',
    row.next_retry_at,
  ]) {
    assert.ok(html.includes(value), value);
  }
  assert.ok(!renderAccounts(report, false).includes('view.authorized_models'));
  await assert.rejects(
    request(payload, { ...accountsQuery, model: 'alias' }),
    api.InvalidResourceReport
  );
  for (const mismatch of [
    { models: [summary] },
    { accounts: [fixture.accounts[0]] },
    { accounts: [{ ...row, eligible_models: undefined }] },
    { accounts: [{ ...row, targets: fixture.accounts[0].targets }] },
  ]) {
    await assert.rejects(
      request({ ...payload, ...mismatch }, accountsQuery),
      api.InvalidResourceReport
    );
  }
});

test('unknown eligibility preserves known grants and only explicit denials show denied', async () => {
  for (const [reason, authorized, expected] of [
    ['unknown', false, 'reason.unknown'],
    ['unknown', true, 'reason.unknown'],
    ['access_denied', false, 'reason.access_denied'],
    ['model_policy', false, 'reason.model_policy'],
  ]) {
    const report = await request({
      ...fixture,
      partial: true,
      models: [
        {
          ...summary,
          eligible: 0,
          authorized: Number(authorized),
          unknown: Number(reason === 'unknown'),
        },
      ],
      accounts: [{ ...fixture.accounts[0], eligible: false, authorized, reason, targets: [] }],
    });
    const html = render(report);
    assert.ok(html.includes(expected));
    assert.equal(html.includes('view.granted'), authorized);
    assert.equal(html.includes('view.denied'), reason !== 'unknown');
  }
});

test('a partial empty snapshot cannot establish absence in any view', async () => {
  const empty = { ...inventory, total: 0, accounts: [], offset: 0, partial: true };
  const detail = {
    ...empty,
    models: [
      { ...summary, model: '', registered: 0, eligible: 0, authorized: 0, reauth_required: 0 },
    ],
    warnings: ['no_route'],
  };
  for (const html of [
    renderAccounts(await request(empty, { ...query, model: '' })),
    renderAccounts(await request(empty, { ...accountsQuery, offset: 0 })),
    render(await request(detail)),
  ]) {
    assert.ok(html.includes('warning.partial'));
    for (const label of [
      'view.no_models',
      'view.no_accounts',
      'view.empty_accounts',
      'warning.no_route',
      'view.unresolved',
      ' · 0',
      '<table',
    ]) {
      assert.ok(!html.includes(label), label);
    }
  }
  const laterPage = renderAccounts(await request({ ...empty, offset: 25 }, accountsQuery));
  assert.ok(laterPage.includes('view.empty_page'));
  assert.ok(laterPage.includes('view.previous'));
});

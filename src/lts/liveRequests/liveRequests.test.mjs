import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { createServer } from 'vite';

const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const [
  api,
  { ltsExtensionClient: client },
  { createMonitor, observation },
  { LiveSnapshotView },
  { default: i18n },
] = await Promise.all([
  vite.ssrLoadModule('/src/services/api/liveRequests.ts'),
  vite.ssrLoadModule('/src/services/api/client.ts'),
  vite.ssrLoadModule('/src/lts/liveRequests/monitor.ts'),
  vite.ssrLoadModule('/src/lts/liveRequests/LiveSnapshotView.tsx'),
  vite.ssrLoadModule('/src/i18n/index.ts'),
]);
test.after(() => vite.close());

const identity = { account_ref: 'a'.repeat(64), auth_index: 'b'.repeat(16), provider: 'example' };
const row = {
  ...identity,
  id: '11111111-1111-4111-a111-111111111111',
  model: 'public-model',
  upstream_model: 'target-model',
  operation: 'stream',
  stage: 'streaming',
  started_at: '2026-01-01T00:00:00Z',
  elapsed_ms: 60_000,
  attempts: 2,
  bytes: 2048,
  first_byte_ms: 0,
  ttft_ms: 0,
  ttfa_ms: 180,
  last_activity_ms: 30_000,
  account_changed: true,
  model_changed: true,
  diagnostics_id: 'c'.repeat(64),
};
const snapshot = {
  schema_version: 1,
  sampled_at: '2026-01-01T00:01:00Z',
  total: 1,
  queued: 0,
  streaming: 1,
  retrying: 0,
  active_accounts: 1,
  partial: false,
  requests: [row],
  accounts: [{ ...identity, active: 1 }],
};

test('the read uses a captured LTS connection and discards both ABA responses and cancelled errors', async (t) => {
  let finish;
  const abort = new AbortController();
  t.mock.method(client, 'captureConnection', () => ({
    get(path, options) {
      assert.equal(path, '/live-requests');
      assert.deepEqual(options, { params: { limit: 100 }, signal: abort.signal });
      return new Promise((resolve, reject) => {
        finish = { resolve, reject };
      });
    },
  }));
  const select = (host) =>
    client.setConfig({ apiBase: `https://${host}.invalid`, managementKey: 'synthetic' });
  const first = select('first');
  const pending = api.fetchLiveRequests(first, abort.signal);
  select('second');
  const current = select('first');
  finish.resolve(snapshot);
  assert.equal(await pending, null);
  const cancelled = api.fetchLiveRequests(current, abort.signal);
  abort.abort();
  finish.reject(new Error('late'));
  assert.equal(await cancelled, null);
  assert.equal(await api.fetchLiveRequests(first, new AbortController().signal), null);
});

test('decoder retains zero timing, accepts missing optional labels and rejects malformed or ambiguous rows', () => {
  const sample = api.decodeLiveSnapshot({
    ...snapshot,
    requests: [{ ...row, extra: 'untrusted', model: '', provider: undefined }],
  });
  assert.equal(sample.requests[0].first_byte_ms, 0);
  assert.equal(sample.requests[0].ttft_ms, 0);
  assert.equal(sample.requests[0].ttfa_ms, 180);
  assert.equal(sample.requests[0].model, undefined);
  assert.equal(sample.requests[0].provider, undefined);
  assert.equal(sample.requests[0].extra, undefined);
  for (const invalid of [
    { schema_version: 2 },
    { partial: null },
    { requests: [] },
    { requests: [row, row], total: 2 },
    { accounts: [{ ...identity, active: -1 }] },
    ...[
      { id: 'bad' },
      { stage: 'other' },
      { model_fallback: 'yes' },
      { bytes: 1.5 },
      { ttft_ms: -1 },
      { diagnostics_id: 'plain-id' },
      { account_ref: 'bad' },
      { auth_index: 'bad' },
    ].map((patch) => ({ requests: [{ ...row, ...patch }] })),
  ]) {
    assert.throws(
      () => api.decodeLiveSnapshot({ ...snapshot, ...invalid }),
      api.InvalidLiveSnapshot
    );
  }
});

test('sample hints distinguish total elapsed time from stream silence and never advance by wall clock', () => {
  assert.equal(observation(row), 'quiet');
  assert.equal(observation({ ...row, last_activity_ms: undefined }), undefined);
  assert.equal(observation({ ...row, last_activity_ms: 29_999 }), undefined);
  assert.equal(observation({ ...row, last_activity_ms: 0 }), undefined);
  assert.equal(observation({ ...row, stage: 'waiting', elapsed_ms: 29_999 }), undefined);
  assert.equal(observation({ ...row, stage: 'queued', elapsed_ms: 30_000 }), 'long');
});

test('one operation remains one row across attempts, with independent account concurrency and localized totals', async () => {
  const data = api.decodeLiveSnapshot({
    ...snapshot,
    partial: true,
    total: 110,
    streaming: 4,
    active_accounts: 2,
    accounts: [
      { ...identity, active: 3 },
      { ...identity, account_ref: 'd'.repeat(64), active: 1 },
    ],
  });
  const render = (sample) =>
    renderToStaticMarkup(
      createElement(MemoryRouter, null, createElement(LiveSnapshotView, { snapshot: sample }))
    );
  for (const language of ['en', 'zh-CN', 'zh-TW', 'ru']) {
    await i18n.changeLanguage(language);
    const html = render(data);
    assert.equal(html.match(/data-testid="live-request"/g)?.length, 1);
    for (const value of [
      'data-total="110"',
      'data-attempts="2"',
      'data-active="3"',
      'data-bytes="2048"',
      'TTFT',
      'TTFA',
      row.model,
      row.upstream_model,
      '/analytics/cache?diagnostics=' + row.diagnostics_id,
      `aria-label="${i18n.t('live_requests.diagnostics')} · ${row.model} · ${row.id.slice(0, 8)}"`,
      i18n.t('live_requests.account_changed'),
      i18n.t('live_requests.model_changed'),
      i18n.t('live_requests.observation.quiet'),
    ]) {
      assert.ok(html.includes(value), value);
    }
    assert.doesNotMatch(html, /live_requests\.|\{\{/);
    const fallback = render({ ...data, requests: [{ ...data.requests[0], model_fallback: true }] });
    assert.ok(fallback.includes(i18n.t('live_requests.model_fallback')));
    assert.ok(!fallback.includes(i18n.t('live_requests.model_changed')));
  }
  const empty = api.decodeLiveSnapshot({
    ...snapshot,
    total: 0,
    streaming: 0,
    active_accounts: 0,
    accounts: [],
    requests: [],
  });
  assert.match(render(empty), /data-testid="live-empty"/);
});

test('polling is serial, pauses while hidden and supports one manual sample while paused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let state;
  const monitor = createMonitor(
    (signal) => new Promise((resolve) => calls.push({ signal, resolve })),
    (next) => {
      state = next;
    }
  );
  const finish = async (index) => {
    calls[index].resolve({ ...snapshot, index });
    await Promise.resolve();
  };
  monitor.setVisible(true);
  t.mock.timers.tick(8000);
  await monitor.refresh();
  assert.equal(calls.length, 1);
  await finish(0);
  t.mock.timers.tick(1999);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  assert.equal(calls.length, 2);
  monitor.setVisible(false);
  assert.equal(calls[1].signal.aborted, true);
  t.mock.timers.tick(6000);
  monitor.setVisible(true);
  assert.equal(calls.length, 2);
  await finish(1);
  assert.equal(state.snapshot.index, 0);
  assert.equal(calls.length, 3);
  monitor.toggle();
  assert.ok(state.paused && calls[2].signal.aborted);
  await finish(2);
  void monitor.refresh();
  await finish(3);
  assert.equal(state.snapshot.index, 3);
  monitor.setVisible(false);
  monitor.setVisible(true);
  t.mock.timers.tick(6000);
  assert.equal(calls.length, 4);
  monitor.toggle();
  assert.equal(calls.length, 5);
  await finish(4);
  monitor.setVisible(false);
  t.mock.timers.tick(6000);
  assert.equal(calls.length, 5);
});

test('an unsupported or failed connection clears stale content, stops polling and can be retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let state;
  let error;
  const monitor = createMonitor(
    async () => {
      calls++;
      if (error) throw error;
      return snapshot;
    },
    (next) => {
      state = next;
    }
  );
  monitor.setVisible(true);
  await Promise.resolve();
  assert.equal(state.snapshot, snapshot);
  for (const [failure, expected] of [
    [{ status: 404 }, 'unsupported'],
    [{ status: 405 }, 'unsupported'],
    [{ status: 501 }, 'unsupported'],
    [{ status: 503 }, 'failed'],
    [new api.InvalidLiveSnapshot(), 'invalid'],
  ]) {
    error = failure;
    await monitor.refresh();
    assert.equal(state.error, expected);
    assert.equal(state.snapshot, undefined);
    const attempts = calls;
    t.mock.timers.tick(6000);
    assert.equal(calls, attempts);
  }
  error = undefined;
  await monitor.refresh();
  assert.equal(state.error, undefined);
  assert.equal(state.snapshot, snapshot);
  monitor.setVisible(false);
});

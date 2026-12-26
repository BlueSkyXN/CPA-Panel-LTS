import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

const originalWindow = globalThis.window;
const originalStorage = globalThis.localStorage;
const values = new Map();
globalThis.localStorage = {
  getItem: (key) => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: (key) => values.delete(key),
};
globalThis.window = new EventTarget();
globalThis.window.location = { host: 'query-test.example.test' };
const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const api = await vite.ssrLoadModule('/src/services/api/usageQuery.ts');
const { ltsExtensionClient: apiClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const { useAuthStore } = await vite.ssrLoadModule('/src/stores/useAuthStore.ts');
const { useUsageQueryStore } = await vite.ssrLoadModule('/src/stores/useUsageQueryStore.ts');
const get = apiClient.get;
const capabilities = api.usageQueryApi.capabilities;
const session = {
  version: 1,
  bound: 'synthetic-bound',
  now_ms: 1800000000000,
  models: ['test-model'],
  max_page_size: 200,
};
test.after(async () => {
  apiClient.get = get;
  api.usageQueryApi.capabilities = capabilities;
  await vite.close();
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (originalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalStorage;
});

test('usage snapshot export sends one GET to the LTS export endpoint', async (t) => {
  const { usageApi } = await vite.ssrLoadModule('/src/services/api/usage.ts');
  const instance = apiClient.instance;
  const previousAdapter = instance.defaults.adapter;
  t.after(() => {
    instance.defaults.adapter = previousAdapter;
    apiClient.clearConfig();
  });
  apiClient.setConfig({ apiBase: 'https://usage.example.test/prefix', managementKey: 'synthetic' });
  const calls = [];
  const snapshot = { version: 3, usage: {} };
  instance.defaults.adapter = async (config) => {
    calls.push([config.method, instance.getUri(config)]);
    return { status: 200, statusText: 'OK', data: snapshot, headers: {}, config };
  };
  assert.deepEqual(await usageApi.exportUsage(), snapshot);
  assert.deepEqual(calls, [['get', 'https://usage.example.test/prefix/v0/management/usage/export']]);
});

test('capabilities require the supported version and a fixed boundary', () => {
  assert.deepEqual(api.decodeUsageQuerySession(session), session);
  assert.equal(api.decodeUsageQuerySession({ ...session, service_tier_version: 2 }).service_tier_version, 2);
  assert.deepEqual(api.decodeUsageQuerySession({ ...session, service_tier_version: 1 }), session);
  assert.equal(api.decodeUsageQuerySession({ ...session, service_tier_version: 3 }).service_tier_version, 2);
  assert.throws(() => api.decodeUsageQuerySession({ ...session, service_tier_version: '2' }));
  assert.throws(() => api.decodeUsageQuerySession({ ...session, version: 2 }));
  assert.throws(() => api.decodeUsageQuerySession({ ...session, bound: '' }));
});

const ratio = { numerator: 0, denominator: 0, samples: 0 };
const metrics = {
  requests: 1,
  success: 1,
  failure: 0,
  tokens: 3,
  input: 1,
  output: 2,
  reasoning: 0,
  cache_read: 0,
  cache_write: 0,
  prompt: 1,
  latency_ms: 0,
  latency_samples: 0,
  ttfb_samples: 0,
  output_tps: ratio,
  average_tps: ratio,
  visible_tps: ratio,
  reasoning_ratio: ratio,
};
test('accepts a requested UF price group and rejects unknown price tiers', () => {
  const price = { model: 'gpt-6.2-sol', tier: 'ultrafast', evidence: 'request', band: 'short',
    requests: 1, tokens: 1000, prompt: 1000, cache_read: 0, cache_write: 0, output: 0 };
  assert.equal(api.isUsageQueryMetrics({ ...metrics, prices: [price] }), true);
  assert.equal(api.isUsageQueryMetrics({ ...metrics, prices: [{ ...price, tier: 'unknown' }] }), false);
});

const usageDetail = {
  timestamp: '2026-09-16T00:00:00Z',
  source: 'codex',
  auth_index: 'codex-oauth-1',
  failed: false,
  tokens: {
    input_tokens: 1,
    output_tokens: 2,
    reasoning_tokens: 0,
    cached_tokens: 0,
    total_tokens: 3,
  },
};
const usageDetailsResponse = (detail) => ({
  version: 1,
  bound: 'synthetic-bound',
  total: 1,
  metrics,
  items: [{ id: 'detail-1', api: 'POST /v1/responses', model: 'gpt-5.5-sol', detail }],
});

test('details accept an optional upstream model string and reject other field types', () => {
  const withUpstreamModel = usageDetailsResponse({
    ...usageDetail,
    upstream_model: 'gpt-5.5-sol-2026-0815',
  });
  assert.equal(
    api.decodeUsageQueryDetails(withUpstreamModel).items[0].detail.upstream_model,
    'gpt-5.5-sol-2026-0815'
  );
  assert.doesNotThrow(() => api.decodeUsageQueryDetails(usageDetailsResponse(usageDetail)));
  assert.doesNotThrow(() =>
    api.decodeUsageQueryDetails(usageDetailsResponse({ ...usageDetail, upstream_model: null }))
  );
  for (const invalidValue of [42, { model: 'gpt-5.5-sol-2026-0815' }]) {
    assert.throws(() =>
      api.decodeUsageQueryDetails(
        usageDetailsResponse({ ...usageDetail, upstream_model: invalidValue })
      )
    );
  }
});

test('only a missing capability plus a working legacy management endpoint enables fallback', async () => {
  useAuthStore.setState({
    apiBase: 'https://query-test.example.test',
    managementKey: 'synthetic-query-test',
  });
  const paths = [];
  api.usageQueryApi.capabilities = async () => {
    throw Object.assign(new Error('not found'), { status: 404 });
  };
  apiClient.get = async (path) => {
    paths.push(path);
    return { 'usage-statistics-enabled': true };
  };
  await useUsageQueryStore.getState().load(true);
  assert.equal(useUsageQueryStore.getState().mode, 'legacy');
  assert.deepEqual(paths, ['/usage-statistics-enabled']);
  paths.length = 0;
  api.usageQueryApi.capabilities = async () => {
    throw Object.assign(new Error('unavailable'), { status: 503 });
  };
  await assert.rejects(useUsageQueryStore.getState().load(true));
  assert.equal(useUsageQueryStore.getState().mode, 'error');
  assert.deepEqual(paths, []);
  api.usageQueryApi.capabilities = async () => session;
  await useUsageQueryStore.getState().load(true);
  assert.equal(useUsageQueryStore.getState().mode, 'query');
  assert.deepEqual(paths, []);
});

test('an obsolete connection cannot publish its capability response', async () => {
  let finish;
  api.usageQueryApi.capabilities = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  useAuthStore.setState({
    apiBase: 'https://old-query.example.test',
    managementKey: 'synthetic-query-test',
  });
  const old = useUsageQueryStore.getState().load(true);
  useAuthStore.setState({
    apiBase: 'https://new-query.example.test',
    managementKey: 'synthetic-query-test',
  });
  api.usageQueryApi.capabilities = async () => ({ ...session, bound: 'new-bound' });
  await useUsageQueryStore.getState().load(true);
  finish(session);
  await old;
  assert.equal(useUsageQueryStore.getState().session.bound, 'new-bound');
});


test('bulk export capabilities are optional and validate their advertised page limit', () => {
  assert.doesNotThrow(() => api.decodeUsageQuerySession(session));
  assert.doesNotThrow(() => api.decodeUsageQuerySession({ ...session, export_version: 1, max_export_page_size: 1000 }));
  for (const extra of [{ export_version: 1 }, { export_version: '1' }, { export_version: 1, max_export_page_size: 0 }, { export_version: 1, max_export_page_size: 1.5 }]) {
    assert.throws(() => api.decodeUsageQuerySession({ ...session, ...extra }));
  }
});

test('bulk export accepts 1000 validated records without weakening details metrics or its page limit', () => {
  const payload = usageDetailsResponse(usageDetail);
  delete payload.metrics;
  payload.items = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), api: 'synthetic', model: 'test', detail: usageDetail }));
  payload.total = 1000;
  assert.equal(api.decodeUsageQueryExport(payload).items.length, 1000);
  assert.throws(() => api.decodeUsageQueryDetails(payload));
  assert.throws(() => api.decodeUsageQueryDetails({ ...payload, metrics }));
  assert.throws(() => api.decodeUsageQueryExport({ ...payload, items: [...payload.items, payload.items[0]] }));
  assert.throws(() => api.decodeUsageQueryExport({ ...payload, items: [{ ...payload.items[0], detail: { ...usageDetail, failed: 'no' } }] }));
});

test('usage queries negotiate relay support and keep optional upstream targets in details and export', () => {
  assert.equal(api.decodeUsageQuerySession(session).upstream_target_version, undefined);
  assert.equal(api.decodeUsageQuerySession({ ...session, upstream_target_version: 1 }).upstream_target_version, 1);
  assert.throws(() => api.decodeUsageQuerySession({ ...session, upstream_target_version: '1' }));
  const target = { upstream_origin: 'https://relay.example', upstream_endpoint: 'POST /messages', upstream_transport: 'websocket_relay', size_version: 1 };
  for (const decode of [api.decodeUsageQueryDetails, api.decodeUsageQueryExport]) {
    const row = { ...usageDetail, ...target };
    assert.deepEqual(decode(usageDetailsResponse(row)).items[0].detail, row);
    for (const key of ['upstream_origin', 'upstream_endpoint', 'upstream_transport'])
      assert.throws(() => decode(usageDetailsResponse({ ...row, [key]: 4 })));
  }
});

test('execution observations preserve explicit zero and omit unknown counters', () => {
  assert.equal(api.decodeUsageQuerySession({...session,execution_version:1}).execution_version, 1);
  const execution = {request_kind:'compaction', compaction_mode:'cpa', client_transport:'sse',
    summary_model:'summary-model', planning_requests:0, inference_requests:1};
  const page = usageDetailsResponse({...usageDetail,execution});
  for (const decode of [api.decodeUsageQueryDetails,api.decodeUsageQueryExport]) {
    assert.deepEqual(decode(page).items[0].detail.execution,execution);
    assert.equal(decode(usageDetailsResponse(usageDetail)).items[0].detail.execution,undefined);
    for(const bad of [{planning_requests:null},{inference_requests:-1},{client_transport:'guess'},{compaction_mode:'native'}])
      assert.throws(()=>decode(usageDetailsResponse({...usageDetail,execution:{...execution,...bad}})));
  }
  const summary = {...session,classified:1,totals:metrics,groups:{},compaction:{metrics,failures:{}}};
  assert.equal(api.decodeUsageQuerySummary(summary).compaction.metrics.requests,1);
  assert.throws(()=>api.decodeUsageQuerySummary({...summary,classified:0}));
});

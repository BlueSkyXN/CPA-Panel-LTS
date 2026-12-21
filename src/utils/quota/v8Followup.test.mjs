import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const oldWindow = globalThis.window;
globalThis.window = new EventTarget();
const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const load = (path) => vite.ssrLoadModule(`/src/${path}`);
const { useQuotaStore, captureQuotaCacheGeneration, commitIfQuotaCacheCurrent } =
  await load('stores/useQuotaStore.ts');
const { normalizeAuthFilesResponse, authFilesApi } = await load('services/api/authFiles.ts');
const { normalizeAuthFileCooldowns } = await load('services/api/authFileCooldowns.ts');
const { cooldownRemainingSeconds } = await load('features/authFiles/cooldowns.ts');
const { AuthFileCooldownSection } = await load(
  'features/authFiles/components/AuthFileCooldownSection.tsx'
);
const { createSharedClock } = await load('utils/time/sharedClock.ts');
const { createProbeRequestGuard } = await load('features/providers/probeRequests.ts');
const {
  parseCodexSubscriptionActiveUntil,
  fetchCodexSubscriptionActiveUntil,
  normalizeCodexAccountCredits,
} = await load('lts/codexQuota/account.ts');
const { CODEX_CONFIG } = await load('lts/codexQuota/config.ts');
const { resolveCodexChatgptAccountId } = await load('utils/quota/resolvers.ts');
const { apiCallApi } = await load('services/api/apiCall.ts');
const { apiClient } = await load('services/api/client.ts');
const oldRequest = apiCallApi.request;
const oldPatch = apiClient.patch;
test.after(async () => {
  apiCallApi.request = oldRequest;
  apiClient.patch = oldPatch;
  globalThis.window = oldWindow;
  await vite.close();
});

test('per-file invalidation fences replaced credentials but preserves unrelated quota including LTS Gemini', () => {
  useQuotaStore.getState().clearQuotaCache();
  const state = useQuotaStore.getState();
  state.setGeminiCliQuota({ a: { status: 'success' }, b: { status: 'success' } });
  const a = captureQuotaCacheGeneration('a'),
    b = captureQuotaCacheGeneration('b'),
    batch = captureQuotaCacheGeneration();
  state.clearQuotaCache(['a']);
  assert.equal(useQuotaStore.getState().geminiCliQuota.a, undefined);
  assert.equal(useQuotaStore.getState().geminiCliQuota.b.status, 'success');
  assert.equal(
    commitIfQuotaCacheCurrent(a, () => assert.fail()),
    false
  );
  assert.equal(
    commitIfQuotaCacheCurrent(b, () => {}),
    true
  );
  assert.equal(
    commitIfQuotaCacheCurrent(batch, () => {}, 'b'),
    true
  );
  assert.equal(
    commitIfQuotaCacheCurrent(batch, () => assert.fail(), 'a'),
    false
  );
  state.clearQuotaCache();
  assert.equal(
    commitIfQuotaCacheCurrent(b, () => assert.fail()),
    false
  );
});

const record = {
  scope: 'model',
  model_key: '<synthetic>',
  reason: 'quota',
  retry_at: '2026-10-03T10:00:32Z',
  remaining_seconds: 32,
  http_status: 429,
};
test('cooldown snapshots distinguish absent, unknown, empty and malformed; duplicate merge is atomic', () => {
  assert.equal(normalizeAuthFileCooldowns(undefined, undefined, 1000), undefined);
  for (const bad of [
    null,
    {},
    [null],
    [{ ...record, scope: 'future' }],
    [{ ...record, remaining_seconds: -1 }],
  ])
    assert.equal(normalizeAuthFileCooldowns(bad, undefined, 1000).records, null);
  for (const cooldowns of [[], null]) {
    const value = normalizeAuthFilesResponse(
      {
        files: [
          { name: 'a', source: 'file', cooldowns },
          { name: 'a', source: 'memory', cooldowns: [record] },
        ],
      },
      1000
    );
    assert.deepEqual(value.files[0].cooldownSnapshot.records, cooldowns);
  }
  const snapshot = normalizeAuthFileCooldowns([record], undefined, 1000);
  assert.equal(cooldownRemainingSeconds(snapshot.records[0], 1000, 500), 32);
  assert.equal(cooldownRemainingSeconds(snapshot.records[0], 1000, 35000), 0);
  assert.equal(renderToStaticMarkup(createElement(AuthFileCooldownSection)), '');
  const markup = renderToStaticMarkup(createElement(AuthFileCooldownSection, { snapshot }));
  assert.ok(markup.includes('<details') && markup.includes('&lt;synthetic&gt;'));
});

test('cooldown clock uses one timer and releases it after last subscriber', () => {
  let now = 1,
    starts = 0,
    stops = 0,
    tick;
  const clock = createSharedClock({
    now: () => now,
    setTimer: (callback) => {
      tick = callback;
      starts++;
      return 1;
    },
    clearTimer: () => stops++,
  });
  const a = clock.subscribe(() => {}),
    b = clock.subscribe(() => {});
  now = 3;
  assert.equal(clock.getSnapshot(), 1);
  tick();
  assert.equal(clock.getSnapshot(), 3);
  assert.equal(starts, 1);
  a();
  assert.equal(stops, 0);
  b();
  assert.equal(stops, 1);
});

test('probe ownership rejects same-slot late results, form resets and connection switches', () => {
  const guard = createProbeRequestGuard();
  let current = true;
  const old = guard.start('a', () => current),
    other = guard.start('b', () => current);
  guard.start('a', () => current);
  assert.equal(old.current(), false);
  assert.equal(other.current(), true);
  current = false;
  assert.equal(other.current(), false);
  guard.invalidate();
  assert.equal(other.ownsSession(), false);
});

test('Codex renewal parsing and credit balances reject malformed values without synthesizing zero', async () => {
  for (const value of [null, false, '', 0, -1, 'not-a-date'])
    assert.equal(parseCodexSubscriptionActiveUntil({ active_until: value }), null);
  assert.equal(
    parseCodexSubscriptionActiveUntil({ activeUntil: '2026-12-01T00:00:00Z' }),
    '2026-12-01T00:00:00Z'
  );
  assert.deepEqual(normalizeCodexAccountCredits({ balance: '42.500', unlimited: true }), {
    balance: '42.500',
    unlimited: true,
  });
  assert.equal(normalizeCodexAccountCredits({ balance: 0 }).balance, '0');
  for (const balance of [-1, NaN, false, 'Infinity', ''])
    assert.equal(normalizeCodexAccountCredits({ balance }).balance, null);
  assert.equal(
    resolveCodexChatgptAccountId({
      name: 'a',
      metadata: { chatgpt_account_id: 'synthetic-account' },
    }),
    'synthetic-account'
  );
  let calls = 0;
  apiCallApi.request = async (request) => {
    calls++;
    assert.equal(request.method, 'GET');
    assert.ok(request.url.endsWith('account_id=a%2Fb'));
    return { statusCode: 200, body: { active_until: 1234567890 } };
  };
  assert.equal(await fetchCodexSubscriptionActiveUntil('synthetic', null, {}), null);
  assert.equal(calls, 0);
  assert.equal(await fetchCodexSubscriptionActiveUntil('synthetic', 'a/b', {}), 1234567890);
  apiCallApi.request = async () => {
    throw new Error('optional unavailable');
  };
  assert.equal(await fetchCodexSubscriptionActiveUntil('synthetic', 'a/b', {}), null);
  const state = CODEX_CONFIG.buildSuccessState({
    windows: [],
    creditBalance: '42',
    creditsUnlimited: true,
  });
  const html = renderToStaticMarkup(
    CODEX_CONFIG.renderQuotaItems(state, (key) => key, { styles: {}, QuotaProgressBar: () => null })
  );
  assert.ok(html.includes('codex_quota.credit_unlimited'));
});

test('auth status sends stable auth index only when provided', async () => {
  const calls = [];
  apiClient.patch = async (...args) => {
    calls.push(args);
  };
  await authFilesApi.setStatus('synthetic.json', false, 'index-one');
  await authFilesApi.setStatus('synthetic.json', true);
  assert.deepEqual(calls[0], [
    '/credentials/status',
    { name: 'synthetic.json', disabled: false, auth_index: 'index-one' },
  ]);
  assert.deepEqual(calls[1][1], { name: 'synthetic.json', disabled: true });
});


test('all LTS locale overlays use the current Codex Pro labels', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const locale of ['en', 'zh-CN', 'zh-TW', 'ru']) {
    const messages = JSON.parse(await readFile(new URL(`../../lts/i18n/${locale}.lts.json`, import.meta.url), 'utf8'));
    assert.equal(messages.codex_quota.plan_pro, 'Pro 200');
    assert.equal(messages.codex_quota.plan_prolite, 'Pro 100');
  }
});

test('plugin quota prefers authoritative plugin ID, preserves built-in cards, and rejects unknown capability', async () => {
  const { fetchPluginQuota, normalizePluginQuotaSummary } = await load('services/api/pluginQuota.ts');
  const { isPluginQuotaFile } = await load('utils/quota/validators.ts');
  const { useAuthStore } = await load('stores/useAuthStore.ts');
  const { pluginsApi } = await load('services/api/plugins.ts');
  const beforeAuth=useAuthStore.getState(), beforePost=apiClient.post, beforeList=pluginsApi.list;
  const file = normalizeAuthFilesResponse({files:[{name:'custom.json',type:'custom',auth_index:'synthetic-index',supports_quota:true,quota_provider:'custom',quota_plugin_id:'host-selected'}]}).files[0];
  assert.equal(file.quotaPluginId,'host-selected');
  assert.equal(isPluginQuotaFile(file),true);
  assert.equal(isPluginQuotaFile({...file,type:'codex'}),false);
  assert.deepEqual(normalizePluginQuotaSummary([null,{key:'bad',label:'Bad',value:Infinity},{key:'balance',label:'Balance',value:1.25,format:'currency',currency:'USD'}]),[{key:'balance',label:'Balance',value:1.25,unit:undefined,format:'currency',currency:'USD'}]);
  let calls=0;
  try {
    useAuthStore.setState({pluginSupportKnown:false,supportsPlugin:false});
    apiClient.post=async (path,data)=>{calls++; assert.equal(path,'/plugins/host-selected/quota'); assert.deepEqual(data,{auth_index:'synthetic-index'});return {groups:[],summary:[{key:'n',label:'N',value:2}]};};
    pluginsApi.list=async()=>{assert.fail('authoritative ID must not use a heuristic');};
    await assert.rejects(fetchPluginQuota(file,(key)=>key));assert.equal(calls,0);
    useAuthStore.setState({pluginSupportKnown:true,supportsPlugin:true});
    assert.equal((await fetchPluginQuota(file,(key)=>key)).summary[0].value,2);assert.equal(calls,1);
    useQuotaStore.getState().setPluginQuota({'custom.json':{status:'success',groups:[],summary:[],subscription:null}});
    useQuotaStore.getState().clearQuotaCache(['custom.json']);
    assert.equal(useQuotaStore.getState().pluginQuota['custom.json'],undefined);
  } finally { apiClient.post=beforePost;pluginsApi.list=beforeList;useAuthStore.setState({pluginSupportKnown:beforeAuth.pluginSupportKnown,supportsPlugin:beforeAuth.supportsPlugin}); }
});

test('Codex reset requires an explicit confirmed code and never clears unrelated cooldowns through a second reset', async () => {
  const beforeRequest=apiCallApi.request;
  const beforePost=apiClient.post;
  try {
    apiClient.post=async()=>assert.fail('LTS Core owns quota-only cooldown cleanup');
    for (const code of ['no_credit','nothing_to_reset',undefined]) {
      let calls=0;
      apiCallApi.request=async()=>{calls++;return {statusCode:200,body:{code}};};
      await assert.rejects(CODEX_CONFIG.resetQuota({name:'codex.json',authIndex:'synthetic-index'},(key)=>key),/reset_not_confirmed/);
      assert.equal(calls,1);
    }
    let calls=0;
    apiCallApi.request=async (request)=>{
      calls++;
      if (request.method === 'POST') return {statusCode:200,body:{code:'reset'}};
      throw new Error('readback fixture unavailable');
    };
    await assert.rejects(CODEX_CONFIG.resetQuota({name:'codex.json',authIndex:'synthetic-index'},(key)=>key));
    assert.ok(calls>1,'confirmed reset must continue to quota readback');
  } finally {apiCallApi.request=beforeRequest;apiClient.post=beforePost;}
});

test('PAT quotas use the host capability, preserve small balances and localize package and failure labels', async () => {
  const { PLUGIN_CONFIG } = await load('components/quota/pluginQuota.tsx');
  const { pluginQuotaProvider } = await load('utils/quota/validators.ts');
  const { resolveQuotaErrorMessage } = await load('features/authFiles/constants.ts');
  const { buildAntigravityQuotaGroups } = await load('utils/quota/builders.ts');
  const { default: i18n } = await load('i18n/index.ts');
  for (const provider of ['codebuddy', 'qoder', 'custom-provider']) {
    const file = { name: 'synthetic.json', type: provider, quotaPluginId: 'renamed-instance' };
    assert.equal(PLUGIN_CONFIG.filterFn(file), false);
    assert.equal(PLUGIN_CONFIG.filterFn({ ...file, supports_quota: true }), true);
    assert.equal(PLUGIN_CONFIG.filterFn({ ...file, supportsQuota: true, disabled: true }), false);
    assert.equal(pluginQuotaProvider(file), provider);
  }
  const groups = buildAntigravityQuotaGroups({ groups: [{
    displayName: 'CodeBuddy', buckets: [
      { window: 'package-1', remainingFraction: 0.73125, description: 'enterprise' },
      { window: 'package-2', remainingFraction: 0, description: 'Bonus' },
    ],
  }] });
  for (const language of ['en', 'zh-CN', 'zh-TW', 'ru']) {
    const t = i18n.getFixedT(language);
    const markup = renderToStaticMarkup(PLUGIN_CONFIG.renderQuotaItems({
      groups, subscription: null,
      summary: [{ key: 'pat_remaining', label: 'fallback', value: 73.125, unit: 'credits' }],
    }, t, { styles: {}, QuotaProgressBar: () => null }));
    assert.match(markup, /73[.,]125/);
    assert.ok(markup.includes(t('pat_accounts.remaining')));
    assert.ok(markup.includes(t('pat_accounts.package_names.enterprise')));
    assert.ok(markup.includes('aria-label="Bonus"'));
    assert.ok(!markup.includes('>enterprise<'));
    for (const status of ['no_active_packages', 'no_personal_resources', 'partial', 'auth_rejected', 'rate_limited']) {
      const message = resolveQuotaErrorMessage(t, 502, 'failed to fetch quota: CodeBuddy quota: ' + status);
      assert.equal(message, t('pat_accounts.status.' + status));
      assert.ok(!message.includes('pat_accounts.'));
    }
    assert.equal(resolveQuotaErrorMessage(t, 502, 'unknown error'), 'unknown error');
  }
});

test('Copilot quota retains zero, reset dates, and unlimited descriptions in the plugin card', async () => {
  const { PLUGIN_CONFIG } = await load('components/quota/pluginQuota.tsx');
  const { default: i18n } = await load('i18n/index.ts');
  const t = i18n.getFixedT('en');
  const { useAuthStore } = await load('stores/useAuthStore.ts');
  const beforeAuth = useAuthStore.getState();
  const beforePost = apiClient.post;
  const file = normalizeAuthFilesResponse({ files: [{
    name: 'copilot-synthetic.json', type: 'copilot', auth_index: 'synthetic-copilot',
    supports_quota: true, quota_provider: 'copilot', quota_plugin_id: 'cpa-provider-copilot',
  }] }).files[0];
  assert.equal(PLUGIN_CONFIG.filterFn(file), true);
  assert.equal(PLUGIN_CONFIG.filterFn({ ...file, disabled: true }), false);
  try {
    useAuthStore.setState({ pluginSupportKnown: true, supportsPlugin: true });
    apiClient.post = async (path, body) => {
      assert.equal(path, '/plugins/cpa-provider-copilot/quota');
      assert.deepEqual(body, { auth_index: 'synthetic-copilot' });
      return {
        subscription: { plan: 'business' },
        summary: [{ key: 'chat_remaining', label: 'Chat remaining', value: 0, unit: 'requests' }],
        groups: [{ displayName: 'Copilot usage', buckets: [
          { window: 'chat', remainingFraction: 0, resetTime: '2030-01-01', description: 'Chat: 0 / 300' },
          { window: 'completions', remainingFraction: 1, resetTime: '2030-01-01', description: 'Completions: unlimited' },
        ] }],
      };
    };
    const data = await PLUGIN_CONFIG.fetchQuota(file, (key) => key);
    assert.equal(data.summary[0].value, 0);
    assert.equal(data.subscription.plan, 'business');
    const chat = data.groups[0].buckets.find((bucket) => bucket.window === 'chat');
    assert.equal(chat.remainingFraction, 0);
    assert.equal(chat.resetTime, '2030-01-01');
    const markup = renderToStaticMarkup(PLUGIN_CONFIG.renderQuotaItems(data, t, {
      styles: {}, QuotaProgressBar: ({ percent }) => createElement('meter', { value: percent, max: 100 }),
    }));
    assert.ok(markup.includes('0 / 300'));
    assert.ok(markup.includes('aria-valuenow="0"'));
    assert.ok(markup.includes(t('plugin_quota.unlimited')));
    assert.ok(!markup.includes('aria-valuenow="100"'), 'unlimited is shown without a percentage meter');
    assert.equal((markup.match(/<time /g) || []).length, 1, 'identical reset instants share one footer');
    assert.ok(markup.includes('dateTime="2030-01-01T00:00:00.000Z"'));
    assert.ok(!markup.includes('copilot-usage-completions'));
  } finally {
    apiClient.post = beforePost;
    useAuthStore.setState({ pluginSupportKnown: beforeAuth.pluginSupportKnown, supportsPlugin: beforeAuth.supportsPlugin });
  }
});

test('plugin quota keeps unknown descriptions and per-bucket resets, and does not infer unlimited from 100%', async () => {
  const { PLUGIN_CONFIG } = await load('components/quota/pluginQuota.tsx');
  const { buildAntigravityQuotaGroups } = await load('utils/quota/builders.ts');
  const { default: i18n } = await load('i18n/index.ts');
  const t = i18n.getFixedT('en');
  const groups = buildAntigravityQuotaGroups({ groups: [
    { displayName: 'Copilot usage', buckets: [
      { window: 'chat', remainingFraction: 1 },
      { window: 'future_window', remainingFraction: 0.25, displayName: 'Future quota', description: 'Details from a future provider', resetTime: 'invalid' },
    ] },
    { displayName: 'Custom provider', buckets: [
      { window: 'first', remainingFraction: 0.5, displayName: 'First allowance', description: 'Provider-defined detail', resetTime: '2030-02-01T00:00:00Z' },
      { window: 'second', remainingFraction: 0, displayName: 'Second allowance', resetTime: '2030-02-02T00:00:00Z' },
    ] },
  ] });
  const markup = renderToStaticMarkup(PLUGIN_CONFIG.renderQuotaItems({ groups, subscription: null, summary: [] }, t, {
    styles: {}, QuotaProgressBar: () => null,
  }));
  assert.ok(markup.includes('aria-valuenow="100"'));
  assert.ok(!markup.includes(t('plugin_quota.unlimited')));
  for (const text of ['Future quota', 'Details from a future provider', 'Custom provider', 'First allowance', 'Provider-defined detail', 'Second allowance']) {
    assert.ok(markup.includes(text));
  }
  assert.equal((markup.match(/<time /g) || []).length, 2);
  assert.ok(!markup.includes('Invalid Date'));
});

test('plugin quota uses descriptions as labels for Core SDK buckets without display names', async () => {
  const { PLUGIN_CONFIG } = await load('components/quota/pluginQuota.tsx');
  const { buildAntigravityQuotaGroups } = await load('utils/quota/builders.ts');
  const { default: i18n } = await load('i18n/index.ts');
  const groups = buildAntigravityQuotaGroups({ groups: [
    { displayName: 'Custom quota', buckets: [
      { window: 'daily', remainingFraction: 0.5, description: 'Daily request allowance' },
      { window: 'weekly', remainingFraction: 0.75, description: 'Weekly request allowance' },
      { window: 'legacy', remainingFraction: 0 },
    ] },
    { displayName: 'Copilot usage', buckets: [
      { window: 'future_window', remainingFraction: 0.25, description: 'Future request allowance' },
    ] },
  ] });
  const markup = renderToStaticMarkup(PLUGIN_CONFIG.renderQuotaItems({ groups, subscription: null, summary: [] }, i18n.getFixedT('en'), {
    styles: {}, QuotaProgressBar: () => null,
  }));
  for (const label of ['Daily request allowance', 'Weekly request allowance', 'Future request allowance']) {
    assert.ok(markup.includes(`aria-label="${label}"`), `meter must use the readable label: ${label}`);
    assert.equal(markup.split(`>${label}<`).length - 1, 1, 'the visible label must not be repeated as a description');
  }
  for (const id of ['custom-quota-daily', 'custom-quota-weekly', 'copilot-usage-future_window']) {
    assert.ok(!markup.includes(id), `generated ID must not replace an available description: ${id}`);
  }
  assert.ok(markup.includes('aria-label="custom-quota-legacy"'), 'buckets without a description retain their fallback label');
});

test('Ollama quota keeps balances without usage and shows small dollar amounts and localized limits', async () => {
  const { PLUGIN_CONFIG } = await load('components/quota/pluginQuota.tsx');
  const { buildAntigravityQuotaGroups } = await load('utils/quota/builders.ts');
  const { default: i18n } = await load('i18n/index.ts');
  const t = i18n.getFixedT('zh-CN');
  const groups = buildAntigravityQuotaGroups({ groups: [{ displayName: 'Ollama Cloud', buckets: [
    { window: 'Session', description: 'Session', remainingFraction: 0, resetTime: '2030-01-02T00:00:00Z' },
  ] }] });
  const balance = {key: 'ollama_purchased_balance', label: 'Purchased balance', value: 0, format: 'currency', currency: 'USD'};
  const render = (summary) => renderToStaticMarkup(PLUGIN_CONFIG.renderQuotaItems(
    {groups, summary, subscription: null}, t, { styles: {}, QuotaProgressBar: () => null }));
  const partial = render([balance]);
  assert.ok(partial.includes(t('plugin_quota.ollama.usage_unavailable')));
  assert.ok(partial.includes(t('plugin_quota.ollama.purchased_balance')));
  assert.ok(partial.includes(t('plugin_quota.ollama.session')));
  assert.ok(!partial.includes('>Session<'));
  assert.ok(partial.includes('aria-valuenow="0"'));
  const complete = render([balance, {key: 'ollama_requests_7d', label: 'Requests', value: 0},
    {key: 'ollama_usage_usd_7d', label: 'Usage', value: 0.0001234, format: 'currency', currency: 'USD'}]);
  assert.ok(complete.includes('0.0001234'));
  assert.ok(!complete.includes(t('plugin_quota.ollama.usage_unavailable')));
  const withPlan = render([
    balance,
    { ...balance, key: 'ollama_included_balance', value: 12.5 },
    { ...balance, key: 'ollama_included_allowance', value: 30 },
    { key: 'ollama_requests_7d', label: 'Requests', value: 42 },
    { key: 'ollama_input_tokens_7d', label: 'Input', value: 123 },
  ]);
  const [visible, disclosure] = withPlan.split('<details');
  assert.ok(visible.includes(t('plugin_quota.ollama.included_balance')));
  assert.ok(visible.includes('role="meter"'));
  assert.ok(!visible.includes('Ollama Cloud'));
  assert.doesNotMatch(disclosure.split('>')[0], /\bopen\b/);
  assert.ok(disclosure.includes(t('plugin_quota.ollama.details')));
  for (const key of ['included_allowance', 'purchased_balance', 'requests_7d', 'input_tokens_7d']) {
    const label = t(`plugin_quota.ollama.${key}`);
    assert.ok(!visible.includes(label));
    assert.ok(disclosure.includes(label));
  }
});

test('Google AI Ultra parses proto3 zero quotas, normalizes client version, and keeps built-in quota priority', async () => {
  const { parseGoogleUltraGroup } = await load('components/quota/additionalQuota.tsx');
  const { normalizeConfigResponse } = await load('services/api/transformers.ts');
  const { isPluginQuotaFile } = await load('utils/quota/validators.ts');
  const reset = '2030-01-02T00:00:00Z';
  const group = parseGoogleUltraGroup({
    remainingPercentage: 75.5, resetTime: reset,
    quotaItems: [{ type: 'REQUESTS_PER_DAY', remainingPercentage: 1 }],
  });
  assert.equal(group.id, 'google-ultra');
  assert.deepEqual(group.buckets, [{
    id: 'monthly', label: 'google_ultra_quota.monthly', remainingFraction: 0.755, resetTime: reset,
  }]);
  assert.equal(parseGoogleUltraGroup({ resetTime: reset }).buckets[0].remainingFraction, 0);
  assert.equal(parseGoogleUltraGroup({ remainingPercentage: 0 }).buckets[0].remainingFraction, 0);
  assert.equal(parseGoogleUltraGroup({ remainingPercentage: 100 }).buckets[0].remainingFraction, 1);
  const snake = parseGoogleUltraGroup({
    remaining_percentage: 5, reset_time: '2030-01-02T00:00:00.123456789+08:00',
  });
  assert.equal(snake.buckets[0].remainingFraction, 0.05);
  assert.equal(snake.buckets[0].resetTime, '2030-01-02T00:00:00.123+08:00');
  for (const invalid of [
    null, [], {}, { quotaItems: [{ remainingPercentage: 90 }] }, { resetTime: ' ' },
    { resetTime: 'tomorrow' }, { resetTime: '2030-02-31T00:00:00Z' },
    { resetTime: '2030-01-02T24:00:00Z' }, { resetTime: '2030-01-02T00:00:00' },
    { reset_time: 42 }, { remainingPercentage: 5, resetTime: 'bad' },
    ...[101, -1, '50', true, NaN, Infinity].map(remainingPercentage => ({ remainingPercentage, resetTime: reset })),
  ]) assert.equal(parseGoogleUltraGroup(invalid), null);

  const normalized = normalizeConfigResponse({
    oauth: {
      providers: {
        'google-ultra': {
          'client-id': 'cid',
          'client-secret': 'csec',
          'client-version': 2.1,
        },
      },
    },
  });
  assert.equal(normalized.googleUltraClientVersion, '2.1');
  assert.equal(normalized.googleUltraMissingField, undefined);

  const incomplete = normalizeConfigResponse({
    oauth: { providers: { 'google-ultra': { 'client-id': 'cid', 'client-version': 'app/1.0' } } },
  });
  assert.equal(incomplete.googleUltraClientVersion, 'app/1.0');
  assert.equal(incomplete.googleUltraMissingField, 'googleUltraClientSecret');

  assert.equal(isPluginQuotaFile({ name: 'gu.json', type: 'google-ultra', supportsQuota: true }), false);
});

test('Google AI Ultra makes one managed request per credential and rejects stale results', async () => {
  const { GOOGLE_ULTRA_CONFIG: config } = await load('components/quota/additionalQuota.tsx');
  const { useConfigStore } = await load('stores/useConfigStore.ts');
  const file = { name: 'ultra.json', type: 'google-ultra', auth_index: 'ultra-fixture' };
  const t = (key) => key;
  const previous = useConfigStore.getState().fetchConfig;
  const beforeRequest = apiCallApi.request;
  const beforeDefinitions = authFilesApi.getModelDefinitions;
  const beforeRevision = apiClient.getConnectionRevision;
  const calls = [];
  const version = 'fixture/1.0';
  const fetchConfig = async () => ({ googleUltraClientVersion: version });
  try {
    useConfigStore.setState({ fetchConfig });
    authFilesApi.getModelDefinitions = async () => assert.fail('monthly quota needs no model catalog');
    apiCallApi.request = async (payload) => {
      calls.push(payload);
      return { statusCode: 200, body: { remainingPercentage: 40.25 } };
    };
    await assert.rejects(config.fetchQuota({ ...file, auth_index: '' }, t), /missing_auth_index/);
    const data = await config.fetchQuota(file, t);
    assert.deepEqual(calls, [{
      method: 'GET', authIndex: file.auth_index,
      url: 'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota',
      header: {
        Authorization: 'Bearer $TOKEN$', Accept: 'application/json',
        'User-Agent': version, 'x-goog-api-client': version,
      },
    }]);
    assert.equal(data.groups.length, 1);
    assert.equal(data.groups[0].buckets[0].remainingFraction, 0.4025);
    const { default: i18n } = await load('i18n/index.ts');
    for (const lang of ['en', 'zh-CN', 'zh-TW', 'ru']) {
      const tr = i18n.getFixedT(lang);
      const label = i18n.getResource(lang, 'translation', 'google_ultra_quota.monthly');
      assert.ok(label, lang);
      const html = renderToStaticMarkup(config.renderQuotaItems(config.buildSuccessState(data), tr, {
        styles: {}, QuotaProgressBar: () => null,
      }));
      assert.ok(html.includes(label));
      assert.ok(html.includes('40.25'));
    }
    useConfigStore.setState({ fetchConfig: async () => ({}) });
    await assert.rejects(config.fetchQuota(file, t), /google_ultra_config_required/);
    useConfigStore.setState({ fetchConfig: async () => {
      useQuotaStore.getState().clearQuotaCache([file.name]);
      return fetchConfig();
    } });
    await assert.rejects(config.fetchQuota(file, t), /unknown_error/);
    assert.equal(calls.length, 1);
    useConfigStore.setState({ fetchConfig });
    apiCallApi.request = async () => ({ statusCode: 429, body: { message: 'quota' } });
    await assert.rejects(config.fetchQuota(file, t), /429.*quota/);
    apiCallApi.request = async () => ({ statusCode: 200, body: {} });
    await assert.rejects(config.fetchQuota(file, t), /empty_data/);
    let revision = 1;
    apiClient.getConnectionRevision = () => revision;
    for (const invalidate of [
      () => useQuotaStore.getState().clearQuotaCache([file.name]),
      () => { revision++; },
    ]) {
      apiCallApi.request = async () => {
        invalidate();
        return { statusCode: 200, body: { remainingPercentage: 30 } };
      };
      await assert.rejects(config.fetchQuota(file, t), /unknown_error/);
    }
  } finally {
    apiClient.getConnectionRevision = beforeRevision;
    apiCallApi.request = beforeRequest;
    authFilesApi.getModelDefinitions = beforeDefinitions;
    useConfigStore.setState({ fetchConfig: previous });
  }
});

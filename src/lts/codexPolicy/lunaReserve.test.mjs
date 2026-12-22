import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import { createServer } from 'vite';

const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
test.after(() => vite.close());
const { useVisualConfig } = await vite.ssrLoadModule('/src/hooks/useVisualConfig.ts');
const { codexReserveSnapshot, codexReserveStatus } = await vite.ssrLoadModule('/src/lts/codexQuota/reserve.ts');
const { CODEX_CONFIG } = await vite.ssrLoadModule('/src/lts/codexQuota/config.ts');
const { apiCallApi } = await vite.ssrLoadModule('/src/services/api/apiCall.ts');

function editYaml(source, patch, target = source) {
  let result;
  function Harness() {
    const config = useVisualConfig();
    const [phase, setPhase] = useState(0);
    if (phase === 0) { config.loadVisualValuesFromYaml(source); setPhase(1); }
    else if (phase === 1) { config.setVisualValues(patch); setPhase(2); }
    else { result = { yaml: config.applyVisualChangesToYaml(target), values: config.visualValues }; }
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return result;
}

const options = {
  codexRateLimitContinuityEnabled: true,
  codexLunaReserveEnabled: true,
  codexLunaReserveAutoFallback: true,
};

test('Reserve is opt-in and edits keep legacy continuity settings and unknown fields', () => {
  const source = [
    'upstream:',
    '  codex:',
    '    rate-limit-continuity:',
    '      established-success-threshold: 3 # retained',
    '      established-session-ttl-seconds: 1800',
    '    luna-reserve:',
    '      future-setting: keep',
    '    model-fallback: { enabled: false }',
    '',
  ].join('\n');
  const defaults = editYaml(source, {});
  for (const key of Object.keys(options)) assert.equal(defaults.values[key], false);
  assert.ok(!defaults.yaml.includes('auto-fallback'));
  const { yaml } = editYaml(source, options);
  const config = parse(yaml).upstream.codex;
  assert.deepEqual(config['luna-reserve'], { enabled: true, 'auto-fallback': true, 'future-setting': 'keep' });
  assert.deepEqual(config['rate-limit-continuity'], {
    enabled: true, 'established-success-threshold': 3, 'established-session-ttl-seconds': 1800,
  });
  assert.equal(config['model-fallback'].enabled, false);
  assert.ok(yaml.includes('# retained'));
  const saved = editYaml(yaml, {});
  for (const key of Object.keys(options)) assert.equal(saved.values[key], true);
  const off = editYaml(saved.yaml, { codexLunaReserveEnabled: false });
  assert.equal(parse(off.yaml).upstream.codex['luna-reserve'].enabled, false);
  assert.equal(parse(off.yaml).upstream.codex['luna-reserve']['auto-fallback'], true);
});

test('only write edited flags, without overwriting foreign configuration', () => {
  const { yaml } = editYaml('debug: false\n', { codexLunaReserveEnabled: true });
  assert.deepEqual(parse(yaml).upstream.codex['luna-reserve'], { enabled: true });
  for (const parent of ['luna-reserve', 'rate-limit-continuity']) {
    const source = 'upstream:\n  codex:\n    ' + parent + ': [future]\n';
    assert.throws(() => editYaml(source, options), (error) => error.code === 'visual_apply_failed');
  }
});

test('quota display distinguishes the ordinary meter, Reserve meter and an unconfirmed offer', () => {
  const payload = {
    account_id: 'synthetic-a',
    user_id: 'synthetic-user',
    plan_type: 'plus',
    rate_limit: { allowed: false },
    rate_limit_upsell: { banner_type: 'luna_reserve' },
    additional_rate_limits: [{
      limit_name: 'gpt-reserve', metered_feature: 'base_model_inference',
      rate_limit: { allowed: true, limit_reached: false },
    }],
  };
  assert.equal(codexReserveStatus({}), null);
  assert.equal(codexReserveStatus(payload), 'available');
  assert.equal(codexReserveStatus({ ...payload, rate_limit_upsell: undefined }), 'unknown');
  assert.equal(codexReserveStatus({ ...payload, additional_rate_limits: [] }), 'unknown');
  assert.equal(codexReserveStatus({ ...payload, rate_limit: { allowed: true } }), 'standby');
  payload.additional_rate_limits[0].rate_limit.limit_reached = true;
  assert.equal(codexReserveStatus(payload), 'unknown');
  payload.additional_rate_limits[0].rate_limit.allowed = false;
  assert.equal(codexReserveStatus(payload), 'exhausted');
  payload.additional_rate_limits.push(payload.additional_rate_limits[0]);
  assert.equal(codexReserveStatus(payload), 'unknown');
});

const reservePayload = () => ({
  account_id: 'synthetic-a',
  user_id: 'synthetic-user',
  plan_type: 'plus',
  rate_limit: { allowed: false, limit_reached: true },
  rate_limit_upsell: { banner_type: 'luna_reserve' },
  additional_rate_limits: [{
    limit_name: 'gpt-reserve', metered_feature: 'base_model_inference',
    rate_limit: { allowed: true, limit_reached: false },
  }],
});

function mockQuota(t, payload) {
  const requests = [];
  t.mock.method(apiCallApi, 'request', async ({ url, header }) => {
    if (!url.endsWith('/wham/usage')) return { statusCode: 404, body: {} };
    requests.push(header);
    return { statusCode: 200, body: { ...payload, rate_limit_reset_credits: { available_count: 0 } } };
  });
  return async (file) => {
    const data = await CODEX_CONFIG.fetchQuota({ name: 'synthetic.json', auth_index: 'test', ...file }, (key) => key);
    assert.equal(requests.length, 1);
    const headers = requests.pop();
    assert.equal(headers['Chatgpt-Account-Id'], file.chatgpt_account_id);
    assert.ok(!Object.keys(headers).some((name) => name.toLowerCase() === 'x-openai-codex-luna-reserve'));
    return CODEX_CONFIG.buildSuccessState(data);
  };
}

test('Reserve ignores another account’s snapshot when the query identified the credential', async (t) => {
  const data = { ...reservePayload(), account_id: 'synthetic-b' };
  const query = mockQuota(t, data);
  const file = { chatgpt_account_id: 'synthetic-a' };
  const state = await query(file);
  assert.equal(state.reserveStatus, 'unknown');
  assert.doesNotMatch(JSON.stringify(state), /synthetic-[ab]/);
  data.account_id = file.chatgpt_account_id;
  assert.equal((await query(file)).reserveStatus, 'available');
  delete data.account_id;
  data.accountId = 'synthetic-b';
  assert.equal((await query(file)).reserveStatus, 'unknown');
});

test('the plan label may fall back to the file, but Reserve requires an eligible usage response', async (t) => {
  const data = reservePayload();
  delete data.plan_type;
  const query = mockQuota(t, data);
  for (const plan of ['team', 'free', null, 'plus', 'pro_lite']) {
    const state = await query({ chatgpt_account_id: 'synthetic-a', plan_type: plan });
    assert.equal(state.planType, plan);
    assert.equal(state.reserveStatus, 'unknown');
  }
  const file = { chatgpt_account_id: 'synthetic-a', plan_type: 'plus' };
  data.planType = 'team';
  assert.equal((await query(file)).reserveStatus, 'unknown');
  data.planType = 'plus';
  assert.equal((await query({ ...file, plan_type: 'team' })).reserveStatus, 'unknown');
  assert.equal((await query(file)).reserveStatus, 'available');
});

test('Reserve requires both response identities and rejects conflicting credential metadata', async (t) => {
  const data = reservePayload();
  const query = mockQuota(t, data);
  const file = { chatgpt_account_id: 'synthetic-a', plan_type: 'plus' };
  for (const key of ['account_id', 'user_id']) {
    const saved = data[key];
    for (const invalid of [undefined, null, ' ', 12]) {
      data[key] = invalid;
      assert.equal((await query(file)).reserveStatus, 'unknown');
    }
    data[key] = saved;
  }
  assert.equal((await query({ ...file, id_token: { chatgpt_user_id: 'different' } })).reserveStatus, 'unknown');
  assert.equal((await query({ ...file, user_id: 'different' })).reserveStatus, 'unknown');
  assert.equal((await query({ ...file, chatgpt_account_id: undefined })).reserveStatus, 'unknown');
  assert.equal((await query(file)).reserveStatus, 'available');
});

test('non-personal plans are not labelled standby or exhausted', () => {
  for (const plan_type of ['team', 'free', undefined]) {
    const data = { ...reservePayload(), plan_type };
    data.additional_rate_limits[0].rate_limit = { allowed: false, limit_reached: true };
    assert.equal(codexReserveStatus(data), 'unknown');
    data.rate_limit = { allowed: true, limit_reached: false };
    assert.equal(codexReserveStatus(data), 'unknown');
  }
});

test('Reserve rejects malformed ordinary and Reserve windows', () => {
  for (const ordinary of [true, false]) {
    for (const value of ['invalid', 0, false, []]) {
      const data = reservePayload();
      const limit = ordinary ? data.rate_limit : data.additional_rate_limits[0].rate_limit;
      limit.primary_window = value;
      assert.equal(codexReserveStatus(data), 'unknown');
      limit.primary_window = null;
      assert.equal(codexReserveStatus(data), 'available');
    }
  }
});

test('relative resets use the original snapshot time and the earliest ordinary or Reserve window', () => {
  const at = 1_800_000_000_123;
  const data = reservePayload();
  const reserve = data.additional_rate_limits[0].rate_limit;
  reserve.primary_window = { reset_after_seconds: 30 };
  assert.equal(codexReserveSnapshot(data, at).reserveExpiresAt, at + 30_000);
  data.rate_limit.secondaryWindow = { resetAfterSeconds: '9' };
  assert.equal(codexReserveSnapshot(data, at).reserveExpiresAt, at + 9_000);
  data.rate_limit.secondaryWindow.resetAt = at + 60_000;
  assert.equal(codexReserveSnapshot(data, at).reserveExpiresAt, at + 30_000);
  reserve.primary_window.reset_after_seconds = 0;
  assert.equal(codexReserveStatus(data, at), 'expired');
  reserve.primary_window.reset_after_seconds = 12.3456;
  assert.equal(codexReserveSnapshot(data, at).reserveExpiresAt, at + 12_346);
  for (const invalid of [-1, 'bad', Infinity, Number.MAX_SAFE_INTEGER]) {
    reserve.primary_window.reset_after_seconds = invalid;
    assert.equal(codexReserveStatus(data, at), 'unknown');
  }
});

test('Reserve never infers availability or exhaustion from contradictory flags', () => {
  const data = reservePayload();
  assert.equal(codexReserveStatus({ ...data, plan_type: 'team' }), 'unknown');
  for (const plan of ['plus', 'pro', 'pro_lite', 'pro-lite', 'prolite']) {
    assert.equal(codexReserveStatus({ ...data, plan_type: plan }), 'available');
  }
  for (const allowed of [false, true]) {
    assert.equal(codexReserveStatus({ ...data, rate_limit: { allowed, limit_reached: allowed } }), 'unknown');
  }
  const bucket = data.additional_rate_limits[0];
  for (const limit of [
    { allowed: false, limit_reached: false }, { limit_reached: true }, { allowed: true },
    { allowed: true, limit_reached: false, secondary_window: { used_percent: 100 } },
  ]) {
    bucket.rate_limit = limit;
    assert.equal(codexReserveStatus(data), 'unknown');
  }
  assert.equal(codexReserveStatus({ rate_limit: { allowed: false, limit_reached: true } }), null);
});

test('Reserve stops using the snapshot at the first reset across all four windows', () => {
  const now = 1_800_000_000_000;
  for (const ordinary of [true, false]) {
    for (const window of ['primary_window', 'secondary_window']) {
      const data = reservePayload();
      const limit = ordinary ? data.rate_limit : data.additional_rate_limits[0].rate_limit;
      limit[window] = { reset_at: now / 1000 };
      assert.equal(codexReserveStatus(data, now - 1), 'available');
      assert.equal(codexReserveStatus(data, now), 'expired');
      assert.equal(codexReserveStatus(data, now + 1), 'expired');
      data.additional_rate_limits[0].rate_limit.allowed = false;
      data.additional_rate_limits[0].rate_limit.limit_reached = true;
      assert.equal(codexReserveStatus(data, now), 'expired');
    }
  }
});

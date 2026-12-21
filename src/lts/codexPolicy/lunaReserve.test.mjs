import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import { createServer } from 'vite';

const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
test.after(() => vite.close());
const { useVisualConfig } = await vite.ssrLoadModule('/src/hooks/useVisualConfig.ts');
const { codexReserveStatus } = await vite.ssrLoadModule('/src/lts/codexQuota/reserve.ts');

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
  assert.equal(codexReserveStatus(payload), 'exhausted');
  payload.additional_rate_limits.push(payload.additional_rate_limits[0]);
  assert.equal(codexReserveStatus(payload), 'unknown');
});

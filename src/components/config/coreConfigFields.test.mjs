import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import { createServer } from 'vite';

const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const { useVisualConfig } = await vite.ssrLoadModule('/src/hooks/useVisualConfig.ts');
const { CORE_FIELDS, CORE_DEFAULT_VALUES } = await vite.ssrLoadModule(
  '/src/types/coreConfigFields.ts'
);
const { readCoreFields, validateCoreFields } = await vite.ssrLoadModule(
  '/src/utils/coreConfigValues.ts'
);
const { projectConfigForVisual } = await vite.ssrLoadModule('/src/utils/v8VisualProjection.ts');
const { inspectConfigSource, findConfigKey } = await vite.ssrLoadModule(
  '/src/components/config/configSourceNavigation.ts'
);
test.after(() => vite.close());

function apply(source, edit, target = source) {
  let output;
  function Harness() {
    const config = useVisualConfig();
    const [phase, setPhase] = useState(0);
    if (phase === 0) {
      const loaded = config.loadVisualValuesFromYaml(source);
      assert.equal(loaded.ok, true);
      setPhase(1);
    } else if (phase === 1) {
      config.setVisualValues(edit(config.visualValues));
      setPhase(2);
    } else output = config.applyVisualChangesToYaml(target);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return output;
}

test('every Core field survives a typed edit and reload at its canonical YAML path', () => {
  const sample = {
    boolean: 'false',
    integer: '10',
    string: 'example',
    duration: '2s',
    ratio: '0.5',
    port: '0',
    multiline: 'first line\nsecond line',
    list: 'a\nb',
    triggers: 'capacity',
    tools: 'list_threads\nread_thread',
    mappings: JSON.stringify([{ from: 'from-a', targets: 'next-a\nnext-b' }]),
  };
  const values = Object.fromEntries(
    Object.entries(CORE_FIELDS).map(([id, spec]) => [id, spec.choices?.[0] ?? sample[spec.kind]])
  );
  Object.assign(values, {
    claudeHeaderDefaultsMinNativeVersion: '2.1.321',
    routingCooldownStatusCode: '503',
    inFlightStaleAfter: '7s',
    inFlightMaxPartBytes: '262144',
    inFlightMaxPartCount: '64',
    inFlightMaxRevisionBytes: '16777216',
  });
  const saved = apply('config-version: 8\n', () => values);
  const doc = projectConfigForVisual(saved);
  const restored = readCoreFields(doc);
  assert.deepEqual(restored, values);
  for (const spec of Object.values(CORE_FIELDS)) {
    assert.ok(findConfigKey(doc, spec.path)?.exact, spec.path);
  }
  assert.deepEqual(parse(saved).upstream.codex['model-fallback'].mappings, [
    { from: 'from-a', to: ['next-a', 'next-b'] },
  ]);
  assert.equal(parse(saved).server['response-compression'].enabled, false);
  assert.equal(parse(saved).observability.usage['usage-detail-max-records'], 10);
});

test('Claude minimum native version edits the shared floor without changing the outbound baseline', () => {
  const original = 'config-version: 8\nupstream:\n  claude:\n    header-defaults:\n      user-agent: claude-cli/2.1.354 (external, cli)\n      future: keep # untouched\n';
  const field = 'claudeHeaderDefaultsMinNativeVersion';
  const saved = apply(original, (values) => {
    assert.equal(values[field], '');
    return { [field]: '2.1.325' };
  });
  assert.deepEqual(parse(saved).upstream.claude['header-defaults'], {
    'user-agent': 'claude-cli/2.1.354 (external, cli)',
    future: 'keep',
    'min-native-version': '2.1.325',
  });
  const cleared = apply(saved, (values) => {
    assert.equal(values[field], '2.1.325');
    return { [field]: '' };
  });
  assert.deepEqual(parse(cleared), parse(original));
  assert.match(cleared, /future: keep # untouched/);
  const unknown = saved.replace('2.1.325', 'custom-format');
  assert.match(apply(unknown, () => ({ claudeToolSearch: 'true' })), /min-native-version: custom-format/);
  for (const invalid of ['2.1', 'v2.1.321', '2.1.321-beta']) {
    assert.throws(() => apply(original, () => ({ [field]: invalid })));
  }
});

test('editing one key preserves comments, exact integers, unrelated sequences and multi-document tails', () => {
  const source =
    'config-version: 8\nobservability:\n  usage:\n    usage-detail-max-records: 75 # retention\n    future: 9007199254740999\nserver: {trusted-proxies: []}\n---\nother: 2 # unchanged\n';
  const result = apply(source, (values) => {
    assert.equal(values.trustedProxies, '[]');
    assert.equal(values.usageDetailMaxRecords, '75');
    return { usageDetailMaxRecords: '0', requestLog: 'false' };
  });
  assert.match(result, /usage-detail-max-records: 0 # retention/);
  assert.match(result, /request-log: false/);
  assert.match(result, /future: 9007199254740999/);
  assert.match(result, /trusted-proxies: \[\]/);
  assert.ok(result.endsWith('---\nother: 2 # unchanged\n'));
  assert.doesNotMatch(result, /model-fallback|live-media-relay/);
  const inherited = apply(result, () => ({ usageDetailMaxRecords: '' }));
  assert.doesNotMatch(inherited, /usage-detail-max-records/);
});

test('unsupported structures stay read-only, including a concurrent change to a future mapping', () => {
  const initial = 'config-version: 8\nupstream: {codex: {model-fallback: {mappings: []}}}\n';
  const extended = initial.replace('mappings: []', 'mappings: [{from: a, to: [b], future: keep}]');
  const next = apply(extended, (values) => {
    assert.equal(values.codexModelFallbackMappings, null);
    return { codexModelFallbackEnabled: 'true' };
  });
  assert.match(next, /future: keep/);
  assert.throws(() =>
    apply(initial, () => ({ codexModelFallbackMappings: '[{"from":"c","targets":"d"}]' }), extended)
  );
  const aliased =
    'config-version: 8\nshared: &policy {enabled: true}\nserver: {response-compression: *policy}\n';
  assert.throws(() => apply(aliased, () => ({ responseCompressionEnabled: 'false' })));
});

test('visual list edits cannot discard annotations or change values shared by YAML aliases', () => {
  for (const list of [
    '    - 127.0.0.1 # local proxy',
    '    # keep this description\n    - 127.0.0.1',
    '    - &proxy 127.0.0.1\nother: *proxy',
  ]) {
    const source = `config-version: 8\nserver:\n  trusted-proxies:\n${list}\n`;
    const values = readCoreFields(projectConfigForVisual(source));
    assert.equal(values.trustedProxies, null);
    assert.throws(() => apply(source, () => ({ trustedProxies: '192.0.2.1' })));
    const preserved = apply(source, () => ({ responseCompressionEnabled: 'true' }));
    assert.match(preserved, /127\.0\.0\.1/);
    assert.ok(preserved.includes(list.includes('&proxy') ? '*proxy' : list.split('#')[1]));
  }
  const source = 'config-version: 8\nupstream:\n  codex:\n    model-fallback:\n      mappings:\n        - from: a\n          to:\n            - b # preferred\n';
  assert.equal(readCoreFields(projectConfigForVisual(source)).codexModelFallbackMappings, null);
  const anchored = 'config-version: 8\nserver: {response-compression: &policy {enabled: true}}\nother: *policy\n';
  assert.equal(readCoreFields(projectConfigForVisual(anchored)).responseCompressionEnabled, null);
});

test('invalid ranges, durations, cross-field dependencies and fallback rows block edited fields only', () => {
  for (const patch of [
    { routingCooldownStatusCode: '399' },
    { usageDetailMaxRecords: '9007199254740993' },
    { kvStoreSyncInterval: '99ms' },
    { kvStoreTtlRefreshThreshold: '1' },
    { antigravityGzipRequestMinBytes: '-2' },
    { inFlightStaleAfter: '2s' },
    { concurrencyBusyRetryMin: '2s' },
    { inFlightMaxPartCount: '2' },
    { codexDesktopToolOverlayEnabled: 'true' },
    { codexLiveMediaRelayEnabled: 'true', codexLiveMediaRelayUdpPortMin: '1024' },
    {
      codexModelFallbackMappings: JSON.stringify([
        { from: 'a', targets: 'b' },
        { from: 'A', targets: 'c' },
      ]),
    },
  ]) {
    const values = { ...CORE_DEFAULT_VALUES, ...patch };
    assert.deepEqual(validateCoreFields(values, new Set()), {});
    assert.ok(Object.values(validateCoreFields(values, new Set(Object.keys(patch)))).some(Boolean));
    assert.throws(() => apply('config-version: 8\n', () => patch));
  }
});

test('source navigation selects the correct sibling and exposes only coordinates for broken YAML', () => {
  const yaml = 'config-version: 8\nother: {host: a}\nserver:\n  host: b\n';
  const { document } = inspectConfigSource(yaml);
  const { from, to, exact } = findConfigKey(document, 'server.host');
  assert.equal(exact, true);
  assert.equal(yaml.slice(from, to), 'host');
  assert.equal(from, yaml.lastIndexOf('host'));
  assert.equal(findConfigKey(document, 'server.discovery.enabled').exact, false);
  assert.equal(findConfigKey(document, 'oauth.settings'), undefined);
  const { issue } = inspectConfigSource(yaml + 'invalid: [fixture-data\n');
  assert.ok(issue.line >= 5);
  assert.deepEqual(Object.keys(issue).sort(), ['column', 'line', 'offset']);
  const duplicate = inspectConfigSource('server:\n  port: 8317\n  port: 8318\n').issue;
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.line, 3);
  assert.equal(duplicate.column, 3);
});

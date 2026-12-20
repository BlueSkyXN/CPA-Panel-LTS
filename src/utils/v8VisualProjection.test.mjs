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
const { useVisualConfig, getVisualConfigValidationErrors } = await vite.ssrLoadModule(
  '/src/hooks/useVisualConfig.ts'
);
const { DEFAULT_VISUAL_VALUES } = await vite.ssrLoadModule('/src/types/visualConfig.ts');
const { projectConfigForVisual, applyVisualProjection } = await vite.ssrLoadModule('/src/utils/v8VisualProjection.ts');
const { assertConfigListsUnchanged } = await vite.ssrLoadModule('/src/utils/configListConflict.ts');
test.after(() => vite.close());

test('concurrent client/provider list changes cannot be overwritten by a stale draft', () => {
  assert.throws(
    () =>
      assertConfigListsUnchanged(
        'access: {api-keys: [a]}',
        'access: {api-keys: [b]}',
        'access: {api-keys: [a, c]}'
      ),
    /concurrently/
  );
  assert.doesNotThrow(() =>
    assertConfigListsUnchanged(
      'access: {api-keys: [a]}',
      'access: {api-keys: [b]}',
      'access: {api-keys: [b]}'
    )
  );
  assert.doesNotThrow(() =>
    assertConfigListsUnchanged(
      'access: {api-keys: [a]}',
      'access: {api-keys: [a]}\ndebug: true',
      'access: {api-keys: [a, c]}'
    )
  );
});

function apply(source, edit, submit = (config) => config.applyVisualChangesToYaml(source)) {
  let output;
  function Harness() {
    const config = useVisualConfig();
    const [phase, setPhase] = useState(0);
    if (phase === 0) {
      assert.equal(config.loadVisualValuesFromYaml(source).ok, true);
      setPhase(1);
    } else if (phase === 1) {
      config.setVisualValues(edit(config.visualValues));
      setPhase(2);
    } else output = submit(config);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return output;
}

const grouped = `config-version: 8
server: {port: 8317, commercial-mode: false}
access: {api-keys: [synthetic-client]}
api-keys:
  codex:
    - name: preserved
      base-url: https://example.invalid
      keys: [{api-key: synthetic-provider}]
      future-group: {value: keep}
upstream:
  codex:
    client-metadata: {mode: strict, workspace-policy: drop}
    cache-affinity: {strategy: client-aware}
requests:
  payload:
    # keep-rule
    override: [{models: [{name: m}], params: {temperature: 1}, future: keep}]
future-root: keep
`;

test('client keys add/change/clear never replaces provider groups', () => {
  for (const keys of ['new-client', 'first\nsecond', '']) {
    const result = parse(apply(grouped, () => ({ apiKeysText: keys })));
    assert.deepEqual(result['api-keys'], parse(grouped)['api-keys']);
    assert.deepEqual(result.access?.['api-keys'] ?? [], keys ? keys.split('\n') : []);
    assert.equal(result['future-root'], 'keep');
    assert.equal(result.upstream.codex['client-metadata'].mode, 'strict');
  }
});

test('visual read and write uses canonical values, including false and zero', () => {
  const mixed =
    grouped +
    'port: 9999\ncommercial-mode: true\nrequest-retry: 5\nrouting: {retry: {request-retry: 0}}\n';
  const result = parse(
    apply(mixed, (values) => {
      assert.equal(values.port, '8317');
      assert.equal(values.commercialMode, false);
      assert.equal(values.requestRetry, '0');
      return { port: '8318', requestRetry: '2', codexCacheAffinityStrategy: 'stable-id' };
    })
  );
  assert.equal(result.server.port, 8318);
  assert.equal(result.routing.retry['request-retry'], 2);
  assert.equal(result.upstream.codex['cache-affinity'].strategy, 'stable-id');
  assert.equal(result.port, undefined);
  assert.equal(result['request-retry'], undefined);
  assert.deepEqual(result['api-keys'], parse(grouped)['api-keys']);
});

test('v8 payload edits preserve AST comments and unknown fields', () => {
  const output = apply(grouped, (values) => ({
    payloadOverrideRules: values.payloadOverrideRules.map((rule) => ({
      ...rule,
      params: rule.params.map((param) => ({ ...param, value: '2' })),
    })),
  }));
  assert.ok(output.includes('keep-rule'));
  assert.equal(parse(output).requests.payload.override[0].future, 'keep');
  assert.equal(parse(output).requests.payload.override[0].params.temperature, 2);
  assert.equal(parse(output).payload, undefined);
});

test('editing canonical retry values safely replaces a null routing parent', () => {
  const output = parse(
    apply('server: {port: 8317}\nrouting: null\n', () => ({ requestRetry: '2' }))
  );
  assert.equal(output.routing.retry['request-retry'], 2);
});

test('invalid root and invalid client-key shape are not empty configurations', () => {
  assert.throws(() => projectConfigForVisual('[]'));
  assert.throws(() => projectConfigForVisual('not-a-config'));
});

test('visual edits always write canonical v8 paths (no layout classification)', () => {
  const result = parse(
    apply('server: {port: 8317}\n', () => ({ port: '8318', apiKeysText: 'new' }))
  );
  assert.equal(result.server.port, 8318);
  assert.deepEqual(result.access['api-keys'], ['new']);
  assert.equal(result.port, undefined);
  assert.equal(result['api-keys'], undefined);
});

test('backend boolean defaults and explicit false survive v8 writes', () => {
  for (const source of ['server: {port: 8317}\n', 'config-version: 8\n']) {
    const output = apply(source, (values) => {
      assert.equal(values.wsAuth, true);
      assert.equal(values.quotaSwitchProject, false);
      assert.equal(values.quotaSwitchPreviewModel, false);
      assert.equal(values.antigravitySignatureCacheEnabled, true);
      return { wsAuth: false, antigravitySignatureCacheEnabled: false };
    });
    const view = projectConfigForVisual(output).toJS();
    assert.equal(view['ws-auth'], false);
    assert.equal(view['antigravity-signature-cache-enabled'], false);
  }
  const output = apply(
    'quota-exceeded: {switch-project: true, switch-preview-model: true}\n',
    () => ({ debug: true })
  );
  assert.deepEqual(parse(output)['quota-exceeded'], {
    'switch-project': true,
    'switch-preview-model': true,
  });
});

test('YAML 1.1 booleans use typed backend semantics, not string truthiness', () => {
  for (const [text, expected] of [
    ['off', false],
    ['NO', false],
    ['n', false],
    ['Yes', true],
    ['ON', true],
    ['Y', true],
  ]) {
    const source =
      `observability: {logs: {debug: ${text}}}\n` +
      `oauth: {providers: {aistudio: {ws-auth: ${text}}}}\n` +
      `upstream: {codex: {identity-confuse: ${text}}}\n`;
    apply(source, (values) => {
      assert.equal(values.debug, expected);
      assert.equal(values.wsAuth, expected);
      assert.equal(values.codexIdentityConfuse, expected);
      return { port: '8317' };
    });
  }
});

test('safe integers are enforced while supported negative sentinels remain writable', () => {
  for (const field of [
    'maxRetryCredentials',
    'maxRetryInterval',
    'authAutoRefreshWorkers',
    'transientErrorCooldownSeconds',
  ]) {
    assert.equal(
      getVisualConfigValidationErrors({ ...DEFAULT_VISUAL_VALUES, [field]: '-1' })[field],
      undefined
    );
    assert.equal(
      getVisualConfigValidationErrors({ ...DEFAULT_VISUAL_VALUES, [field]: '9007199254740993' })[
        field
      ],
      'integer'
    );
  }
  for (const field of [
    'requestRetry',
    'logsMaxTotalSizeMb',
    'codexAbnormalReasoningRetryMaxRetries',
  ]) {
    assert.equal(
      getVisualConfigValidationErrors({ ...DEFAULT_VISUAL_VALUES, [field]: '9007199254740993' })[
        field
      ],
      'non_negative_integer'
    );
  }
  const output = apply('routing: {retry: {max-retry-credentials: 2}}\n', () => ({
    maxRetryCredentials: '9007199254740993',
  }));
  assert.equal(parse(output).routing.retry['max-retry-credentials'], 2);
  const sentinels = parse(
    apply('server: {port: 8317}\n', () => ({
      maxRetryCredentials: '-1',
      streaming: { keepaliveSeconds: '-1' },
    }))
  );
  assert.equal(sentinels.routing.retry['max-retry-credentials'], -1);
  assert.equal(sentinels.requests.streaming['keepalive-seconds'], -1);
});

test('canonical v8 structs project field by field and explicit empty resets them', () => {
  const raw = 'upstream: {codex: {client-metadata: {mode: repair, workspace-policy: drop}}}\n';
  const view = projectConfigForVisual(raw).toJS();
  assert.equal(view.codex['client-metadata'].mode, 'repair');
  assert.equal(view.codex['client-metadata']['workspace-policy'], 'drop');
  assert.deepEqual(
    projectConfigForVisual('upstream: {codex: {client-metadata: {}}}\n').toJS().codex[
      'client-metadata'
    ],
    {}
  );
  assert.throws(() => projectConfigForVisual('access: {api-keys: {bad: true}}\n'));
});

test('main Codex controls round-trip through shared V8 scope', () => {
  const result = parse(apply(grouped, () => ({
    codexZcodeContextUsage: 'correct',
    codexOutboundTransport: 'auto',
    codexOutboundWebsocketThresholdBytes: '42',
    codexOutboundRequestCompression: 'none',
    codexOutboundAcceptEncoding: 'legacy',
  })));
  assert.equal(result.upstream.codex['zcode-context-usage'], 'correct');
  assert.deepEqual(result.upstream.codex.outbound, {
    transport: 'auto', 'websocket-threshold-bytes': 42,
    'request-compression': 'none', 'accept-encoding': 'legacy',
  });
  assert.equal(result.oauth?.providers?.codex?.outbound, undefined);
  assert.equal(result.codex, undefined);
  assert.deepEqual(result['api-keys'], parse(grouped)['api-keys']);
});

test('P1-08: legacy enable-gemini-cli-endpoint loads and survives untouched edits, throwing only on mutation', () => {
  assert.equal('enableGeminiCliEndpoint' in DEFAULT_VISUAL_VALUES, false);

  for (const rawValue of ['true', 'false', 'off']) {
    const legacyYaml = `server: {port: 8317}\nenable-gemini-cli-endpoint: ${rawValue}\n`;
    const output = apply(legacyYaml, () => ({ port: '8318' }));
    assert.equal(parse(output).server.port, 8318);
    assert.match(output, new RegExp(`enable-gemini-cli-endpoint: ${rawValue}`));
  }

  const withField = 'server: {port: 8317}\nenable-gemini-cli-endpoint: true\n';
  const before = projectConfigForVisual(withField);
  const toggled = projectConfigForVisual(withField);
  toggled.setIn(['enable-gemini-cli-endpoint'], false);
  assert.throws(
    () => applyVisualProjection(withField, before, toggled),
    /Unsupported configuration field/
  );

  const deleted = projectConfigForVisual(withField);
  deleted.deleteIn(['enable-gemini-cli-endpoint']);
  assert.throws(
    () => applyVisualProjection(withField, before, deleted),
    /Unsupported configuration field/
  );

  const withoutField = 'server: {port: 8317}\n';
  const beforeClean = projectConfigForVisual(withoutField);
  const added = projectConfigForVisual(withoutField);
  added.setIn(['enable-gemini-cli-endpoint'], true);
  assert.throws(
    () => applyVisualProjection(withoutField, beforeClean, added),
    /Unsupported configuration field/
  );
});

test('multi-document YAML streams preserve tail documents across visual edits', async () => {
  const { assertConfigListsUnchanged } = await vite.ssrLoadModule('/src/utils/configListConflict.ts');
  const { blockingVisualParseError, normalizeYamlForVisualDiff } = await vite.ssrLoadModule(
    '/src/components/config/configDraftYaml.ts'
  );
  const { buildConfigPatch, rebaseConfigDraft } = await vite.ssrLoadModule(
    '/src/services/api/configPatch.ts'
  );

  const multi =
    'config-version: 8\n# keep comment\nserver:\n  port: 8317\n  max-request-body-bytes: 12582912\nunknown-field: keep-me\naccess:\n  api-keys:\n    - "k1"\n---\n# keep second document\nextra: [1, 2]\n';
  const out = apply(multi, () => ({ maxRequestBodyBytes: '16777216' }));
  assert.ok(out.includes('max-request-body-bytes: 16777216'));
  assert.ok(out.includes('# keep comment'));
  assert.ok(out.includes('unknown-field: keep-me'));
  assert.ok(out.endsWith('---\n# keep second document\nextra: [1, 2]\n'));

  // ConfigPage save pipeline: conflict check + visual diff normalization must accept multi-doc YAML.
  assert.doesNotThrow(() => assertConfigListsUnchanged(multi, out, multi));
  const normalized = normalizeYamlForVisualDiff(multi);
  assert.ok(normalized.endsWith('---\n# keep second document\nextra: [1, 2]\n'));
  assert.notEqual(normalized, out);

  // Concurrent list edit in first document must still be detected across multi-document streams.
  const desiredList = apply(multi, () => ({ apiKeysText: 'k1\nk2' }));
  const concurrentList = apply(multi, () => ({ apiKeysText: 'k1\nk3' }));
  assert.throws(
    () => assertConfigListsUnchanged(multi, desiredList, concurrentList),
    /changed concurrently/
  );

  // Corrupted second document must still fail closed.
  const brokenTail = 'config-version: 8\nserver:\n  port: 8317\n---\nbroken: [\n';
  assert.throws(() => assertConfigListsUnchanged(brokenTail, brokenTail, brokenTail));

  // configPatch + rebaseConfigDraft must preserve trailing document segments too.
  const plan = buildConfigPatch(multi, out);
  assert.equal(plan.patch.server['max-request-body-bytes'], 16777216);
  const rebased = rebaseConfigDraft(multi, out, multi);
  assert.ok(rebased.includes('max-request-body-bytes: 16777216'));
  assert.ok(rebased.endsWith('---\n# keep second document\nextra: [1, 2]\n'));

  // Source edits remain unblocked when visual projection fails on an editor draft or non-visual YAML.
  // (Corrupted on-disk server YAML stays rejected fail-closed by Core /v8/management/config.yaml & configFileApi.)
  assert.equal(blockingVisualParseError('visual', true, 'Invalid YAML'), 'Invalid YAML');
  assert.equal(blockingVisualParseError('source', false, 'Invalid YAML'), 'Invalid YAML');
  assert.equal(blockingVisualParseError('source', true, 'Invalid YAML'), null);
});

test('Core v8.1.17-v8.1.25 config companions round-trip and validate cleanly', () => {
  const out = apply('config-version: 8\nserver:\n  port: 8317\n', () => ({
    maxRequestBodyBytes: '10485760',
    tlsHandshakeTimeoutSeconds: '12',
    routingSessionAffinitySubagents: false,
    routingSessionAffinityRebindOn: 'quota',
    routingSessionAffinityRebindOnModels: ['claude-fable-5-2'],
    modelsCatalog: 'https://example.invalid/models.json',
    modelsCodexCatalog: '/etc/cpa/codex_models.json',
    modelsDevinCatalog: 'https://example.invalid/devin.json',
    streaming: { keepaliveSeconds: '15', sendKeepaliveBeforeFt: true },
  }));
  const doc = parse(out);
  assert.equal(doc.server['max-request-body-bytes'], 10485760);
  assert.equal(doc.requests['tls-handshake-timeout-seconds'], 12);
  assert.equal(doc.requests.streaming['send-keepalive-before-ft'], true);
  assert.equal(doc.routing['session-affinity-subagents'], false);
  assert.equal(doc.routing['session-affinity-rebind-on'], 'quota');
  assert.deepEqual(doc.routing['session-affinity-rebind-on-models'], ['claude-fable-5-2']);
  assert.deepEqual(doc.models, {
    catalog: 'https://example.invalid/models.json',
    'codex-catalog': '/etc/cpa/codex_models.json',
    'devin-catalog': 'https://example.invalid/devin.json',
  });
  assert.equal(
    getVisualConfigValidationErrors({
      ...DEFAULT_VISUAL_VALUES,
      maxRequestBodyBytes: '9007199254740993',
    }).maxRequestBodyBytes,
    'unsafe_integer_use_source'
  );
  assert.equal(
    getVisualConfigValidationErrors({
      ...DEFAULT_VISUAL_VALUES,
      modelsCatalog: 'relative/models.json',
    }).modelsCatalog,
    'invalid_catalog_source'
  );
});

test('an untouched int64 survives config and Flow edits and the normalized diff baseline', async () => {
  const { normalizeYamlForVisualDiff } = await vite.ssrLoadModule('/src/components/config/configDraftYaml.ts');
  const tail = '---\r\n# untouched second document\r\nother: 9007199254740995\r\n';
  const source = '\uFEFFconfig-version: 8\n' +
    'server: {port: 8317, max-request-body-bytes: 9007199254740993}\n' +
    'plugins:\n  configs:\n    x:\n      private: &private {7: -9007199254740993} # opaque\n      other: *private\n' + tail;
  for (const out of [
    normalizeYamlForVisualDiff(source),
    apply(source, values => {
      assert.equal(values.maxRequestBodyBytes, '9007199254740993');
      assert.equal(getVisualConfigValidationErrors(values, new Set(['port'])).maxRequestBodyBytes, undefined);
      assert.equal(getVisualConfigValidationErrors(values, new Set(['maxRequestBodyBytes'])).maxRequestBodyBytes, 'unsafe_integer_use_source');
      return { port: '8318' };
    }),
    apply(source, () => ({ flowControlEnabled: true })),
  ]) {
    assert.ok(out.startsWith('\uFEFF'));
    assert.ok(out.endsWith(tail));
    for (const token of ['max-request-body-bytes: 9007199254740993', '7: -9007199254740993', '&private', '*private', '# opaque']) {
      assert.ok(out.includes(token), token);
    }
  }
  const edited = apply(source, () => ({ maxRequestBodyBytes: '+1024' }));
  assert.match(edited, /max-request-body-bytes: 1024/);
  for (const value of ['9007199254740997', '1e3', '+']) {
    assert.throws(() => apply(source, () => ({ maxRequestBodyBytes: value })), { code: 'visual_apply_failed' });
  }
});

test('replacing payload and Flow rule sequences preserves large integers by original node', () => {
  const payload = grouped.replace('future: keep', 'future: 9007199254740993');
  const changed = apply(payload, values => ({
    payloadOverrideRules: values.payloadOverrideRules.map(rule => ({
      ...rule, params: rule.params.map(param => ({ ...param, value: '2' })),
    })),
  }));
  assert.match(changed, /temperature: 2/);
  assert.match(changed, /future: 9007199254740993/);
  const flow = `config-version: 8
flow-control:
  enabled: true
  rules:
    - {id: first, stage: request, scope: key, max-concurrent: 2, extra: 9007199254740993}
    - {id: second, stage: request, scope: key, max-concurrent: 3, extra: 9007199254740995}
`;
  const reordered = apply(flow, values => ({
    flowControlRulesText: JSON.stringify(JSON.parse(values.flowControlRulesText).reverse()),
  }));
  const rules = parse(reordered, { intAsBigInt: true })['flow-control'].rules;
  assert.deepEqual(rules.map(rule => [rule.id, rule.extra]), [['second', 9007199254740995n], ['first', 9007199254740993n]]);
});


test('visual writes and diff keep original decimal literals, even when JS rounds to an integer', async () => {
  const { normalizeYamlForVisualDiff } = await vite.ssrLoadModule('/src/components/config/configDraftYaml.ts');
  const literals = [
    '9007199254740993.0', '1.0000000000000001', '12.34567890123456789',
    '-0.000000000000000000123456789123456789', '3.141592653589793238462643383279e+10',
    '5e-600', '9.123456789e+600', '0xDEADBEEF', '9007199254740993', '-0.00',
    '!!float 9007199254740993.0', "!!float '12.34567890123456789'", '!!float "1.0000000000000001"',
    '!!float 1.0000000000000001', '!!float .inf', '.Inf', '-.Inf', '.NaN', '!!float 1.0e+1000',
  ];
  const tail = '---\r\nother: 12.34567890123456789 # keep second document\r\n';
  const source = '\uFEFFconfig-version: 8\r\nserver: {port: 8317}\r\nplugins:\r\n  configs:\r\n    synthetic:\r\n' +
    literals.map((literal, index) => `      val${index}: ${literal} # keep ${index}\r\n`).join('') +
    '      copies: &values {7: 9007199254740993.0}\r\n      ref: *values\r\n' + tail;
  const baseline = normalizeYamlForVisualDiff(source);
  const port = apply(source, () => ({ port: '8320' }));
  const flow = apply(source, () => ({ flowControlRealtime: true }));
  assert.equal(port, baseline.replace('port: 8317', 'port: 8320'));
  for (const result of [baseline, port, flow]) {
    assert.ok(result.startsWith('\uFEFF'));
    assert.ok(result.endsWith(tail));
    for (const [index, value] of literals.entries()) {
      assert.ok(result.includes(`val${index}: ${value} # keep ${index}`), value);
    }
    assert.match(result, /&values \{ 7: 9007199254740993\.0 \}/);
    assert.match(result, /ref: \*values/);
  }
  assert.notEqual(baseline, normalizeYamlForVisualDiff(source.replace('1.0000000000000001', '1.00000000000000001')));
});

test('edited payload scalars change and untouched decimals follow reordered Flow rules', () => {
  const original = grouped.replace('temperature: 1', 'temperature: 1.0000000000000001')
    .replace('future: keep', 'future: 9007199254740993.0');
  const changed = apply(original, values => ({
    payloadOverrideRules: values.payloadOverrideRules.map(rule => ({
      ...rule, params: rule.params.map(param => ({ ...param, value: '2.5' })),
    })),
  }));
  assert.match(changed, /temperature: 2\.5/);
  assert.match(changed, /future: 9007199254740993\.0/);
  const flow = `config-version: 8
flow-control:
  version: 3
  rules:
    - {id: first, max-concurrent: 2, extra: 1.0000000000000001}
    - {id: second, max-concurrent: 7, extra: 9007199254740993.0}
`;
  const reordered = apply(flow, values => ({
    flowControlRulesText: JSON.stringify(JSON.parse(values.flowControlRulesText).reverse()),
  }));
  assert.match(reordered, /id: second, max-concurrent: 7, extra: 9007199254740993\.0[\s\S]*id: first, max-concurrent: 2, extra: 1\.0000000000000001/);
});

test('Flow preview and re-review reject concurrent list changes against the original draft', async () => {
  const { mergeFlowConfigDraft, saveReviewedConfig } = await vite.ssrLoadModule('/src/components/config/configDraftYaml.ts');
  const source = `config-version: 8
flow-control:
  version: 3
  rules:
    - {id: A, max-concurrent: 2, extra: 1.0000000000000001}
`;
  const baseline = { generation: 1, revision: 'first', content: source };
  const unrelated = { ...baseline, revision: 'second', content: source + 'server: {port: 8320}\n' };
  const concurrent = {
    ...baseline, revision: 'third',
    content: source + '    - {id: B, max-concurrent: 7}\nserver: {port: 8320}\n',
  };
  const editLimit = values => ({
    flowControlRulesText: JSON.stringify(JSON.parse(values.flowControlRulesText).map(
      rule => ({ ...rule, 'max-concurrent': 4 })
    )),
  });
  const preview = (latest, edit = editLimit) => apply(source, edit, config => mergeFlowConfigDraft(
    baseline, latest, config.visualDirtyFields.has('flowControlRulesText'), config.applyVisualChangesToYaml
  ));
  assert.throws(() => preview(concurrent), /concurrently/);
  const firstPreview = preview(unrelated);
  assert.match(firstPreview, /port: 8320/);
  assert.match(firstPreview, /max-concurrent: 4/);
  for (const notice of [undefined, 'revision_conflict']) {
    assert.equal(await saveReviewedConfig(firstPreview, unrelated, concurrent, notice), 'baseline_changed');
    assert.throws(() => preview(concurrent), /concurrently/);
  }
  assert.throws(() => preview({ ...baseline, content: source.replace('1.0000000000000001', '1.00000000000000001') }), /concurrently/);
  assert.throws(() => preview({ ...baseline, content: source.replace('max-concurrent: 2', 'max-concurrent: 3') }), /concurrently/);
  assert.throws(() => preview({ ...baseline, generation: 2 }), /connection changed/);
  const merged = preview(concurrent, () => ({ flowControlRealtime: true }));
  assert.match(merged, /id: B, max-concurrent: 7/);
  assert.match(merged, /realtime: true/);
  assert.equal(preview({ ...unrelated, content: firstPreview }), firstPreview);
});


test('rebase keeps server decimal literals and new unsafe payload integers request source editing', async () => {
  const { rebaseConfigDraft } = await vite.ssrLoadModule('/src/services/api/configPatch.ts');
  const source = 'config-version: 8\nserver: {port: 8300}\n';
  const server = source + 'opaque: {limit: 9007199254740993.0, threshold: 1.0000000000000001}\n';
  const result = rebaseConfigDraft(source, source.replace('8300', '8301'), server);
  assert.match(result, /port: 8301/);
  assert.match(result, /limit: 9007199254740993\.0/);
  assert.match(result, /threshold: 1\.0000000000000001/);
  assert.throws(() => apply(grouped, values => ({
    payloadOverrideRules: values.payloadOverrideRules.map(rule => ({
      ...rule, params: rule.params.map(param => ({ ...param, value: '9007199254740993' })),
    })),
  })), { code: 'visual.validation.unsafe_integer_use_source' });
});

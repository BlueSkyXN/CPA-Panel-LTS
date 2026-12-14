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

function apply(source, edit) {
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
    } else output = config.applyVisualChangesToYaml(source);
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

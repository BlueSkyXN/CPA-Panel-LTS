import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
test.after(() => vite.close());
const { parsePluginReadiness, readinessAccounts } = await vite.ssrLoadModule(
  '/src/features/plugins/pluginReadiness.ts'
);
const { apiClient, ltsExtensionClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const {
  getPluginOAuthProviders,
  hasEnabledPluginOAuthProvider,
  pluginsApi,
} = await vite.ssrLoadModule('/src/services/api/plugins.ts');
const { resolveQuotaPluginId } = await vite.ssrLoadModule('/src/services/api/pluginQuota.ts');
const { buildPluginConfigDraft, buildPluginConfigPatch } = await vite.ssrLoadModule(
  '/src/features/plugins/pluginConfigDraft.ts'
);

test('boolean configuration distinguishes inheritance from explicit false', () => {
  const fields = [{ name: 'override', type: 'boolean', enumValues: [], description: '' }];
  const draft = buildPluginConfigDraft({ enabled: true, configFields: fields }, {});
  assert.equal(draft.values.override, '');
  assert.deepEqual(buildPluginConfigPatch(draft, fields, (x) => x).patch, {});
  draft.touchedFields.override = true;
  assert.deepEqual(buildPluginConfigPatch(draft, fields, (x) => x).patch, { override: null });
  draft.values.override = false;
  assert.deepEqual(buildPluginConfigPatch(draft, fields, (x) => x).patch, { override: false });
});

test('enum inheritance clears only the touched override', () => {
  const fields = [{ name: 'mode', type: 'enum', enumValues: ['preserve', 'replace'], description: '' }];
  const draft = buildPluginConfigDraft({ enabled: true, configFields: fields }, { mode: 'replace', untouched: 'keep' });
  assert.deepEqual(buildPluginConfigPatch(draft, fields, (x) => x).patch, {});
  draft.values.mode = '';
  draft.touchedFields.mode = true;
  assert.deepEqual(buildPluginConfigPatch(draft, fields, (x) => x).patch, { mode: null });
});

test('unknown readiness never becomes success', () => {
  assert.equal(parsePluginReadiness({ Ready: 'true' }).ready, false);
  assert.equal(
    parsePluginReadiness({
      Ready: true,
      Checks: [{ Level: 'auth_ready', State: 'future', Message: 'safe' }],
    }).checks[0].state,
    'unknown'
  );
  assert.equal(
    parsePluginReadiness({ Ready: true, Checks: [{ Level: 'auth_ready', State: 'ready' }] }).ready,
    true
  );
  assert.equal(parsePluginReadiness({ storage: 'secret' }).checks.length, 0);
});
test('only enabled accounts of the executor provider are selectable', () => {
  const files = [
    { name: 'one', provider: 'fixture', authIndex: 'a' },
    { name: 'other', provider: 'other', authIndex: 'b' },
    { name: 'disabled', provider: 'fixture', authIndex: 'c', disabled: true },
    { name: 'no-index', provider: 'fixture' },
  ];
  assert.deepEqual(
    readinessAccounts(files, 'fixture').map((x) => x.name),
    ['one']
  );
});
test('list preserves additive capabilities and old hosts fail closed', async () => {
  const saved = apiClient.get;
  try {
    apiClient.get = async () => ({
      plugins: [
        {
          id: 'new',
          supports_auth: true,
          auth_provider: 'manual',
          supports_oauth: false,
          supports_readiness: true,
          executor_provider: 'manual',
        },
        { id: 'old' },
      ],
    });
    const { plugins } = await pluginsApi.list();
    assert.equal(plugins[0].supportsReadiness, true);
    assert.equal(plugins[0].supportsAuth, true);
    assert.equal(plugins[0].supportsOAuth, false);
    assert.equal(plugins[0].executorProvider, 'manual');
    assert.equal(plugins[1].supportsReadiness, false);
  } finally {
    apiClient.get = saved;
  }
});
test('diagnostic request sends only account index and encodes plugin id', async () => {
  // Readiness has no v8 route; it stays on the LTS extension client.
  const saved = ltsExtensionClient.get;
  let call;
  try {
    ltsExtensionClient.get = async (...args) => {
      call = args;
      return { Ready: false };
    };
    await pluginsApi.readiness('a/b', 'index');
    assert.equal(call[0], '/plugins/a%2Fb/readiness');
    assert.deepEqual(call[1].params, { auth_index: 'index' });
  } finally {
    ltsExtensionClient.get = saved;
  }
});

test('P1-09: pluginsApi.list normalizes oauth_provider, oauth_providers, and oauth_provider_entries', async () => {
  const saved = apiClient.get;
  try {
    apiClient.get = async () => ({
      plugins: [
        {
          id: 'multi-oauth',
          effective_enabled: true,
          supports_oauth: true,
          oauth_provider: 'primary',
          oauth_providers: ['primary', 'gemini-cli'],
          oauth_provider_entries: [
            { identifier: 'primary', name: 'Primary', logo: 'p.svg' },
            { identifier: 'gemini-cli', name: 'Gemini CLI', logo: 'g.svg' },
            { identifier: '   ' },
            null,
          ],
        },
        {
          id: 'legacy-single',
          effective_enabled: true,
          supports_oauth: true,
          oauth_provider: 'gemini-cli',
        },
        {
          id: 'entry-only',
          effective_enabled: true,
          supports_oauth: true,
          oauth_provider_entries: [{ identifier: 'gemini-cli', name: 'Gemini', logo: '' }],
        },
      ],
    });
    const { plugins } = await pluginsApi.list();
    assert.equal(plugins[0].oauthProvider, 'primary');
    assert.deepEqual(plugins[0].oauthProviders, ['primary', 'gemini-cli']);
    assert.deepEqual(plugins[0].oauthProviderEntries, [
      { identifier: 'primary', name: 'Primary', logo: 'p.svg' },
      { identifier: 'gemini-cli', name: 'Gemini CLI', logo: 'g.svg' },
    ]);
    assert.deepEqual(plugins[1].oauthProviders, ['gemini-cli']);
    assert.deepEqual(plugins[2].oauthProviders, ['gemini-cli']);
    assert.equal(plugins[2].oauthProvider, 'gemini-cli');
  } finally {
    apiClient.get = saved;
  }
});

test('P1-09: hasEnabledPluginOAuthProvider and getPluginOAuthProviders gate by enabled + OAuth capability', () => {
  assert.deepEqual(
    getPluginOAuthProviders({
      oauthProvider: ' Gemini-CLI ',
      oauthProviders: ['custom', 'gemini-cli'],
      oauthProviderEntries: [{ identifier: 'Extra', name: 'Extra', logo: '' }],
    }),
    ['custom', 'gemini-cli', 'extra']
  );

  assert.equal(
    hasEnabledPluginOAuthProvider(
      [
        {
          id: 'multi',
          effectiveEnabled: true,
          supportsOAuth: true,
          oauthProvider: 'other',
          oauthProviders: ['other', 'gemini-cli'],
        },
      ],
      'gemini-cli'
    ),
    true
  );

  assert.equal(
    hasEnabledPluginOAuthProvider(
      [
        {
          id: 'disabled',
          effectiveEnabled: false,
          supportsOAuth: true,
          oauthProviders: ['gemini-cli'],
        },
        {
          id: 'no-oauth',
          effectiveEnabled: true,
          supportsOAuth: false,
          oauthProviders: ['gemini-cli'],
        },
      ],
      'gemini-cli'
    ),
    false
  );

  assert.equal(
    resolveQuotaPluginId(
      [
        {
          id: 'multi-quota',
          registered: true,
          supportsQuota: true,
          oauthProvider: 'other',
          oauthProviders: ['other', 'gemini-cli'],
        },
        {
          id: 'fallback-quota',
          registered: true,
          supportsQuota: true,
          oauthProvider: 'codex',
        },
      ],
      'gemini-cli'
    ),
    'multi-quota'
  );
});

test('plugin schema and binding advice come from registered capabilities, never version guesses', async () => {
  const saved = apiClient.get;
  try {
    apiClient.get = async () => ({
      plugin_abi_version: 1, plugin_schema_version: 14,
      plugins: [
        { id: 'advisor', registered: true, schema_version: 14, supports_session_binding_advisor: true },
        { id: 'legacy', registered: true, schema_version: 6 },
        { id: 'inactive', registered: false, schema_version: 14, supports_session_binding_advisor: true },
        { id: 'bad', registered: true, schema_version: -1, supports_session_binding_advisor: 'true' },
      ],
    });
    const { plugins, pluginAbiVersion, pluginSchemaVersion } = await pluginsApi.list();
    assert.equal(pluginAbiVersion, 1);
    assert.equal(pluginSchemaVersion, 14);
    assert.deepEqual(plugins.map(p => p.schemaVersion), [14, 6, undefined, undefined]);
    assert.deepEqual(plugins.map(p => p.supportsSessionBindingAdvisor), [true, false, false, false]);
    apiClient.get = async () => ({ plugins: [{ id: 'old' }] });
    const old = await pluginsApi.list();
    assert.equal(old.pluginSchemaVersion, undefined);
    assert.equal(old.pluginAbiVersion, undefined);
  } finally {
    apiClient.get = saved;
  }
});

test('Schema 16 keeps v1 visible and reports declared binding capabilities and a fused runtime', async () => {
  const saved = apiClient.get;
  try {
    apiClient.get = async () => ({
      plugin_abi_version: 1,
      plugin_abi_versions: [1, 2, 2, '3', 0, -1],
      plugin_schema_version: 16,
      plugins: [
        {
          id: 'active',
          registered: true,
          schema_version: 16,
          effective_enabled: true,
          supports_session_binding_outcome_observer: true,
          supports_session_binding_restorer: true,
        },
        {
          id: 'partial',
          registered: true,
          schema_version: 16,
          effective_enabled: true,
          supports_session_binding_restorer: 'true',
          fused: true,
          enabled: true,
          supports_oauth: true,
          oauth_provider: 'copilot',
        },
        {
          id: 'inactive',
          registered: false,
          supports_session_binding_outcome_observer: true,
          supports_session_binding_restorer: true,
        },
      ],
    });
    const { plugins, pluginAbiVersions } = await pluginsApi.list();
    assert.deepEqual(pluginAbiVersions, [1, 2]);
    assert.deepEqual(
      plugins.map((p) => p.supportsSessionBindingOutcomeObserver),
      [true, false, false]
    );
    assert.deepEqual(
      plugins.map((p) => p.supportsSessionBindingRestorer),
      [true, false, false]
    );
    assert.equal(plugins[1].fused, true);
    assert.equal(plugins[1].enabled, true);
    assert.equal(plugins[1].effectiveEnabled, false);
    assert.equal(hasEnabledPluginOAuthProvider(plugins, 'copilot'), false);
  } finally {
    apiClient.get = saved;
  }
});

test('plugin account reads bind only to the advertised instance and never replay rejected calls on v0', async () => {
  const { oauthApi } = await vite.ssrLoadModule('/src/services/api/oauth.ts');
  const { patProvidersApi } = await vite.ssrLoadModule('/src/services/api/patProviders.ts');
  const saved = apiClient.get;
  const legacy = ltsExtensionClient.get;
  const savedRevision = apiClient.getConnectionRevision;
  const digest = 'ab'.repeat(32);
  const controller = new AbortController();
  let revision = 1;
  let switchesAt = '';
  let rejectScoped = false;
  let id = 'copilot';
  let extra = {};
  let scoped = true;
  const calls = [];
  const oldCalls = [];
  try {
    apiClient.getConnectionRevision = () => revision;
    ltsExtensionClient.get = async (path, config) => {
      oldCalls.push([path, config]);
      return { user_code: 'fixture' };
    };
    apiClient.get = async (path, config) => {
      if (switchesAt === path) revision++;
      if (path === '/plugins') {
        const route = id === 'copilot' ? 'login-info' : 'summary';
        return {
          plugins_enabled: true,
          plugins: [
            {
              id: `cpa-provider-${id}`,
              registered: true,
              effective_enabled: true,
              ...(scoped
                ? {
                    fused: false,
                    runtime_generation: 123,
                    artifact_sha256: digest,
                    management_routes: [
                      { method: 'GET', path: `/v0/management/plugins/${id}/${route}` },
                    ],
                  }
                : {}),
              ...extra,
            },
          ],
        };
      }
      calls.push([path, config]);
      if (rejectScoped) throw Object.assign(new Error('instance_changed'), { status: 409 });
      return id === 'copilot' ? { user_code: 'fixture' } : { provider: id, auth_index: 'idx' };
    };
    const read = () => oauthApi.copilotLoginInfo('fixture-state', controller.signal);
    assert.equal((await read()).user_code, 'fixture');
    assert.equal(calls[0][0], '/plugin-routes/cpa-provider-copilot/plugins/copilot/login-info');
    assert.deepEqual(calls[0][1].params, { state: 'fixture-state' });
    assert.equal(calls[0][1].signal, controller.signal);
    assert.deepEqual(calls[0][1].headers, {
      'X-CPA-Plugin-Generation': '123',
      'X-CPA-Plugin-SHA256': digest,
    });
    for (id of ['codebuddy', 'qoder']) {
      await patProvidersApi.summary(id, 'idx');
      assert.equal(calls.at(-1)[0], `/plugin-routes/cpa-provider-${id}/plugins/${id}/summary`);
      assert.deepEqual(calls.at(-1)[1].params, { auth_index: 'idx' });
    }
    id = 'copilot';
    for (extra of [
      { fused: true },
      { fused: 'false' },
      { registered: false },
      { effective_enabled: false },
      { runtime_generation: 0 },
      { runtime_generation: Number.MAX_SAFE_INTEGER + 1 },
      { id: 'other', metadata: { name: 'other' } },
      { id: '../escape', metadata: { name: 'copilot' } },
      { id: 'a/b', metadata: { name: 'copilot' } },
      { artifact_sha256: 'invalid' },
      { management_routes: [] },
      { management_routes: [{ method: 'GET', path: '/v0/management/plugins/other/login-info' }] },
      {
        management_routes: [{ method: 'POST', path: '/v0/management/plugins/copilot/login-info' }],
      },
    ]) {
      await assert.rejects(read(), /plugin_unavailable/);
    }
    assert.equal(calls.length, 3);
    extra = {
      id: 'custom.copilot',
      metadata: { name: 'cpa-provider-copilot' },
      artifact_sha256: undefined,
    };
    await read();
    assert.equal(calls.at(-1)[0], '/plugin-routes/custom.copilot/plugins/copilot/login-info');
    assert.deepEqual(calls.at(-1)[1].headers, { 'X-CPA-Plugin-Generation': '123' });
    extra = {};
    rejectScoped = true;
    await assert.rejects(read(), /instance_changed/);
    rejectScoped = false;
    switchesAt = '/plugins';
    await assert.rejects(read(), { name: 'AbortError' });
    assert.equal(calls.length, 5);
    switchesAt = calls[0][0];
    await assert.rejects(read(), { name: 'AbortError' });
    assert.equal(oldCalls.length, 0);
    switchesAt = '';
    scoped = false;
    await read();
    assert.equal(oldCalls[0][0], '/plugins/copilot/login-info');
    controller.abort();
    await assert.rejects(read(), { name: 'AbortError' });
    assert.equal(oldCalls.length, 1);
  } finally {
    apiClient.get = saved;
    ltsExtensionClient.get = legacy;
    apiClient.getConnectionRevision = savedRevision;
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { AxiosError } from 'axios';
import { createServer } from 'vite';
import { installFakeV8Core } from '../../services/api/testing/fakeV8Core.mjs';

const previousWindow = globalThis.window;
globalThis.window = new EventTarget();
const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const { apiClient, ltsExtensionClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const capture = ltsExtensionClient.captureConnection;
const { parseResourceRules, loadResourceAccess, saveResourceAccess, ResourceReadbackError } =
  await vite.ssrLoadModule('/src/services/api/resourceAccess.ts');
const { draftRules, draftValue, keyChoices } = await vite.ssrLoadModule(
  '/src/lts/resourceDiagnostics/resourceAccessDraft.ts'
);
const a = 'a'.repeat(64);
const b = 'b'.repeat(64);
const key = 'resource-allowlists';
let core;
let order;
test.beforeEach(() => {
  core = installFakeV8Core(apiClient, { access: {} });
  order = [a, b];
  ltsExtensionClient.captureConnection = () => ({
    requestRaw: async ({ method, url, data, headers }) => {
      assert.equal(method, 'POST');
      assert.equal(url, '/resource-diagnostics');
      assert.deepEqual(data, { view: 'directory' });
      assert.equal(headers['If-Match'], core.etag());
      assert.equal(core.calls.at(-1)?.method, 'GET');
      return {
        headers: { etag: core.etag() },
        data: {
          schema_version: 1,
          partial: false,
          keys: order.map((ref, i) => ({ ref, label: 'API Key ' + (i + 1) })),
          credential_ids: ['team-1'],
        },
      };
    },
  });
});
test.afterEach(() => {
  ltsExtensionClient.captureConnection = capture;
  core.restore();
});
test.after(async () => {
  apiClient.clearConfig();
  await vite.close();
  globalThis.window = previousWindow;
});

test('missing revisioned node is editable, full node PUT uses its revision and GET verifies all three kinds', async () => {
  const initial = await loadResourceAccess();
  assert.deepEqual(initial.value, []);
  const node = {
    models: { 'Foo/Bar': [a, b] },
    'auth-files': { 'Team.JSON': [] },
    'upstream-api-keys': { 'Team-1': [a] },
  };
  const saved = await saveResourceAccess(initial, parseResourceRules(node));
  assert.deepEqual(core.doc.access[key], node);
  assert.equal(core.calls[1].ifMatch, initial.revision);
  assert.notEqual(saved.revision, initial.revision);
  assert.deepEqual(
    core.calls.map(({ method }) => method),
    ['GET', 'PUT', 'GET']
  );
  assert.ok(
    core.calls.every(
      (call) =>
        call.base.endsWith('/v8/management') && call.url === '/config/access/resource-allowlists'
    )
  );
});

test('key labels are refreshed after the config GET and stay attached to that draft', async () => {
  const initial = await loadResourceAccess();
  order = [b, a];
  core.concurrentEdit((doc) => {
    doc.access['api-keys'] = ['second', 'first'];
  });
  const current = await loadResourceAccess();
  assert.equal(initial.keys[0].ref, a);
  assert.equal(current.keys[0].ref, b);
  assert.deepEqual(current.credentialIds, ['team-1']);
  assert.notEqual(current.revision, initial.revision);
  ltsExtensionClient.captureConnection = () => ({ requestRaw: async () => ({}) });
  await assert.rejects(loadResourceAccess());
  assert.equal(core.writes.length, 0);
});

test('directory must have the reviewed ETag and reports truncated key lists', async () => {
  const client = ltsExtensionClient.captureConnection();
  let mismatch = true;
  ltsExtensionClient.captureConnection = () => ({
    requestRaw: async (request) => {
      const result = await client.requestRaw(request);
      if (mismatch) result.headers.etag = '"' + 'c'.repeat(64) + '"';
      result.data.partial = true;
      return result;
    },
  });
  await assert.rejects(loadResourceAccess());
  mismatch = false;
  assert.equal((await loadResourceAccess()).directoryPartial, true);
  assert.equal(core.writes.length, 0);
});

test('shared removes the resource, explicit deny sends [], clearing an allowlist blocks saving', async () => {
  core.doc.access[key] = { models: { Foo: [a], Bar: [] } };
  const initial = await loadResourceAccess();
  const draft = draftRules(initial.value);
  assert.deepEqual(
    draft.map((row) => row.mode),
    ['allow', 'deny']
  );
  draft[0].refs = [];
  assert.equal(draftValue(draft), undefined);
  draft[0].mode = 'deny';
  draft[1].mode = 'shared';
  const saved = await saveResourceAccess(initial, draftValue(draft));
  assert.deepEqual(core.doc.access[key], { models: { Foo: [] } });
  draft[0].mode = 'shared';
  await saveResourceAccess(saved, draftValue(draft));
  assert.deepEqual(core.doc.access[key], {});
});

test('unknown refs stay selected and recoverable even when the directory is unavailable', async () => {
  const unknown = 'C'.repeat(64);
  core.doc.access[key] = { models: { Foo: [unknown, a] } };
  const initial = await loadResourceAccess();
  const [row] = draftRules(initial.value);
  assert.deepEqual(
    keyChoices([], row).map((choice) => choice.checked),
    [true, true]
  );
  const options = keyChoices(
    [
      { ref: a, label: 'A' },
      { ref: 'unusable', label: 'Invalid' },
    ],
    row
  );
  assert.deepEqual(options, [
    { ref: a, label: 'A', checked: true },
    { ref: unknown.toLowerCase(), label: '', checked: true },
  ]);
  row.refs = [a];
  assert.equal(keyChoices([], row).find((choice) => choice.ref !== a).checked, false);
  row.refs = [unknown, b];
  await saveResourceAccess(initial, draftValue([row]));
  assert.deepEqual(core.doc.access[key].models.Foo, [unknown, b]);
  assert.deepEqual(initial.value[0].refs, [unknown, a]);
});

test('invalid or unsupported fields never become an empty editable node', () => {
  for (const data of [
    null,
    [],
    { other: {} },
    { models: [] },
    { models: { a: null } },
    { models: { a: ['malformed'] } },
    { models: { A: [], ' a ': [b] } },
    { models: { 'wild?': [] } },
    { models: { 'x\ny': [] } },
    { 'auth-files': { 'bad/path.json': [] } },
    { 'auth-files': { '.json': [] } },
    { 'upstream-api-keys': { '-bad': [] } },
    { 'upstream-api-keys': { ['x'.repeat(65)]: [] } },
  ])
    assert.throws(() => parseResourceRules(data));
});

test('plain 404 and missing ETag are not editable defaults', async () => {
  for (const [status, data] of [
    [404, '404 page not found'],
    [404, { error: 'not_found' }],
    [200, {}],
  ]) {
    apiClient.instance.defaults.adapter = async (config) => {
      const response = { config, data, headers: {}, status, statusText: String(status) };
      if (status === 404)
        throw new AxiosError('Missing', 'ERR_BAD_REQUEST', config, null, response);
      return response;
    };
    await assert.rejects(loadResourceAccess());
  }
});

test('stale revisions are never retried or rebound to another instance', async () => {
  const initial = await loadResourceAccess();
  core.concurrentEdit((doc) => {
    doc.access[key] = { models: { private: [] } };
  });
  await assert.rejects(saveResourceAccess(initial, []), { status: 412 });
  assert.equal(core.calls.length, 2);
  const recent = await loadResourceAccess();
  apiClient.setConfig({ apiBase: 'https://other.invalid', managementKey: 'synthetic' });
  await assert.rejects(saveResourceAccess(recent, []), { name: 'AbortError' });
  assert.equal(core.calls.length, 3);
  assert.equal(core.writes.length, 0);
});

test('a concurrent replacement after PUT fails verification without retry', async () => {
  const initial = await loadResourceAccess();
  const adapter = apiClient.instance.defaults.adapter;
  apiClient.instance.defaults.adapter = async (config) => {
    const response = await adapter(config);
    if (config.method === 'put')
      core.concurrentEdit((doc) => {
        doc.access[key] = { models: { private: [] } };
      });
    return response;
  };
  await assert.rejects(
    saveResourceAccess(initial, [{ kind: 'models', name: 'private', refs: [a] }]),
    ResourceReadbackError
  );
  assert.equal(core.writes.length, 1);
});

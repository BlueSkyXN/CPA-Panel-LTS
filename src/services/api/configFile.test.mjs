import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
import { AxiosError } from 'axios';

const previousWindow = globalThis.window;
globalThis.window = new EventTarget();
const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
const { apiClient, ltsExtensionClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const { configFileApi } = await vite.ssrLoadModule('/src/services/api/configFile.ts');
const instance = apiClient.instance;
const previousAdapter = instance.defaults.adapter;
const canonical = 'config-version: 8\nserver: {port: 8317}\naccess: {api-keys: [synthetic-client]}\n';
const revision = `"${'a'.repeat(64)}"`;
const response = (config, data, etag = revision) => ({ config, data, status: 200, statusText: 'OK', headers: etag ? { etag } : {} });

test.after(async () => {
  instance.defaults.adapter = previousAdapter;
  apiClient.clearConfig();
  await vite.close();
  globalThis.window = previousWindow;
});

test('configuration YAML always uses v8 revisioned writes; usage stays on the LTS extension', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid/prefix', managementKey: 'synthetic' });
  const calls = [];
  instance.defaults.adapter = async config => {
    calls.push({ method: config.method, base: config.baseURL, path: config.url, match: config.headers.get('If-Match') });
    return response(config, config.method === 'get' ? canonical : {});
  };
  const snapshot = await configFileApi.fetchConfigYaml();
  assert.equal(snapshot.content, canonical);
  assert.ok(Object.isFrozen(snapshot));
  assert.equal('v8' in snapshot, false);
  await configFileApi.saveConfigYaml(snapshot.content, snapshot);
  await ltsExtensionClient.get('/usage');
  assert.equal(calls.filter(c => c.method === 'get' && c.path === '/config.yaml').length, 1);
  const write = calls.find(c => c.method === 'put');
  assert.equal(write.base, 'https://example.invalid/prefix/v8/management');
  assert.equal(write.match, revision);
  assert.equal(calls.at(-1).base, 'https://example.invalid/prefix/v0/management');
});

test('late config response cannot authorize a write on another connection', async () => {
  apiClient.setConfig({ apiBase: 'https://old.invalid', managementKey: 'synthetic' });
  instance.defaults.adapter = async config => response(config, canonical);
  const snapshot = await configFileApi.fetchConfigYaml();
  let finish;
  let writes = 0;
  instance.defaults.adapter = config => new Promise(resolve => {
    if (config.method === 'put') writes++;
    finish = () => resolve(response(config, canonical));
  });
  const pending = configFileApi.fetchConfigYaml();
  apiClient.setConfig({ apiBase: 'https://new.invalid', managementKey: 'synthetic' });
  finish();
  await assert.rejects(pending, /connection changed/);
  await assert.rejects(configFileApi.saveConfigYaml(canonical, snapshot), /connection changed/);
  assert.equal(writes, 0);
});

test('a failed v8 write is never retried, on v8 or the LTS extension', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'synthetic' });
  let writes = 0;
  instance.defaults.adapter = async config => {
    if (config.method === 'put') { writes++; throw new Error('synthetic write failure'); }
    return response(config, canonical);
  };
  const snapshot = await configFileApi.fetchConfigYaml();
  await assert.rejects(configFileApi.saveConfigYaml(canonical, snapshot), /synthetic write failure/);
  assert.equal(writes, 1);
});

test('another editor read cannot replace a draft revision and stale writes are not replayed', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'synthetic' });
  let current = revision;
  let writes = 0;
  instance.defaults.adapter = async config => {
    if (config.method === 'put') {
      writes++;
      assert.equal(config.headers.get('If-Match'), revision);
      throw Object.assign(new Error('Configuration changed'), { status: 412 });
    }
    return response(config, canonical, current);
  };
  const original = await configFileApi.fetchConfigYaml();
  current = `"${'b'.repeat(64)}"`;
  const otherEditor = await configFileApi.fetchConfigYaml();
  assert.notEqual(original.revision, otherEditor.revision);
  await assert.rejects(configFileApi.saveConfigYaml(canonical, original), /changed/);
  assert.equal(writes, 1);
});

test('configuration without a revision fails closed (no unconditional write path)', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'synthetic' });
  let writes = 0;
  instance.defaults.adapter = async config => {
    if (config.method === 'put') writes++;
    return response(config, canonical, '');
  };
  await assert.rejects(configFileApi.fetchConfigYaml(), /revision unavailable/);
  await assert.rejects(
    configFileApi.saveConfigYaml(canonical, { content: canonical, generation: apiClient.getConnectionGeneration(), revision: '' }),
    /revision unavailable/
  );
  assert.equal(writes, 0);
});

test('multi-document YAML streams are accepted when first doc is v8 and rejected when second doc is invalid', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'synthetic' });
  const multi = `${canonical}---\nextra-doc: true\n`;
  const invalidTail = `${canonical}---\n[unterminated\n`;
  instance.defaults.adapter = async config => response(config, multi);
  const snap = await configFileApi.fetchConfigYaml();
  assert.equal(snap.content, multi);
  instance.defaults.adapter = async config => response(config, invalidTail);
  await assert.rejects(configFileApi.fetchConfigYaml(), /Invalid v8 configuration mapping/);
});

test('compaction writes require capability on the revision being saved', async () => {
  apiClient.setConfig({apiBase:'https://example.invalid',managementKey:'synthetic'});
  let supported=false, writes=0;
  instance.defaults.adapter=async config=>{
    if(config.method==='put'){
      writes++;
      assert.equal(config.headers.get('If-Match'),revision);
    }
    const reply=response(config,canonical);
    if(supported)reply.headers['x-cpa-codex-compaction']='1';
    return reply;
  };
  const next=canonical+'client: {codex: {compaction: {prompt-profile: legacy}}}\n';
  await assert.rejects(configFileApi.saveConfigYaml(next,await configFileApi.fetchConfigYaml()));
  assert.equal(writes,0);
  supported=true;
  await configFileApi.saveConfigYaml(next,await configFileApi.fetchConfigYaml());
  assert.equal(writes,1);
});

test('Codex video checks the capability on the save snapshot, including source edits', async () => {
  apiClient.setConfig({apiBase: 'https://example.invalid', managementKey: 'fixture'});
  const enabled = canonical + 'multimedia: {codex-video: true}\n';
  let supported = false, writes = 0;
  instance.defaults.adapter = async config => {
    if (config.method === 'put') {
      writes++;
      assert.equal(config.headers.get('If-Match'), revision);
    }
    const reply = response(config, canonical);
    if (supported) reply.headers['x-cpa-codex-video'] = '1';
    return reply;
  };
  const old = await configFileApi.fetchConfigYaml();
  assert.equal(old.supportsCodexVideo, false);
  assert.equal(old.supportsRawYaml, false);
  await assert.rejects(configFileApi.saveConfigYaml(enabled, old));
  assert.equal(writes, 0);
  supported = true;
  const current = await configFileApi.fetchConfigYaml();
  assert.equal(current.supportsCodexVideo, true);
  await configFileApi.saveConfigYaml(enabled, current);
  assert.equal(writes, 1);
});

test('raw YAML is a separate binary download, bound to the active connection and server header', async () => {
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'fixture' });
  const original = new Blob(['# preserved\r\nconfig-version: 8\r\n---\r\n[invalid']);
  let raw = true, switchOnResponse = false, requests = 0;
  instance.defaults.adapter = async config => {
    requests++;
    assert.equal(config.method, 'get');
    assert.equal(config.url, '/config.yaml');
    assert.equal(config.params.raw, true);
    assert.equal(config.responseType, 'blob');
    const reply = response(config, original);
    if (raw) reply.headers['x-cpa-config-raw'] = '1';
    if (switchOnResponse) apiClient.setConfig({ apiBase: 'https://next.invalid', managementKey: 'next' });
    return reply;
  };
  const generation = apiClient.getConnectionGeneration();
  assert.equal(await configFileApi.downloadStoredYaml(generation), original);
  raw = false;
  await assert.rejects(configFileApi.downloadStoredYaml(generation));
  raw = true;
  switchOnResponse = true;
  await assert.rejects(configFileApi.downloadStoredYaml(generation));
  await assert.rejects(configFileApi.downloadStoredYaml(generation));
  assert.equal(requests, 3);
});


test('an updated diff or a 412/428 requires another review before a conditional write', async () => {
  const { saveReviewedConfig } = await vite.ssrLoadModule('/src/components/config/configDraftYaml.ts');
  apiClient.setConfig({ apiBase: 'https://example.invalid', managementKey: 'synthetic' });
  const draft = canonical.replace('8317', '8320');
  const writes = [];
  let conflict;
  instance.defaults.adapter = async config => {
    if (config.method === 'put') {
      writes.push([config.data, config.headers.get('If-Match')]);
      if (conflict) {
        throw new AxiosError('Conflict', 'ERR_BAD_REQUEST', config, null, {
          ...response(config, {}), status: conflict,
        });
      }
    }
    return response(config, canonical);
  };
  const snapshot = await configFileApi.fetchConfigYaml();
  for (const changed of [
    { ...snapshot, revision: `"${'b'.repeat(64)}"` },
    { ...snapshot, content: canonical + '# changed\n' },
  ]) {
    assert.equal(await saveReviewedConfig(draft, snapshot, changed), 'baseline_changed');
  }
  await assert.rejects(
    saveReviewedConfig(draft, snapshot, { ...snapshot, generation: snapshot.generation + 1 }),
    /connection changed/
  );
  assert.equal(writes.length, 0);
  for (const status of [412, 428]) {
    writes.length = 0;
    conflict = status;
    const notice = await saveReviewedConfig(draft, snapshot, snapshot);
    assert.equal(notice, 'revision_conflict');
    assert.deepEqual(writes, [[draft, revision]]);
    conflict = undefined;
    const next = await configFileApi.fetchConfigYaml();
    const refreshed = await saveReviewedConfig(draft, snapshot, next, notice);
    assert.equal(refreshed, 'baseline_changed');
    assert.equal(writes.length, 1);
    assert.equal(await saveReviewedConfig(draft, next, next, refreshed), 'saved');
    assert.deepEqual(writes, [[draft, revision], [draft, revision]]);
  }
});

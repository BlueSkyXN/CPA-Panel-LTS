import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

const originalWindow = globalThis.window;
globalThis.window = new EventTarget();

const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

const { createProviderRecentRequestsCacheController } = await vite.ssrLoadModule(
  '/src/components/providers/hooks/useProviderRecentRequests.ts'
);
const { apiClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const { apiKeyUsageApi } = await vite.ssrLoadModule('/src/services/api/apiKeyUsage.ts');

test.after(async () => {
  await vite.close();
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
});

test('reuses recent-request cache only within the same connection scope', () => {
  const controller = createProviderRecentRequestsCacheController();
  const first = controller.forScope('https://server.example.test', 'key-a');

  assert.equal(controller.forScope('https://server.example.test', 'key-a'), first);
  assert.notEqual(controller.forScope('https://server.example.test', 'key-a', 1), first);
  const second = controller.forScope('https://server.example.test', 'key-a', 1);
  assert.notEqual(controller.forScope('https://server.example.test', 'key-b', 1), second);
});

test('accepts an empty usage map and the Core recent-request response', async (t) => {
  const entry = { success: 3, failed: 1, recent_requests: [{ success: 0, failed: 1 }] };
  const get = t.mock.method(apiClient, 'get', async () => ({}));
  assert.deepEqual(await apiKeyUsageApi.getUsage(), {});
  for (const value of [entry, { success: '0', failed: 0, recentRequests: [] }]) {
    const data = { codex: { '|fixture': value } };
    get.mock.mockImplementation(async () => data);
    assert.deepEqual(await apiKeyUsageApi.getUsage(), data);
  }
});

test('rejects malformed successful responses before replacing cached traffic', async (t) => {
  const entry = { success: 0, failed: 0, recent_requests: [] };
  const get = t.mock.method(apiClient, 'get');
  for (const payload of [
    '<html>Login required</html>', null, [], { error: 'unavailable' }, { error: {} },
    { codex: null }, { codex: [] }, { codex: { '|fixture': null } },
    { codex: { '|fixture': entry, '|other': {} } },
    { codex: { '|fixture': { ...entry, success: -1 } } },
    { codex: { '|fixture': { ...entry, recent_requests: null } } },
    { codex: { '|fixture': { ...entry, recent_requests: [{ success: 'oops', failed: 0 }] } } },
    { codex: { '|fixture': { ...entry, recent_requests: [null] } } },
  ]) {
    get.mock.mockImplementation(async () => payload);
    await assert.rejects(apiKeyUsageApi.getUsage(), TypeError);
  }
});

test('late writes to an old connection cannot populate the current cache', async () => {
  const controller = createProviderRecentRequestsCacheController();
  const serverA = controller.forScope('https://server-a.example.test', 'key-a');
  serverA.cachedUsageByProvider = new Map([['provider-a', new Map()]]);
  serverA.cachedAt = Date.now();
  serverA.inFlightRequest = Promise.resolve(serverA.cachedUsageByProvider);

  const serverB = controller.forScope('https://server-b.example.test', 'key-b');
  serverA.cachedUsageByProvider = new Map([['late-provider-a', new Map()]]);
  await serverA.inFlightRequest;

  assert.equal(controller.forScope('https://server-b.example.test', 'key-b'), serverB);
  assert.equal(serverB.cachedUsageByProvider.size, 0);
  assert.equal(serverB.cachedAt, 0);
  assert.equal(serverB.inFlightRequest, null);
});

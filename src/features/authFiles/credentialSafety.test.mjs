import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: path.resolve('vite.config.ts'),
  logLevel: 'silent',
  server: { middlewareMode: true },
  appType: 'custom',
});

test.after(async () => {
  await vite.close();
});

const { apiClient } = await vite.ssrLoadModule('/src/services/api/client.ts');
const { authFilesApi, normalizeAuthFilesResponse } = await vite.ssrLoadModule(
  '/src/services/api/authFiles.ts'
);
const { downloadAuthFiles } = await vite.ssrLoadModule(
  '/src/features/authFiles/downloadActions.ts'
);
const { guardDocumentExit } = await vite.ssrLoadModule('/src/hooks/useUnsavedChangesGuard.ts');
const { buildOpenAIConfig } = await vite.ssrLoadModule(
  '/src/features/providers/useProviderWorkbench.ts'
);
const { readProvidersWorkbenchUiState } = await vite.ssrLoadModule(
  '/src/features/providers/uiState.ts'
);

test('uploadFiles requires an explicit upload receipt for multi-file batches', async () => {
  const origPostForm = apiClient.postForm;
  const files = ['a.json', 'b.json'].map((name) => new File(['{}'], name));
  try {
    apiClient.postForm = async () => '<html>Sign in</html>';
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    apiClient.postForm = async () => ({ status: 'ok' });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    const single = await authFilesApi.uploadFiles([files[0]]);
    assert.deepEqual(single, { status: 'ok', uploaded: 1, files: ['a.json'], failed: [] });

    const partial = {
      status: 'partial',
      uploaded: 1,
      files: ['a.json'],
      failed: [{ name: 'b.json', error: 'busy' }],
    };
    apiClient.postForm = async () => partial;
    assert.deepEqual(await authFilesApi.uploadFiles(files), partial);
  } finally {
    apiClient.postForm = origPostForm;
  }
});

test('deleteFiles confirms only requested non-failed names and never infers multi-file ok', async () => {
  const origDelete = apiClient.delete;
  try {
    apiClient.delete = async () => ({ status: 'ok' });
    assert.deepEqual(await authFilesApi.deleteFiles(['only.json']), {
      status: 'ok',
      deleted: 1,
      files: ['only.json'],
      failed: [],
    });

    const multiUnconfirmed = await authFilesApi.deleteFiles(['a.json', 'b.json']);
    assert.deepEqual(multiUnconfirmed.files, []);
    assert.equal(multiUnconfirmed.deleted, 0);

    apiClient.delete = async () => ({
      status: 'partial',
      deleted: 2,
      files: ['a.json', 'unexpected.json'],
      failed: [{ name: 'b.json', error: 'busy' }],
    });
    const partial = await authFilesApi.deleteFiles(['a.json', 'b.json']);
    assert.deepEqual(partial.files, ['a.json']);
    assert.equal(partial.deleted, 1);
  } finally {
    apiClient.delete = origDelete;
  }
});

test('normalizeAuthFilesResponse rejects malformed inventories instead of returning empty', () => {
  for (const invalid of ['<html></html>', {}, { files: null }, { files: [{}] }]) {
    assert.throws(() => normalizeAuthFilesResponse(invalid), TypeError);
  }
  assert.deepEqual(normalizeAuthFilesResponse({ files: [] }).files, []);
});

test('downloadAuthFiles stops immediately and delivers nothing after a connection change', async () => {
  const origDownload = authFilesApi.download;
  for (const fails of [false, true]) {
    let resolveGate;
    let rejectGate;
    const gate = new Promise((res, rej) => {
      resolveGate = res;
      rejectGate = rej;
    });
    let calls = 0;
    const delivered = [];
    authFilesApi.download = async () => {
      calls++;
      return gate;
    };
    try {
      const pending = downloadAuthFiles(['first.json', 'second.json'], (item) =>
        delivered.push(item)
      );
      apiClient.setConfig({ apiBase: 'https://other.invalid', managementKey: 'synthetic-key' });
      if (fails) rejectGate(new Error('old error'));
      else resolveGate(new Blob(['synthetic']));
      assert.equal(await pending, null);
      assert.equal(calls, 1);
      assert.deepEqual(delivered, []);
    } finally {
      authFilesApi.download = origDownload;
      apiClient.setConfig({ apiBase: '', managementKey: '' });
    }
  }
});

test('guardDocumentExit attaches beforeunload only for enabled dirty drafts', () => {
  const location = { pathname: '/config', search: '', hash: '', state: null, key: 'a' };
  const fire = (target) => {
    const ev = new Event('beforeunload', { cancelable: true });
    Object.defineProperty(ev, 'returnValue', { value: '', writable: true });
    target.dispatchEvent(ev);
    return ev;
  };
  const target = new EventTarget();
  assert.equal(guardDocumentExit(target, false, true, location), undefined);
  assert.equal(guardDocumentExit(target, true, false, location), undefined);
  assert.equal(fire(target).defaultPrevented, false);

  const cleanup = guardDocumentExit(target, true, true, location);
  const blocked = fire(target);
  assert.equal(blocked.defaultPrevented, true);
  assert.ok(blocked.returnValue);
  cleanup?.();
  assert.equal(fire(target).defaultPrevented, false);

  const pathCleanup = guardDocumentExit(
    target,
    true,
    ({ currentLocation, nextLocation }) => currentLocation.pathname !== nextLocation.pathname,
    location
  );
  assert.equal(fire(target).defaultPrevented, true);
  pathCleanup?.();
});

test('buildOpenAIConfig never restores deleted credentials from blank rows by index', () => {
  const existing = {
    name: 'fixture',
    baseUrl: 'https://example.invalid',
    apiKeyEntries: [{ apiKey: 'synthetic-a' }, { apiKey: 'synthetic-b' }],
  };
  const config = buildOpenAIConfig(
    {
      name: 'fixture',
      baseUrl: 'https://example.invalid',
      prefix: '',
      headers: [],
      models: [],
      apiKeyEntries: [
        { apiKey: '', existingApiKey: 'synthetic-a', sourceIndex: 0, proxyUrl: '' },
        { apiKey: '   ', proxyUrl: '' },
      ],
    },
    existing
  );
  assert.deepEqual(
    config.apiKeyEntries.map((entry) => entry.apiKey),
    ['synthetic-a']
  );
});

test('providers workbench UI state leaves activeBrand unset until the user picks one', () => {
  assert.equal(readProvidersWorkbenchUiState().activeBrand, null);
});

test('all required CSS custom properties referenced in src have definitions', () => {
  const defined = new Set();
  const required = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(scss|css|ts|tsx)$/.test(entry.name) || entry.name.includes('.test.')) continue;
      const src = fs.readFileSync(full, 'utf8');
      const defs = /\.s?css$/.test(entry.name)
        ? [/(?<![\w-])(--[\w-]+)\s*:/g]
        : [/['"](--[\w-]+)['"]\s*:/g, /\.setProperty\(\s*['"`](--[\w-]+)['"`]\s*,/g];
      for (const re of defs) {
        for (const [, name] of src.matchAll(re)) defined.add(name);
      }
      for (const [, name] of src.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
        if (!required.has(name)) required.set(name, path.relative(process.cwd(), full));
      }
    }
  };
  walk(path.join(process.cwd(), 'src'));
  const missing = [...required].filter(([name]) => !defined.has(name));
  assert.deepEqual(missing, []);
});

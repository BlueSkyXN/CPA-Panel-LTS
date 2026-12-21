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
const { authFilesApi, credentialUploadCollisionKey, normalizeAuthFilesResponse } = await vite.ssrLoadModule(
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

test('v8 credential listing and patch preserve an explicit false HTTP-to-WebSocket override', async () => {
  const entry = normalizeAuthFilesResponse({ files: [{ name: 'sample.json', http_to_websockets: false }] }).files[0];
  assert.equal(entry.http_to_websockets, false);
  const original = apiClient.patch;
  try {
    apiClient.patch = async (url, data) => ({ url, data });
    for (const value of [false, true, null]) {
      const result = await authFilesApi.patchFields(entry.name, { http_to_websockets: value });
      assert.deepEqual(result, {
        url: '/credentials/fields',
        data: { name: 'sample.json', http_to_websockets: value },
      });
    }
  } finally {
    apiClient.patch = original;
  }
});

test('upload collisions use the submitted basename without changing the multipart filename', async () => {
  const key = credentialUploadCollisionKey;
  assert.equal(key('folder/SAMPLE.json'), key(' sample.JSON '));
  assert.equal(key('dir\\Cafe\u0301.json'), key('CAFÉ.json'));
  assert.notEqual(key('sample-a.json'), key('sample-b.json'));
  const original = apiClient.postForm;
  try {
    apiClient.postForm = async (_path, data) => {
      assert.equal(data.get('file').name, 'SAMPLE.json');
      return { status: 'ok' };
    };
    const result = await authFilesApi.uploadFiles([new File(['{}'], 'SAMPLE.json')]);
    assert.deepEqual(result.files, ['SAMPLE.json']);
  } finally {
    apiClient.postForm = original;
  }
});

test('multipart filenames cannot be changed by browser escaping, even via the shared save path', async (t) => {
  const sent = t.mock.method(apiClient, 'postForm', async () => ({ status: 'ok' }));
  const file = (name) => new File(['{}'], name);
  for (const name of ['demo"name.json', 'demo\rname.json', 'demo\nname.json']) {
    await assert.rejects(authFilesApi.uploadFiles([file('valid.json'), file(name)]), TypeError);
    await assert.rejects(authFilesApi.saveJsonObject(name, {}), TypeError);
  }
  assert.equal(sent.mock.callCount(), 0);
  for (const name of ['demo%22name.json', '账户 Café + 10%.json']) {
    assert.deepEqual((await authFilesApi.uploadFiles([file(name)])).files, [name]);
    assert.equal(sent.mock.calls.at(-1).arguments[1].get('file').name, name);
  }
});

test('upload requires a complete inventory and preserves distinct case-sensitive entries', async () => {
  const original = apiClient.get;
  try {
    for (const payload of [
      null, {}, { files: [{}] }, { files: [], error: 'failed' }, { status: 'error', files: [] },
      { files: [], has_more: true }, { files: [], total: 2 }, { files: [], page: 2 },
      { files: [], ok: false },
    ]) {
      apiClient.get = async () => payload;
      await assert.rejects(authFilesApi.listUploadNames(), TypeError);
    }
    apiClient.get = async (path) => {
      assert.equal(path, '/credentials');
      return { files: [{ name: 'SAMPLE.json' }, { name: 'sample.json' }], total: 2 };
    };
    assert.deepEqual((await authFilesApi.listUploadNames()).sort(), ['SAMPLE.json', 'sample.json']);
  } finally {
    apiClient.get = original;
  }
});

test('upload attributes each multipart result once, including duplicate basenames in a partial receipt', async () => {
  const original = apiClient.postForm;
  const files = ['one/dup.json', 'two\\dup.json', 'third.json'].map((name) => new File(['{}'], name));
  const receipt = {
    status: 'partial', uploaded: 2, files: ['dup.json', 'third.json'],
    failed: [{ name: 'dup.json', error: 'invalid' }],
  };
  let calls = 0;
  try {
    apiClient.postForm = async (path, data) => {
      calls++;
      assert.equal(path, '/credentials');
      assert.deepEqual(data.getAll('file').map(file => file.name), ['dup.json', 'dup.json', 'third.json']);
      return receipt;
    };
    assert.deepEqual(await authFilesApi.uploadFiles(files), receipt);
    assert.equal(calls, 1);
    for (const names of [['dup.json', 'dup.json'], ['third.json', 'third.json'], ['third.json']]) {
      apiClient.postForm = async () => ({ ...receipt, files: names, uploaded: names.length });
      await assert.rejects(authFilesApi.uploadFiles(files), TypeError);
    }
  } finally {
    apiClient.postForm = original;
  }
});

test('uploadFiles strictly validates receipt status, names, duplicates, overlap, and single-file shorthand', async () => {
  const origPostForm = apiClient.postForm;
  const files = ['a.json', 'b.json'].map((name) => new File(['{}'], name));
  try {
    // Reject HTML / malformed / missing list for multi-file batches
    apiClient.postForm = async () => '<html>Sign in</html>';
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    apiClient.postForm = async () => ({ status: 'ok' });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    // Reject unknown filename in succeeded list (requested a.json, b.json -> got a.json, c.json)
    apiClient.postForm = async () => ({
      status: 'ok',
      uploaded: 2,
      files: ['a.json', 'c.json'],
    });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    // Reject duplicate filename in succeeded list (requested a.json, b.json -> got a.json, a.json)
    apiClient.postForm = async () => ({
      status: 'ok',
      uploaded: 2,
      files: ['a.json', 'a.json'],
    });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    // Reject filename appearing in BOTH succeeded and failed lists
    apiClient.postForm = async () => ({
      status: 'partial',
      uploaded: 1,
      files: ['a.json'],
      failed: [{ name: 'a.json', error: 'conflict' }],
    });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    // Reject unknown filename in failed list
    apiClient.postForm = async () => ({
      status: 'partial',
      uploaded: 1,
      files: ['a.json'],
      failed: [{ name: 'c.json', error: 'unknown' }],
    });
    await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);

    // Reject status mismatch (error status or ok with failures or partial with no failures)
    for (const badReceipt of [
      { status: 'error', uploaded: 2, files: ['a.json', 'b.json'] },
      { status: 'ok', uploaded: 1, files: ['a.json'], failed: [{ name: 'b.json', error: 'e' }] },
      { status: 'partial', uploaded: 2, files: ['a.json', 'b.json'], failed: [] },
      { status: 'partial', uploaded: 1, files: ['a.json'], failed: [{ error: 'missing name' }] },
      { status: 'error' },
    ]) {
      apiClient.postForm = async () => badReceipt;
      await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);
    }

    // Preserve Core single-file shorthand `{ status: 'ok' }`
    apiClient.postForm = async () => ({ status: 'ok' });
    const single = await authFilesApi.uploadFiles([files[0]]);
    assert.deepEqual(single, { status: 'ok', uploaded: 1, files: ['a.json'], failed: [] });

    // Single-file `{ status: 'error' }` and contradictory shorthand payloads must be rejected
    for (const badSingle of [
      { status: 'error' },
      { status: 'ok', error: 'synthetic failure' },
      { status: 'ok', error: '' },
      { status: 'ok', message: 'failed' },
      { status: 'ok', deleted: 0 },
      { status: 'ok', uploaded: 0 },
      { status: 'ok', ok: false },
    ]) {
      apiClient.postForm = async () => badSingle;
      await assert.rejects(() => authFilesApi.uploadFiles([files[0]]), TypeError);
    }

    // Batch receipt carrying top-level `error` or opposite count field must be rejected
    for (const badContradictoryBatch of [
      { status: 'ok', uploaded: 2, files: ['a.json', 'b.json'], error: 'synthetic failure' },
      { status: 'ok', uploaded: 2, files: ['a.json', 'b.json'], deleted: 0 },
    ]) {
      apiClient.postForm = async () => badContradictoryBatch;
      await assert.rejects(() => authFilesApi.uploadFiles(files), TypeError);
    }

    // Valid full-success multi-file receipt
    apiClient.postForm = async () => ({
      status: 'ok',
      uploaded: 2,
      files: ['a.json', 'b.json'],
    });
    assert.deepEqual(await authFilesApi.uploadFiles(files), {
      status: 'ok',
      uploaded: 2,
      files: ['a.json', 'b.json'],
      failed: [],
    });

    // Valid partial multi-file receipt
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

test('deleteFiles strictly validates status, requested names, duplicates, overlap, and single-file shorthand', async () => {
  const origDelete = apiClient.delete;
  try {
    // Preserve Core single-file shorthand `{ status: 'ok' }`
    apiClient.delete = async () => ({ status: 'ok' });
    assert.deepEqual(await authFilesApi.deleteFiles(['only.json']), {
      status: 'ok',
      deleted: 1,
      files: ['only.json'],
      failed: [],
    });

    // Reject single-file `{ status: 'error' }` and contradictory shorthand payloads
    for (const badSingle of [
      { status: 'error' },
      { status: 'ok', error: 'synthetic failure' },
      { status: 'ok', error: '' },
      { status: 'ok', message: 'failed' },
      { status: 'ok', uploaded: 0 },
      { status: 'ok', deleted: 0 },
      { status: 'ok', ok: false },
    ]) {
      apiClient.delete = async () => badSingle;
      await assert.rejects(() => authFilesApi.deleteFiles(['only.json']), TypeError);
    }

    // Reject batch delete receipt carrying top-level `error` or opposite count field
    for (const badContradictoryBatch of [
      { status: 'ok', deleted: 2, files: ['a.json', 'b.json'], error: 'synthetic failure' },
      { status: 'ok', deleted: 2, files: ['a.json', 'b.json'], uploaded: 0 },
    ]) {
      apiClient.delete = async () => badContradictoryBatch;
      await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);
    }

    // Reject multi-file shorthand without files/deleted
    apiClient.delete = async () => ({ status: 'ok' });
    await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);

    // Reject HTTP 200 with `status: 'error'` even when `deleted` & `files` match requested names!
    apiClient.delete = async () => ({
      status: 'error',
      deleted: 2,
      files: ['a.json', 'b.json'],
    });
    await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);

    // Reject unknown filename in deleted files
    apiClient.delete = async () => ({
      status: 'partial',
      deleted: 2,
      files: ['a.json', 'unexpected.json'],
      failed: [{ name: 'b.json', error: 'busy' }],
    });
    await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);

    // Reject duplicate filename in deleted files
    apiClient.delete = async () => ({
      status: 'ok',
      deleted: 2,
      files: ['a.json', 'a.json'],
    });
    await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);

    // Reject overlap between deleted files and failed list
    apiClient.delete = async () => ({
      status: 'partial',
      deleted: 1,
      files: ['a.json'],
      failed: [{ name: 'a.json', error: 'busy' }],
    });
    await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);

    // Reject status contradicting count/failures
    for (const badReceipt of [
      { status: 'ok', deleted: 1, files: ['a.json'], failed: [{ name: 'b.json', error: 'busy' }] },
      { status: 'partial', deleted: 2, files: ['a.json', 'b.json'], failed: [] },
      { status: 'ok', deleted: 1, files: ['a.json', 'b.json'] },
      '<html>error</html>',
    ]) {
      apiClient.delete = async () => badReceipt;
      await assert.rejects(() => authFilesApi.deleteFiles(['a.json', 'b.json']), TypeError);
    }

    // Valid full delete receipt
    apiClient.delete = async () => ({
      status: 'ok',
      deleted: 2,
      files: ['a.json', 'b.json'],
    });
    assert.deepEqual(await authFilesApi.deleteFiles(['a.json', 'b.json']), {
      status: 'ok',
      deleted: 2,
      files: ['a.json', 'b.json'],
      failed: [],
    });

    // Valid partial delete receipt
    const partial = {
      status: 'partial',
      deleted: 1,
      files: ['a.json'],
      failed: [{ name: 'b.json', error: 'busy' }],
    };
    apiClient.delete = async () => partial;
    assert.deepEqual(await authFilesApi.deleteFiles(['a.json', 'b.json']), partial);

    // Valid all-failed partial delete receipt
    const allFailed = {
      status: 'partial',
      deleted: 0,
      files: [],
      failed: [
        { name: 'a.json', error: 'locked' },
        { name: 'b.json', error: 'locked' },
      ],
    };
    apiClient.delete = async () => allFailed;
    assert.deepEqual(await authFilesApi.deleteFiles(['a.json', 'b.json']), allFailed);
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

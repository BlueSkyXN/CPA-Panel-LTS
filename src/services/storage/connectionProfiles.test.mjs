import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createServer } from 'vite';

const storage = () => {
  const values = new Map();
  return {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
    clear: () => values.clear(),
  };
};
globalThis.localStorage = storage();
globalThis.sessionStorage = storage();
globalThis.window = Object.assign(new EventTarget(), {
  location: { host: 'example.test', reload() {} },
});
const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});
const profiles = await vite.ssrLoadModule('/src/services/storage/connectionProfiles.ts');
const runtime = await vite.ssrLoadModule('/src/services/connectionRuntime.ts');
const { obfuscatedStorage } = await vite.ssrLoadModule('/src/services/storage/secureStorage.ts');
const { STORAGE_KEY_AUTH } = await vite.ssrLoadModule('/src/utils/constants.ts');
const lifecycle = await vite.ssrLoadModule('/src/services/connectionSession.ts');
test.after(() => vite.close());
test.beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

test('partial browser mocks are not mistaken for managed connection frames', () => {
  const original = globalThis.window;
  try {
    for (const mock of [undefined, new EventTarget(), { location: { search: '' } }, { parent: {} }]) {
      globalThis.window = mock;
      assert.equal(runtime.isConnectionFrame(), false);
    }
    const top = { location: { search: '?cpa-session=synthetic' } };
    top.parent = top;
    globalThis.window = top;
    assert.equal(runtime.isConnectionFrame(), false);
    globalThis.window = { parent: {}, location: { search: '?cpa-session=synthetic' } };
    assert.equal(runtime.isConnectionFrame(), true);
  } finally {
    globalThis.window = original;
  }
});

test('legacy migration preserves opt-in and removes duplicate credential storage', () => {
  obfuscatedStorage.setItem(STORAGE_KEY_AUTH, {
    state: {
      apiBase: 'https://a.example.test',
      managementKey: 'synthetic-key',
      rememberPassword: true,
    },
    version: 1,
  });
  localStorage.setItem('isLoggedIn', 'true');
  profiles.migrateLegacyConnection();
  assert.equal(profiles.readProfiles().length, 1);
  assert.equal(profiles.readProfiles()[0].managementKey, 'synthetic-key');
  assert.equal(localStorage.getItem(STORAGE_KEY_AUTH), null);
  assert.equal(sessionStorage.getItem('isLoggedIn'), 'true');
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.managementKey, 'synthetic-key');
  profiles.migrateLegacyConnection();
  assert.equal(profiles.readProfiles().length, 1);
});

test('opt-out migration, forgetting and deleting never retain a saved key', () => {
  obfuscatedStorage.setItem(STORAGE_KEY_AUTH, {
    state: {
      apiBase: 'https://a.example.test',
      managementKey: 'synthetic-key',
      rememberPassword: false,
    },
  });
  profiles.migrateLegacyConnection();
  const profile = profiles.readProfiles()[0];
  assert.equal(profile.managementKey, undefined);
  profiles.saveProfile({ ...profile, managementKey: 'synthetic-key', rememberPassword: true });
  profiles.saveProfile({ ...profile, managementKey: '', rememberPassword: true });
  assert.equal(profiles.readProfiles()[0].managementKey, '');
  profiles.deleteProfile(profile.id);
  assert.deepEqual(profiles.readProfiles(), []);
});

test('handoff is consumed once and each tab restores its own profile', () => {
  const a = {
    id: 'a',
    name: 'A',
    apiBase: 'https://a.example.test',
    environment: '',
    rememberPassword: false,
  };
  const b = {
    ...a,
    id: 'b',
    name: 'B',
    apiBase: 'https://b.example.test',
    rememberPassword: true,
    managementKey: 'synthetic-b',
  };
  profiles.saveProfile(a);
  profiles.saveProfile(b);
  const tabA = sessionStorage;
  profiles.prepareHandoff(a, 'synthetic-a', '/usage');
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.managementKey, 'synthetic-a');
  assert.equal(sessionStorage.getItem('cpa-connection-handoff-v1'), null);
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.managementKey, '');
  globalThis.sessionStorage = storage();
  profiles.prepareHandoff(b, 'synthetic-b', '/config', 'a');
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.profileId, 'b');
  globalThis.sessionStorage = tabA;
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.profileId, 'a');
});

test('corrupt storage and expired handoff do not restore secrets', () => {
  localStorage.setItem(profiles.PROFILES_KEY, 'invalid');
  assert.deepEqual(profiles.readProfiles(), []);
  sessionStorage.setItem(profiles.TAB_SESSION_KEY, '{');
  assert.equal(profiles.tabAuthStorage.getItem(), null);
  const a = {
    id: 'a',
    name: 'A',
    apiBase: 'https://a.example.test',
    environment: '',
    rememberPassword: false,
  };
  profiles.saveProfile(a);
  profiles.tabAuthStorage.setItem(
    '',
    JSON.stringify({
      state: { profileId: a.id, apiBase: a.apiBase, rememberPassword: false },
      version: 1,
    })
  );
  profiles.prepareHandoff(a, 'synthetic', '/');
  sessionStorage.setItem(
    'cpa-connection-handoff-v1',
    JSON.stringify({ profileId: 'a', managementKey: 'expired', expiresAt: 0 })
  );
  assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.managementKey, '');
});

test('target URLs and route restoration exclude credentials and resource identities', () => {
  assert.throws(() => profiles.validateConnectionBase('https://user:secret@example.test'));
  assert.throws(() => profiles.validateConnectionBase('https://example.test/?key=secret'));
  assert.equal(lifecycle.safeSessionPath('/usage?source=a'), '/usage');
  assert.equal(lifecycle.safeSessionPath('/ai-providers/legacy/openai/2'), '/ai-providers');
  assert.equal(lifecycle.safeSessionPath('/plugin-pages/a/1'), '/core');
  assert.equal(lifecycle.safeSessionPath('//external.example'), '/core');
});

test('top-level page routes survive session path restoration', async () => {
  // A new first-class page must also be listed in safeSessionPath; otherwise a
  // resident session or connection handoff silently drops the user back to /core.
  const source = await readFile(new URL('../../router/MainRoutes.tsx', import.meta.url), 'utf8');
  const pages = new Set(
    source
      .split(/\{\s*path:/)
      .slice(1)
      .map((entry) => entry.split('\n').slice(0, 12).join('\n'))
      .filter((entry) => !entry.includes('<Navigate'))
      .map((entry) => /^\s*'(\/[a-z-]+)'/.exec(entry)?.[1])
      .filter((path) => path && path !== '/')
  );
  assert.ok(pages.has('/usage'), [...pages]);
  for (const path of ['/flow-control', '/analytics', '/analytics/observability', '/analytics/live-requests', '/analytics/resources', '/analytics/flow', '/analytics/flow/config']) {
    assert.equal(lifecycle.safeSessionPath(path), path, `${path} is not restorable`);
  }
  for (const path of pages) {
    assert.equal(lifecycle.safeSessionPath(path), path, `${path} is not restorable`);
  }
});

test('session leave guards and pending writes have explicit lifetimes', () => {
  const remove = lifecycle.registerSessionLeaveCheck(() => true);
  assert.equal(lifecycle.hasSessionChanges(), true);
  remove();
  assert.equal(lifecycle.hasSessionChanges(), false);
  const finish = lifecycle.beginSessionWrite();
  assert.equal(lifecycle.hasActiveWrites(), true);
  finish();
  assert.equal(lifecycle.hasActiveWrites(), false);
});

test('editing a shared profile address cannot send its new key to the old tab address', () => {
  const a = {
    id: 'a',
    name: 'A',
    apiBase: 'https://a.example.test',
    environment: '',
    rememberPassword: true,
    managementKey: 'synthetic-a',
  };
  profiles.saveProfile(a);
  profiles.prepareHandoff(a, 'synthetic-a', '/');
  profiles.tabAuthStorage.getItem();
  profiles.saveProfile({ ...a, apiBase: 'https://b.example.test', managementKey: 'synthetic-b' });
  const state = JSON.parse(profiles.tabAuthStorage.getItem()).state;
  assert.equal(state.apiBase, a.apiBase);
  assert.equal(state.managementKey, '');
});

test('handoff remains authoritative after old response callbacks or logout before reload', async () => {
  const { useAuthStore } = await vite.ssrLoadModule('/src/stores/useAuthStore.ts');
  const target = {
    id: 'b',
    name: 'B',
    apiBase: 'https://b.example.test',
    environment: '',
    rememberPassword: false,
  };
  profiles.saveProfile(target);
  for (const lateAction of [
    () => useAuthStore.getState().updateServerVersion('old-A'),
    () => useAuthStore.getState().logout(),
  ]) {
    useAuthStore.setState({
      profileId: 'a',
      apiBase: 'https://a.example.test',
      managementKey: 'synthetic-a',
      rememberPassword: true,
      isAuthenticated: true,
    });
    profiles.prepareHandoff(target, 'synthetic-b', '/usage', 'a');
    lateAction();
    const restored = JSON.parse(profiles.tabAuthStorage.getItem()).state;
    assert.equal(restored.profileId, 'b');
    assert.equal(restored.apiBase, target.apiBase);
    assert.equal(restored.managementKey, 'synthetic-b');
    assert.equal(sessionStorage.getItem('isLoggedIn'), 'true');
    assert.equal(sessionStorage.getItem('cpa-session-path'), '/usage');
    assert.equal(sessionStorage.getItem('cpa-previous-profile'), 'a');
    assert.equal(sessionStorage.getItem('cpa-connection-handoff-v1'), null);
    assert.equal(JSON.parse(profiles.tabAuthStorage.getItem()).state.managementKey, '');
  }
});

for (const authorized of [true, false]) {
  test(`managed frame ${authorized ? 'uses its own in-memory credentials' : 'fails closed without a matching host session'}`, async () => {
    const previousWindow = globalThis.window;
    const isolated = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
    sessionStorage.setItem(profiles.TAB_SESSION_KEY, JSON.stringify({ state: { profileId: 'other-tab', managementKey: 'synthetic-other' }, version: 1 }));
    const original = sessionStorage.getItem(profiles.TAB_SESSION_KEY);
    globalThis.window = Object.assign(new EventTarget(), {
      location: { host: 'example.test', search: '?cpa-session=frame-a' },
      parent: { __cpaConnectionHost: {
        bootstrap: (id, source) => authorized && id === 'frame-a' && source === globalThis.window ? {
          profile: { id: 'a', name: 'A', apiBase: 'https://a.example.test', environment: '', rememberPassword: false },
          managementKey: 'synthetic-frame-a',
        } : null,
      } },
    });
    try {
      const module = await isolated.ssrLoadModule('/src/services/storage/connectionProfiles.ts');
      const runtime = await isolated.ssrLoadModule('/src/services/connectionRuntime.ts');
      const restored = module.tabAuthStorage.getItem();
      if (authorized) {
        assert.equal(JSON.parse(restored).state.profileId, 'a');
        assert.equal(JSON.parse(restored).state.managementKey, 'synthetic-frame-a');
        module.tabAuthStorage.setItem('', JSON.stringify({ state: { profileId: 'a' }, version: 1 }));
      } else assert.equal(restored, null);
      assert.equal(runtime.sessionWasLoggedIn(), authorized);
      runtime.setSessionLoggedIn(true);
      assert.equal(sessionStorage.getItem('isLoggedIn'), null);
      module.tabAuthStorage.removeItem();
      assert.equal(module.tabAuthStorage.getItem(), null);
      assert.equal(sessionStorage.getItem(profiles.TAB_SESSION_KEY), original);
    } finally {
      globalThis.window = previousWindow;
      await isolated.close();
    }
  });
}

test('multi-instance preference defaults to off and only stores an explicit opt-in', () => {
  assert.equal(localStorage.getItem(profiles.MULTI_INSTANCE_KEY), null);
  assert.equal(profiles.readMultiInstanceEnabled(), false);
  profiles.writeMultiInstanceEnabled(true);
  assert.equal(localStorage.getItem(profiles.MULTI_INSTANCE_KEY), 'true');
  assert.equal(profiles.readMultiInstanceEnabled(), true);
  profiles.writeMultiInstanceEnabled(false);
  assert.equal(localStorage.getItem(profiles.MULTI_INSTANCE_KEY), null);
  assert.equal(profiles.readMultiInstanceEnabled(), false);
});

test('resident lock defaults to off and clears on explicit re-entry', () => {
  assert.equal(localStorage.getItem(profiles.RESIDENT_LOCK_KEY), null);
  assert.equal(profiles.readResidentLock(), false);
  profiles.writeResidentLock(true);
  assert.equal(localStorage.getItem(profiles.RESIDENT_LOCK_KEY), 'true');
  assert.equal(profiles.readResidentLock(), true);
  profiles.writeResidentLock(false);
  assert.equal(localStorage.getItem(profiles.RESIDENT_LOCK_KEY), null);
  assert.equal(profiles.readResidentLock(), false);
});

test('browser storage denial degrades gracefully without throwing SecurityError', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const denied = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const deniedSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const securityError = () => {
    throw new DOMException('Storage access denied', 'SecurityError');
  };
  const crossRealmSecurityError = () => {
    const err = new Error('Cross-realm storage denied');
    err.name = 'SecurityError';
    throw err;
  };
  const { optionalLocalStorage, optionalSessionStorage } = await vite.ssrLoadModule(
    '/src/services/storage/optionalStorage.ts'
  );
  const { loadPriceProfileV3, savePriceProfileV3 } = await vite.ssrLoadModule(
    '/src/utils/usage/pricing/storage.ts'
  );
  const { readAuthFilesUiState, writeAuthFilesUiState } = await vite.ssrLoadModule(
    '/src/features/authFiles/uiState.ts'
  );
  const { readProvidersWorkbenchUiState, writeProvidersWorkbenchUiState } =
    await vite.ssrLoadModule('/src/features/providers/uiState.ts');

  try {
    for (const mode of ['local-only', 'session-only', 'both', 'cross-realm-both']) {
      const localThrow = mode === 'cross-realm-both' ? crossRealmSecurityError : securityError;
      const sessionThrow = mode === 'cross-realm-both' ? crossRealmSecurityError : securityError;
      if (mode === 'local-only' || mode === 'both' || mode === 'cross-realm-both') {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: localThrow });
      } else if (denied) {
        Object.defineProperty(globalThis, 'localStorage', denied);
        localStorage.clear();
      }
      if (mode === 'session-only' || mode === 'both' || mode === 'cross-realm-both') {
        Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: sessionThrow });
      } else if (deniedSession) {
        Object.defineProperty(globalThis, 'sessionStorage', deniedSession);
        sessionStorage.clear();
      }

      assert.deepEqual(profiles.readProfiles(), []);
      assert.equal(profiles.readMultiInstanceEnabled(), false);
      assert.equal(profiles.readResidentLock(), false);
      assert.doesNotThrow(() => profiles.writeMultiInstanceEnabled(true));
      assert.doesNotThrow(() => profiles.writeResidentLock(true));
      assert.doesNotThrow(() =>
        profiles.saveProfile({
          id: `denied-${mode}`,
          name: 'Denied',
          apiBase: 'https://denied.example.test',
          environment: '',
          rememberPassword: false,
        })
      );
      assert.equal(profiles.tabAuthStorage.getItem(), null);
      assert.doesNotThrow(() => profiles.tabAuthStorage.setItem('k', 'v'));
      assert.doesNotThrow(() => profiles.tabAuthStorage.removeItem());
      assert.equal(optionalLocalStorage.getItem('config-management:tab'), null);
      assert.doesNotThrow(() => optionalLocalStorage.setItem('config-management:tab', 'source'));
      assert.equal(optionalSessionStorage.getItem('cpa-connection-workspace-v1'), null);
      assert.doesNotThrow(() => optionalSessionStorage.setItem('cpa-connection-workspace-v1', '{}'));
      assert.equal(loadPriceProfileV3().source, 'default');
      assert.doesNotThrow(() => savePriceProfileV3(loadPriceProfileV3().profile));
      assert.doesNotThrow(() => readAuthFilesUiState());
      assert.doesNotThrow(() => writeAuthFilesUiState({ filter: 'all' }));
      assert.doesNotThrow(() => readProvidersWorkbenchUiState());
      assert.doesNotThrow(() => writeProvidersWorkbenchUiState({ activeBrand: 'gemini', filtersByBrand: {} }));
    }
  } finally {
    if (denied) Object.defineProperty(globalThis, 'localStorage', denied);
    if (deniedSession) Object.defineProperty(globalThis, 'sessionStorage', deniedSession);
  }

  // Guard: non-test production source outside optionalStorage.ts must not access raw browser storage directly.
  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !entry.name.includes('.test.') &&
        !full.endsWith(path.join('services', 'storage', 'optionalStorage.ts'))
      ) {
        const text = fs.readFileSync(full, 'utf8');
        const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
        if (/(?:window\.|globalThis\.|\b)(?:localStorage|sessionStorage)\s*\./.test(stripped) ||
            /typeof\s+(?:localStorage|sessionStorage)\b/.test(stripped) ||
            /=\s*(?:window\.|globalThis\.)?(?:localStorage|sessionStorage)\b/.test(stripped)) {
          violations.push(path.relative(process.cwd(), full));
        }
      }
    }
  };
  walk(path.join(process.cwd(), 'src'));
  assert.deepEqual(violations, []);
});

test('notices deduplicate within one session and keep explicit durations', async () => {
  const { useNotificationStore } = await vite.ssrLoadModule('/src/stores/useNotificationStore.ts');
  const { showNotification, clearAll } = useNotificationStore.getState();
  clearAll();
  showNotification('Problem', 'error');
  showNotification('Problem', 'error');
  showNotification('Problem', 'info', 0);
  assert.deepEqual(useNotificationStore.getState().notifications.map((n) => n.duration), [8000, 0]);
  clearAll();
});

test('logout clears pending notifications and confirmation modal state', async () => {
  const { useAuthStore } = await vite.ssrLoadModule('/src/stores/useAuthStore.ts');
  const { useNotificationStore } = await vite.ssrLoadModule('/src/stores/useNotificationStore.ts');
  const before = useNotificationStore.getState().sessionRevision;
  useNotificationStore.getState().showNotification('Session toast', 'info', 0);
  useNotificationStore.getState().showConfirmation({
    title: 'Confirm',
    message: 'Still open',
    onConfirm: () => {},
  });
  assert.equal(useNotificationStore.getState().notifications.length > 0, true);
  assert.equal(useNotificationStore.getState().confirmation.isOpen, true);
  useAuthStore.setState({ isAuthenticated: false });
  useAuthStore.getState().logout('unauthorized');
  assert.equal(useNotificationStore.getState().sessionRevision, before + 1);
  assert.deepEqual(useNotificationStore.getState().notifications, []);
  assert.equal(useNotificationStore.getState().confirmation.isOpen, false);
});

test('compareVersions compares prerelease tags and ignores build metadata', async () => {
  const { compareVersions } = await vite.ssrLoadModule('/src/utils/version.ts');
  assert.equal(compareVersions('v8.1.25+build.45', 'v8.1.25'), 0);
  assert.equal(compareVersions('v8.1.25', 'v8.1.25-rc10'), 1);
  assert.equal(compareVersions('v8.1.25-rc10', 'v8.1.25-rc2'), 1);
  assert.equal(compareVersions('v1-lts-0.2.14', 'v1-lts-0.2.13'), 1);
  assert.equal(compareVersions('v1-lts-0.2.13+abc123', 'v1-lts-0.2.13'), 0);
});

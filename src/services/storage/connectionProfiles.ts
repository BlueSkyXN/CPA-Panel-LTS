import { obfuscatedStorage } from './secureStorage';
import { optionalLocalStorage, optionalSessionStorage } from './optionalStorage';
import { STORAGE_KEY_AUTH } from '@/utils/constants';
import { normalizeApiBase } from '@/utils/connection';
import { generateId, isRecord } from '@/utils/helpers';
import { getManagedConnection, isConnectionFrame } from '@/services/connectionRuntime';

export const PROFILES_KEY = 'cpa-connection-profiles-v1';
export const TAB_SESSION_KEY = 'cpa-tab-session-v1';
export const MULTI_INSTANCE_KEY = 'cpa-multi-instance-v1';
export const RESIDENT_LOCK_KEY = 'cpa-resident-lock-v1';
const HANDOFF_KEY = 'cpa-connection-handoff-v1';

export interface ConnectionProfile {
  id: string;
  name: string;
  apiBase: string;
  environment: string;
  rememberPassword: boolean;
  managementKey?: string;
  lastUsedAt?: number;
}

export function validateConnectionBase(value: string): string {
  const normalized = normalizeApiBase(value);
  const url = new URL(normalized);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Invalid connection URL');
  }
  return normalized;
}

export function readProfiles(): ConnectionProfile[] {
  const raw = obfuscatedStorage.getItem(PROFILES_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value): ConnectionProfile[] => {
    if (
      !isRecord(value) ||
      typeof value.id !== 'string' ||
      typeof value.name !== 'string' ||
      typeof value.apiBase !== 'string'
    )
      return [];
    try {
      return [
        {
          id: value.id,
          name: value.name,
          apiBase: validateConnectionBase(value.apiBase),
          environment: typeof value.environment === 'string' ? value.environment : '',
          rememberPassword: value.rememberPassword === true,
          ...(value.rememberPassword === true && typeof value.managementKey === 'string'
            ? { managementKey: value.managementKey }
            : {}),
          ...(typeof value.lastUsedAt === 'number' ? { lastUsedAt: value.lastUsedAt } : {}),
        },
      ];
    } catch {
      return [];
    }
  });
}

export function saveProfile(profile: ConnectionProfile): void {
  const profiles = readProfiles();
  const next = { ...profile, apiBase: validateConnectionBase(profile.apiBase) };
  if (!next.rememberPassword) delete next.managementKey;
  obfuscatedStorage.setItem(PROFILES_KEY, [
    ...profiles.filter((item) => item.id !== next.id),
    next,
  ]);
}

export function deleteProfile(id: string): void {
  obfuscatedStorage.setItem(
    PROFILES_KEY,
    readProfiles().filter((item) => item.id !== id)
  );
}

/** 多实例管理默认关闭；开启状态只记录在本机 localStorage，不含任何敏感数据。 */
export function readMultiInstanceEnabled(): boolean {
  try {
    return optionalLocalStorage.getItem(MULTI_INSTANCE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeMultiInstanceEnabled(enabled: boolean): void {
  try {
    if (enabled) optionalLocalStorage.setItem(MULTI_INSTANCE_KEY, 'true');
    else optionalLocalStorage.removeItem(MULTI_INSTANCE_KEY);
  } catch {
    /* 存储不可用时保持本会话默认。 */
  }
}

/**
 * 退出锁定：显式退出登录后，本机新标签页不再按常驻连接自动进入，
 * 直到用户再次登录或主动连接实例。只记录布尔标记，不含任何敏感数据。
 */
export function readResidentLock(): boolean {
  try {
    return optionalLocalStorage.getItem(RESIDENT_LOCK_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeResidentLock(locked: boolean): void {
  try {
    if (locked) optionalLocalStorage.setItem(RESIDENT_LOCK_KEY, 'true');
    else optionalLocalStorage.removeItem(RESIDENT_LOCK_KEY);
  } catch {
    /* 存储不可用时保持本会话默认。 */
  }
}

/** 先成功写入档案，再清理旧认证存储；不把一个标签页的选择广播给其他标签页。 */
export function migrateLegacyConnection(): void {
  if (optionalLocalStorage.getItem(PROFILES_KEY) !== null) return;
  const raw = obfuscatedStorage.getItem(STORAGE_KEY_AUTH);
  const state = isRecord(raw) && isRecord(raw.state) ? raw.state : {};
  const legacyBase = obfuscatedStorage.getItem('apiBase') || obfuscatedStorage.getItem('apiUrl');
  const legacyKey = obfuscatedStorage.getItem('managementKey');
  const base = typeof state.apiBase === 'string' ? state.apiBase : legacyBase;
  if (typeof base !== 'string' || !base) return;
  try {
    validateConnectionBase(base);
  } catch {
    return;
  }
  const key =
    typeof state.managementKey === 'string'
      ? state.managementKey
      : typeof legacyKey === 'string'
        ? legacyKey
        : '';
  const remember =
    state.rememberPassword === true || (!('rememberPassword' in state) && Boolean(key));
  const profile: ConnectionProfile = {
    id: generateId(),
    name: base,
    apiBase: validateConnectionBase(base),
    environment: '',
    rememberPassword: remember,
    ...(remember ? { managementKey: key } : {}),
  };
  saveProfile(profile);
  if (!optionalSessionStorage.getItem(TAB_SESSION_KEY)) {
    optionalSessionStorage.setItem(
      TAB_SESSION_KEY,
      JSON.stringify({
        state: { profileId: profile.id, apiBase: profile.apiBase, rememberPassword: remember },
        version: 1,
      })
    );
    if (optionalLocalStorage.getItem('isLoggedIn') === 'true') {
      optionalSessionStorage.setItem('isLoggedIn', 'true');
    }
  }
  [STORAGE_KEY_AUTH, 'apiBase', 'apiUrl', 'managementKey', 'isLoggedIn'].forEach((key) =>
    optionalLocalStorage.removeItem(key)
  );
}

// 未记住的密钥只用于跨文档交接。目标启动即消费删除，并设置短有效期。
export function prepareHandoff(
  profile: ConnectionProfile,
  managementKey: string,
  path: string,
  previousId?: string
): void {
  // 旧文档仍可持久化自己的状态；只写独立交接记录，由新文档接管普通会话。
  optionalSessionStorage.setItem(
    HANDOFF_KEY,
    JSON.stringify({
      profileId: profile.id,
      apiBase: validateConnectionBase(profile.apiBase),
      rememberPassword: profile.rememberPassword,
      managementKey,
      expiresAt: Date.now() + 30_000,
      path,
      previousId,
    })
  );
}

function restoreHandoff(): string | null {
  const raw = optionalSessionStorage.getItem(HANDOFF_KEY);
  optionalSessionStorage.removeItem(HANDOFF_KEY);
  if (!raw) return null;
  let handoff: Record<string, unknown>;
  let apiBase: string;
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      typeof value.profileId !== 'string' ||
      !value.profileId ||
      typeof value.apiBase !== 'string' ||
      typeof value.rememberPassword !== 'boolean' ||
      typeof value.managementKey !== 'string' ||
      !value.managementKey.trim() ||
      typeof value.path !== 'string' ||
      typeof value.expiresAt !== 'number' ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= Date.now()
    )
      return null;
    apiBase = validateConnectionBase(value.apiBase);
    handoff = value;
  } catch {
    return null;
  }

  const state = {
    profileId: handoff.profileId,
    apiBase,
    rememberPassword: handoff.rememberPassword,
  };
  optionalSessionStorage.setItem(TAB_SESSION_KEY, JSON.stringify({ state, version: 1 }));
  optionalSessionStorage.setItem('isLoggedIn', 'true');
  optionalSessionStorage.setItem('cpa-session-path', handoff.path as string);
  if (typeof handoff.previousId === 'string')
    optionalSessionStorage.setItem('cpa-previous-profile', handoff.previousId);
  else optionalSessionStorage.removeItem('cpa-previous-profile');
  return JSON.stringify({ state: { ...state, managementKey: handoff.managementKey }, version: 1 });
}

let frameAuthState: string | null | undefined;

export const tabAuthStorage = {
  getItem: () => {
    if (isConnectionFrame()) {
      if (frameAuthState !== undefined) return frameAuthState;
      const boot = getManagedConnection()?.bootstrap;
      frameAuthState = boot
        ? JSON.stringify({
            state: {
              profileId: boot.profile.id,
              apiBase: boot.profile.apiBase,
              managementKey: boot.managementKey,
              rememberPassword: boot.profile.rememberPassword,
            },
            version: 1,
          })
        : null;
      return frameAuthState;
    }
    const handoff = restoreHandoff();
    if (handoff) return handoff;
    migrateLegacyConnection();
    const raw = optionalSessionStorage.getItem(TAB_SESSION_KEY);
    if (!raw) return null;
    try {
      const data: unknown = JSON.parse(raw);
      if (!isRecord(data) || !isRecord(data.state)) return null;
      const profileId = data.state.profileId;
      const profile = readProfiles().find((item) => item.id === profileId);
      const state: Record<string, unknown> = {
        ...data.state,
        managementKey:
          profile && profile.apiBase === data.state.apiBase ? profile.managementKey || '' : '',
      };
      return JSON.stringify({ ...data, state });
    } catch {
      return null;
    }
  },
  setItem: (_name: string, value: string) => {
    if (isConnectionFrame()) {
      frameAuthState = value;
      return;
    }
    optionalSessionStorage.setItem(TAB_SESSION_KEY, value);
  },
  removeItem: () => {
    if (isConnectionFrame()) {
      frameAuthState = null;
      return;
    }
    optionalSessionStorage.removeItem(TAB_SESSION_KEY);
    optionalSessionStorage.removeItem(HANDOFF_KEY);
  },
};

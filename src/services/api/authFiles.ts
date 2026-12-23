import { normalizeAuthFileCooldowns, normalizeCooldownTimestamp } from './authFileCooldowns';
/**
 * 认证文件与 OAuth 排除模型相关 API
 */

import { apiClient, ltsExtensionClient } from './client';
import { normalizeRefreshResults, validateRefreshResponse, validateCooldownResponse } from '@/features/authFiles/runtimeActions';
import { isMap, isScalar } from 'yaml';
import {
  joinConfigStream,
  parseConfigDocument,
  serializeConfigHead,
  splitConfigStream,
} from '@/utils/v8VisualProjection';
import { configFileApi, type ConfigYamlSnapshot } from './configFile';
import {
  getConfigValue,
  guardConfigConnection,
  putConfigValue,
  readConfigSnapshot,
} from './configValue';
import { isRecord } from '@/utils/helpers';
import type {
  AuthFilesResponse,
  AuthFileModelPolicy,
  ModelPolicyEvaluation,
  ModelPolicyPreview,
  OAuthModelAliasEntry,
  OAuthModelPolicy,
  OAuthModelPolicyEntry,
  OAuthModelPolicyList,
} from '@/types';
import { normalizeOAuthProviderKey } from '@/utils/providerKeys';
import {
  normalizeRecentRequestAuthIndex,
  normalizeRecentRequestBuckets,
  normalizeUsageTotal,
} from '@/utils/recentRequests';
import { parseTimestampMs } from '@/utils/timestamp';
import { readCredentialWeight } from '@/utils/credentialWeight';

type AuthFileStatusResponse = { status: string; disabled: boolean };
type AuthFileEntry = AuthFilesResponse['files'][number];
export type AuthFileFieldsPatch = {
  prefix?: string;
  proxy_url?: string;
  headers?: Record<string, string>;
  priority?: number;
  weight?: number | null;
  websockets?: boolean;
  http_to_websockets?: boolean | null;
  using_api?: boolean;
  use_siwc?: boolean;
  note?: string;
  model_policy?: AuthFileModelPolicy | null;
};
type AuthFileBatchFailure = { name: string; error: string };
type AuthFileBatchUploadResponse = {
  status?: string;
  uploaded?: number;
  files?: unknown;
  failed?: unknown;
};
type AuthFileBatchDeleteResponse = {
  status?: string;
  deleted?: number;
  files?: unknown;
  failed?: unknown;
};
type AuthFileBatchUploadResult = {
  status: string;
  uploaded: number;
  files: string[];
  failed: AuthFileBatchFailure[];
};
type AuthFileBatchDeleteResult = {
  status: string;
  deleted: number;
  files: string[];
  failed: AuthFileBatchFailure[];
};

export const AUTH_FILE_INVALID_JSON_OBJECT_ERROR = 'AUTH_FILE_INVALID_JSON_OBJECT';

export const credentialUploadName = (name: string) => name.split(/[\\/]/).pop()?.trim() ?? '';

// 浏览器会在 multipart 的 filename 中转义这些字符，Core 会把转义结果当成另一个文件名。
export const isUnsafeCredentialUploadName = (name: string) => /["\r\n]/.test(name);

// 只用于提示可能冲突的名字。上传和回执仍严格使用原始 basename。
export const credentialUploadCollisionKey = (name: string) =>
  credentialUploadName(name).normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');

const normalizeRequestedAuthFileNames = (names: string[]): string[] => {
  const seen = new Set<string>();
  const normalized: string[] = [];

  names.forEach((name) => {
    const trimmed = String(name ?? '').trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    normalized.push(trimmed);
  });

  return normalized;
};

const normalizeBatchReceipt = (
  kind: 'upload' | 'delete',
  payload: AuthFileBatchUploadResponse | AuthFileBatchDeleteResponse | undefined,
  requestedNames: string[]
): { status: 'ok' | 'partial'; count: number; files: string[]; failed: AuthFileBatchFailure[] } => {
  const errorMessage =
    kind === 'upload' ? 'Invalid credential upload receipt' : 'Invalid credential delete receipt';
  if (!isRecord(payload)) {
    throw new TypeError(errorMessage);
  }
  const rawCount =
    kind === 'upload'
      ? (payload as AuthFileBatchUploadResponse).uploaded
      : (payload as AuthFileBatchDeleteResponse).deleted;
  const oppositeCountKey = kind === 'upload' ? 'deleted' : 'uploaded';
  const rawFiles = payload.files;
  const rawFailed = payload.failed;
  const payloadRecord = payload as Record<string, unknown>;

  if (
    ('error' in payloadRecord && payloadRecord.error !== undefined) ||
    ('errors' in payloadRecord && payloadRecord.errors !== undefined) ||
    (oppositeCountKey in payloadRecord && payloadRecord[oppositeCountKey] !== undefined)
  ) {
    throw new TypeError(errorMessage);
  }

  // The v8 single-file handler acknowledges success with literally `{ status: "ok" }` without
  // extra keys. Reject any shorthand payload that also carries error/message/contradictory fields.
  const definedKeys = Object.keys(payloadRecord).filter(
    (key) => payloadRecord[key] !== undefined
  );
  if (requestedNames.length === 1 && payload.status === 'ok' && definedKeys.length === 1) {
    const singleName = requestedNames[0]?.trim();
    if (!singleName) {
      throw new TypeError(errorMessage);
    }
    return { status: 'ok', count: 1, files: [singleName], failed: [] };
  }

  if (rawFailed !== undefined && !Array.isArray(rawFailed)) {
    throw new TypeError(errorMessage);
  }
  const failed: AuthFileBatchFailure[] = [];
  if (Array.isArray(rawFailed)) {
    for (const item of rawFailed) {
      if (!isRecord(item) || typeof item.name !== 'string') {
        throw new TypeError(errorMessage);
      }
      const name = item.name.trim();
      if (!name) {
        throw new TypeError(errorMessage);
      }
      const error =
        typeof item.error === 'string'
          ? item.error.trim()
          : typeof item.message === 'string'
            ? item.message.trim()
            : '';
      failed.push({ name, error: error || 'Unknown error' });
    }
  }

  if (!Array.isArray(rawFiles)) {
    throw new TypeError(errorMessage);
  }
  const files: string[] = [];
  for (const item of rawFiles) {
    if (typeof item !== 'string') {
      throw new TypeError(errorMessage);
    }
    const name = item.trim();
    if (!name) {
      throw new TypeError(errorMessage);
    }
    files.push(name);
  }

  if (typeof rawCount !== 'number' || !Number.isSafeInteger(rawCount) || rawCount !== files.length) {
    throw new TypeError(errorMessage);
  }
  const expectedStatus: 'ok' | 'partial' = failed.length > 0 ? 'partial' : 'ok';
  if (payload.status !== expectedStatus) {
    throw new TypeError(errorMessage);
  }

  const requestedCounts = new Map<string, number>();
  for (const rawName of requestedNames) {
    const name = rawName.trim();
    if (!name) {
      throw new TypeError(errorMessage);
    }
    requestedCounts.set(name, (requestedCounts.get(name) ?? 0) + 1);
  }

  // 上传按 multipart 文件逐项返回结果。同名文件可以部分成功，删除请求已按名称去重。
  const consume = (name: string) => {
    const remaining = requestedCounts.get(name);
    if (!remaining) throw new TypeError(errorMessage);
    if (remaining === 1) requestedCounts.delete(name);
    else requestedCounts.set(name, remaining - 1);
  };
  files.forEach(consume);
  failed.forEach(({ name }) => consume(name));
  if (requestedCounts.size) throw new TypeError(errorMessage);

  return { status: expectedStatus, count: files.length, files, failed };
};

const normalizeBatchUploadResponse = (
  payload: AuthFileBatchUploadResponse | undefined,
  requestedNames: string[]
): AuthFileBatchUploadResult => {
  const receipt = normalizeBatchReceipt('upload', payload, requestedNames);
  return {
    status: receipt.status,
    uploaded: receipt.count,
    files: receipt.files,
    failed: receipt.failed,
  };
};

const normalizeBatchDeleteResponse = (
  payload: AuthFileBatchDeleteResponse | undefined,
  requestedNames: string[]
): AuthFileBatchDeleteResult => {
  const receipt = normalizeBatchReceipt('delete', payload, requestedNames);
  return {
    status: receipt.status,
    deleted: receipt.count,
    files: receipt.files,
    failed: receipt.failed,
  };
};

const readTextField = (entry: AuthFileEntry, key: string): string => {
  const value = entry[key];
  return typeof value === 'string' ? value.trim() : '';
};

const readDateField = (entry: AuthFileEntry): number => {
  const candidates = [entry['modtime'], entry['updated_at'], entry['last_refresh']];

  for (const value of candidates) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value < 1e12 ? value * 1000 : value;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) continue;
      const asNumber = Number(trimmed);
      if (Number.isFinite(asNumber)) {
        return asNumber < 1e12 ? asNumber * 1000 : asNumber;
      }
      const parsed = parseTimestampMs(trimmed);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
  }

  return 0;
};

const isRuntimeOnlyEntry = (entry: AuthFileEntry): boolean => {
  const raw = entry['runtime_only'] ?? entry.runtimeOnly;
  if (typeof raw === 'boolean') return raw;
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'true';
};

const hasMeaningfulValue = (value: unknown): boolean => {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
};

const countMeaningfulFields = (entry: AuthFileEntry): number =>
  Object.values(entry).reduce<number>(
    (count, value) => count + (hasMeaningfulValue(value) ? 1 : 0),
    0
  );

const authFilePriorityScore = (entry: AuthFileEntry): number => {
  let score = 0;
  if (readTextField(entry, 'source').toLowerCase() === 'file') score += 32;
  if (readTextField(entry, 'path')) score += 16;
  if (!isRuntimeOnlyEntry(entry)) score += 8;
  if (entry.disabled !== true) score += 4;
  if (readDateField(entry) > 0) score += 2;
  return score;
};

const compareAuthFileEntries = (left: AuthFileEntry, right: AuthFileEntry): number => {
  const scoreDiff = authFilePriorityScore(right) - authFilePriorityScore(left);
  if (scoreDiff !== 0) return scoreDiff;

  const dateDiff = readDateField(right) - readDateField(left);
  if (dateDiff !== 0) return dateDiff;

  const fieldDiff = countMeaningfulFields(right) - countMeaningfulFields(left);
  if (fieldDiff !== 0) return fieldDiff;

  return 0;
};

const mergeAuthFileEntries = (entries: AuthFileEntry[]): AuthFileEntry => {
  const [primary, ...rest] = [...entries].sort(compareAuthFileEntries);
  const merged: AuthFileEntry = { ...primary };

  rest.forEach((entry) => {
    Object.entries(entry).forEach(([key, value]) => {
      if (key === 'cooldowns' && Object.prototype.hasOwnProperty.call(merged, key)) return;
      if (!hasMeaningfulValue(merged[key]) && hasMeaningfulValue(value)) {
        merged[key] = value;
      }
    });
  });

  return merged;
};

const INTEGER_STRING_PATTERN = /^[+-]?\d+$/;

const readIntegerField = (value: unknown): number | undefined => {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || !INTEGER_STRING_PATTERN.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

/** Preserve raw provider fields while exposing stable camelCase fields to the UI. */
const normalizeAuthFileEntry = (
  entry: AuthFileEntry,
  observedAt: string | undefined,
  receivedAtMs: number
): AuthFileEntry => {
  const declaredStatusMessage =
    typeof entry.statusMessage === 'string' ? entry.statusMessage.trim() : '';
  const statusMessage = readTextField(entry, 'status_message') || declaredStatusMessage;
  const note = readTextField(entry, 'note');
  const modified = readDateField(entry);
  const priority = readIntegerField(entry['priority']);
  const weight = readCredentialWeight(entry['weight']);
  // Core sets reauth_required once the token endpoint rejected the refresh token; the access token
  // may still work until it expires.
  const reauthRequired = entry['reauth_required'] === true || entry.reauthRequired === true;

  return {
    ...entry,
    supportsQuota: entry['supports_quota'] === true || entry.supportsQuota === true,
    quotaProvider: readTextField(entry, 'quota_provider') || readTextField(entry, 'quotaProvider') || undefined,
    quotaPluginId: readTextField(entry, 'quota_plugin_id') || readTextField(entry, 'quotaPluginId') || undefined,
    siwcBindSupported: entry['siwc_bind_supported'] === true || entry.siwcBindSupported === true,
    useSiwc: entry['use_siwc'] === true || entry.useSiwc === true,
    siwcBound: entry['siwc_bound'] === true || entry.siwcBound === true,
    siwcStatus: ['off','valid','invalid'].includes(String(entry['siwc_status'] ?? entry.siwcStatus)) ? (entry['siwc_status'] ?? entry.siwcStatus) as 'off' | 'valid' | 'invalid' : undefined,
    siwcExpiresAt: readTextField(entry, 'siwc_expires_at') || readTextField(entry, 'siwcExpiresAt') || undefined,
    cooldownSnapshot: normalizeAuthFileCooldowns(entry.cooldowns, observedAt, receivedAtMs),
    runtimeOnly: isRuntimeOnlyEntry(entry),
    authIndex: normalizeRecentRequestAuthIndex(entry['auth_index'] ?? entry.authIndex),
    recentRequests: normalizeRecentRequestBuckets(entry.recent_requests ?? entry.recentRequests),
    successCount: normalizeUsageTotal(entry.success),
    failureCount: normalizeUsageTotal(entry.failed),
    ...(statusMessage ? { statusMessage } : {}),
    ...(modified > 0 ? { modified } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(note ? { note } : {}),
    ...(reauthRequired ? { reauthRequired: true } : {}),
    requiresSignIn: entry.requires_sign_in === true || entry.next_action === 'sign_in',
  };
};

export const normalizeAuthFilesResponse = (
  payload: AuthFilesResponse,
  receivedAtMs = Date.now()
): AuthFilesResponse => {
  if (!isRecord(payload) || !Array.isArray(payload.files)) {
    throw new TypeError('Invalid credential list response');
  }
  const observedAt = normalizeCooldownTimestamp(payload.observed_at);
  const files = payload.files;
  const grouped = new Map<string, AuthFileEntry[]>();

  files.forEach((entry) => {
    if (!isRecord(entry) || typeof entry.name !== 'string' || !entry.name.trim()) {
      throw new TypeError('Invalid credential list entry');
    }
    const key = entry.name.trim();
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(entry);
      return;
    }
    grouped.set(key, [entry]);
  });

  const normalizedFiles = Array.from(grouped.values()).map((entries) =>
    normalizeAuthFileEntry(mergeAuthFileEntries(entries), observedAt, receivedAtMs)
  );
  normalizedFiles.sort((left, right) =>
    readTextField(left, 'name').localeCompare(readTextField(right, 'name'), undefined, {
      sensitivity: 'accent',
    })
  );

  return {
    ...payload,
    observedAt,
    files: normalizedFiles,
    total: normalizedFiles.length,
  };
};

const parseAuthFileJsonObject = (rawText: string): Record<string, unknown> => {
  const trimmed = rawText.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error(AUTH_FILE_INVALID_JSON_OBJECT_ERROR);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(AUTH_FILE_INVALID_JSON_OBJECT_ERROR);
  }

  return { ...(parsed as Record<string, unknown>) };
};

const saveAuthFileText = async (name: string, text: string) => {
  const file = new File([text], name, { type: 'application/json' });
  await authFilesApi.upload(file);
};

export const isAuthFileInvalidJsonObjectError = (err: unknown): boolean =>
  err instanceof Error && err.message === AUTH_FILE_INVALID_JSON_OBJECT_ERROR;

// OAuth 模型策略（LTS oauth-model-policy）
export const normalizeOauthModelPolicy = (payload: unknown): OAuthModelPolicy => {
  if (!payload || typeof payload !== 'object') return {};

  const record = payload as Record<string, unknown>;
  const source = record['oauth-model-policy'] ?? record.items ?? payload;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};

  const result: OAuthModelPolicy = {};
  const normalizeList = (value: unknown): OAuthModelPolicyList | null => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const list = value as Record<string, unknown>;
    if (typeof list.enabled !== 'boolean') return null;
    const rawModels = Array.isArray(list.models) ? list.models : [];
    const models: string[] = [];
    const seen = new Set<string>();
    rawModels.forEach((item) => {
      const trimmed = String(item ?? '').trim();
      if (!trimmed) return;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      models.push(trimmed);
    });
    return { enabled: list.enabled, models };
  };

  Object.entries(source as Record<string, unknown>).forEach(([provider, entry]) => {
    const key = normalizeOAuthProviderKey(String(provider ?? ''));
    if (!key) return;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const rawEntry = entry as Record<string, unknown>;
    const allowlist = rawEntry.allowlist === null ? null : normalizeList(rawEntry.allowlist);
    const denylist = rawEntry.denylist === null ? null : normalizeList(rawEntry.denylist);
    result[key] = { allowlist, denylist };
  });

  return result;
};

const serializeOauthModelPolicyList = (list: OAuthModelPolicyList | null | undefined) =>
  list
    ? { enabled: list.enabled, models: list.models.map((model) => model.trim()).filter(Boolean) }
    : null;

const normalizeOauthExcludedModels = (payload: unknown): Record<string, string[]> => {
  if (!payload || typeof payload !== 'object') return {};

  const record = payload as Record<string, unknown>;
  const source = record['oauth-excluded-models'] ?? record.items ?? payload;
  if (!source || typeof source !== 'object') return {};

  const result: Record<string, string[]> = {};

  Object.entries(source as Record<string, unknown>).forEach(([provider, models]) => {
    const key = normalizeOAuthProviderKey(String(provider ?? ''));
    if (!key) return;

    const rawList = Array.isArray(models)
      ? models
      : typeof models === 'string'
        ? models.split(/[\n,]+/)
        : [];

    const normalized = result[key] ?? [];
    const seen = new Set(normalized.map((item) => item.toLowerCase()));
    rawList.forEach((item) => {
      const trimmed = String(item ?? '').trim();
      if (!trimmed) return;
      const modelKey = trimmed.toLowerCase();
      if (seen.has(modelKey)) return;
      seen.add(modelKey);
      normalized.push(trimmed);
    });

    result[key] = normalized;
  });

  return result;
};

export const normalizeOauthModelAlias = (
  payload: unknown
): Record<string, OAuthModelAliasEntry[]> => {
  if (!payload || typeof payload !== 'object') return {};

  const record = payload as Record<string, unknown>;
  const source = record['oauth-model-alias'] ?? record.items ?? payload;
  if (!source || typeof source !== 'object') return {};

  const result: Record<string, OAuthModelAliasEntry[]> = {};

  Object.entries(source as Record<string, unknown>).forEach(([channel, mappings]) => {
    const key = normalizeOAuthProviderKey(String(channel ?? ''));
    if (!key) return;
    if (!Array.isArray(mappings)) return;

    const normalized = result[key] ?? [];
    const seenAlias = new Set(normalized.map((entry) => entry.alias.toLowerCase()));
    mappings
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const entry = item as Record<string, unknown>;
        const name = String(entry.name ?? entry.id ?? entry.model ?? '').trim();
        const alias = String(entry.alias ?? '').trim();
        if (!name || !alias) return null;
        const fork = entry.fork === true;
        const forceMappingValue = entry['force-mapping'] ?? entry.forceMapping;
        const displayName = entry['display-name'] ?? entry.displayName;
        const normalizedEntry: OAuthModelAliasEntry = { name, alias };
        if (fork) normalizedEntry.fork = true;
        if (typeof displayName === 'string') normalizedEntry.displayName = displayName;
        if (typeof entry.openapi === 'boolean') normalizedEntry.openapi = entry.openapi;
        if (typeof forceMappingValue === 'boolean') {
          normalizedEntry.forceMapping = forceMappingValue;
        }
        return normalizedEntry;
      })
      .filter(Boolean)
      .forEach((entry) => {
        const aliasEntry = entry as OAuthModelAliasEntry;
        const aliasKey = aliasEntry.alias.toLowerCase();
        if (seenAlias.has(aliasKey)) return;
        seenAlias.add(aliasKey);
        normalized.push(aliasEntry);
      });

    if (normalized.length) {
      result[key] = normalized;
    }
  });

  return result;
};

export const serializeOauthModelAliases = (
  aliases: OAuthModelAliasEntry[]
): Array<Record<string, unknown>> =>
  aliases.map((entry) => {
    const payload: Record<string, unknown> = {
      name: entry.name,
      alias: entry.alias,
    };
    if (entry.fork) payload.fork = true;
    if (entry.displayName !== undefined) payload['display-name'] = entry.displayName;
    if (entry.openapi !== undefined) payload.openapi = entry.openapi;
    if (typeof entry.forceMapping === 'boolean') {
      payload['force-mapping'] = entry.forceMapping;
    }
    return payload;
  });

const OAUTH_MODEL_ALIAS_ENDPOINT = '/config/oauth/model-alias';
const OAUTH_EXCLUDED_MODELS_ENDPOINT = '/config/oauth/excluded-models';

function oauthPolicyDocument(content: string, forWrite = false) {
  let doc: ReturnType<typeof parseConfigDocument>;
  try {
    doc = parseConfigDocument(content, { intAsBigInt: forWrite });
  } catch {
    throw new Error('Invalid OAuth configuration map');
  }
  const oauth = doc.get('oauth', true);
  if (
    oauth !== undefined &&
    !isMap(oauth) &&
    !(isScalar(oauth) && oauth.value === null)
  ) {
    throw new Error('Invalid OAuth configuration map');
  }
  return doc;
}

// 在原始 YAML 节点上只修改指定渠道，保留其他 OAuth 字段的注释和 anchor。
function updatePolicyProvider(
  doc: ReturnType<typeof oauthPolicyDocument>,
  field: string,
  provider: string,
  value?: unknown
) {
  const path = ['oauth', field];
  let map = doc.getIn(path, true);
  if (map === undefined || (isScalar(map) && map.value === null)) {
    if (value === undefined) return;
    if (!isMap(doc.get('oauth', true))) doc.set('oauth', doc.createNode({}));
    doc.setIn(path, doc.createNode({}));
    map = doc.getIn(path, true);
  }
  if (!isMap(map)) throw new Error('Invalid OAuth configuration map');
  for (const pair of [...map.items]) {
    if (normalizeOAuthProviderKey(String(pair.key)) === provider) map.delete(pair.key);
  }
  if (value !== undefined) map.set(provider, doc.createNode(value));
}

const oauthMapWrites = new Map<string, Promise<void>>();

// v8 replaces a whole provider map. Serialize local read/modify/write operations
// so a batch cannot overwrite another provider's changes with an older snapshot.
function queueOauthMapWrite(path: string, write: () => Promise<void>): Promise<void> {
  const assertConnection = guardConfigConnection();
  const queueKey = `${apiClient.getConnectionRevision()}:${path}`;
  const previous = oauthMapWrites.get(queueKey) ?? Promise.resolve();
  const pending = previous.then(async () => {
    assertConnection();
    await write();
  });
  const settled = pending.then(
    () => undefined,
    () => undefined
  );
  oauthMapWrites.set(queueKey, settled);
  void settled.then(() => {
    if (oauthMapWrites.get(queueKey) === settled) oauthMapWrites.delete(queueKey);
  });
  return pending;
}

/** Each map write is derived from one read and sent with that read's revision (If-Match). */
async function updateOauthProviderMap(path: string, provider: string, value?: unknown) {
  const key = normalizeOAuthProviderKey(provider);
  if (!key) throw new Error('Invalid OAuth provider');
  return queueOauthMapWrite(path, async () => {
    const assertConnection = guardConfigConnection();
    const { value: current, revision } = await readConfigSnapshot<unknown>(path, {});
    assertConnection();
    if (current != null && !isRecord(current)) throw new Error('Invalid OAuth configuration map');
    // v8 reads preserve YAML key spelling. The UI groups normalized providers, so
    // remove every spelling of this provider, preserving unrelated entries verbatim.
    const next = Object.fromEntries(
      Object.entries(current ?? {}).filter(([name]) => normalizeOAuthProviderKey(name) !== key)
    );
    if (value !== undefined) {
      Object.defineProperty(next, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    await putConfigValue(path, next, revision);
  });
}

export const authFilesApi = {
  async requestManualRefresh(name: string, authIndex?: string): Promise<void> {
    const result = await apiClient.post<unknown>('/credentials/refresh', { name, ...(authIndex ? { auth_index: authIndex } : {}) });
    validateRefreshResponse(result);
  },
  async requestAllManualRefresh() {
    return normalizeRefreshResults(await apiClient.post<unknown>('/credentials/refresh', { all: true }, { timeout: 300_000 }));
  },
  async resetCooldown(authIndex: string): Promise<void> {
    if (!authIndex.trim()) throw new Error('Missing auth index');
    validateCooldownResponse(await apiClient.post<unknown>('/routing/cooldown/reset', { auth_index: authIndex }), authIndex);
  },
  list: async () =>
    normalizeAuthFilesResponse(await apiClient.get<AuthFilesResponse>('/credentials')),

  // 上传前读取当前完整清单，不能用筛选后的视图或上一次成功读取的旧值代替。
  listUploadNames: async (): Promise<string[]> => {
    const payload = await apiClient.get<AuthFilesResponse>('/credentials', {
      params: { _: Date.now() },
    });
    const { files } = normalizeAuthFilesResponse(payload);
    if (
      ('has_more' in payload && payload.has_more !== false) ||
      ('page' in payload && payload.page !== 1) ||
      (payload.total !== undefined && payload.total !== payload.files.length) ||
      'error' in payload ||
      'errors' in payload ||
      ('ok' in payload && payload.ok !== true) ||
      ('status' in payload && payload.status !== 'ok')
    ) {
      throw new TypeError('Incomplete credential list response');
    }
    return files.map((file) => file.name);
  },

  setStatus: (name: string, disabled: boolean, authIndex?: string) =>
    apiClient.patch<AuthFileStatusResponse>('/credentials/status', {
      name,
      disabled,
      ...(authIndex ? { auth_index: authIndex } : {}),
    }),

  patchFields: (name: string, fields: AuthFileFieldsPatch) =>
    apiClient.patch('/credentials/fields', { name, ...fields }),

  uploadFiles: async (files: File[]): Promise<AuthFileBatchUploadResult> => {
    if (files.some((file) => isUnsafeCredentialUploadName(file.name))) {
      throw new TypeError('Invalid credential filename');
    }
    // 先统一 multipart 文件名与 Core 回执使用的 basename，保留同名文件的重数。
    const requestedNames = files.map((file) => credentialUploadName(file.name));
    if (requestedNames.some((name) => !name)) throw new TypeError('Invalid credential filename');
    if (requestedNames.length === 0) {
      return { status: 'ok', uploaded: 0, files: [], failed: [] };
    }

    const formData = new FormData();
    files.forEach((file, index) => {
      formData.append('file', file, requestedNames[index]);
    });
    const payload = await apiClient.postForm<AuthFileBatchUploadResponse>('/credentials', formData);
    return normalizeBatchUploadResponse(payload, requestedNames);
  },

  upload: (file: File) => authFilesApi.uploadFiles([file]),

  deleteFiles: async (names: string[]): Promise<AuthFileBatchDeleteResult> => {
    const requestedNames = normalizeRequestedAuthFileNames(names);
    if (requestedNames.length === 0) {
      return { status: 'ok', deleted: 0, files: [], failed: [] };
    }

    const payload = await apiClient.delete<AuthFileBatchDeleteResponse>('/credentials', {
      data: { names: requestedNames },
    });
    return normalizeBatchDeleteResponse(payload, requestedNames);
  },

  deleteFile: (name: string) => authFilesApi.deleteFiles([name]),

  deleteAll: () => apiClient.delete('/credentials', { params: { all: true } }),

  download: async (name: string): Promise<Blob> => {
    const response = await apiClient.getRaw(
      `/credentials/download?name=${encodeURIComponent(name)}`,
      {
        responseType: 'blob',
      }
    );
    return response.data as Blob;
  },

  downloadText: async (name: string): Promise<string> => {
    const blob = await authFilesApi.download(name);
    return blob.text();
  },

  async downloadJsonObject(name: string): Promise<Record<string, unknown>> {
    const rawText = await authFilesApi.downloadText(name);
    return parseAuthFileJsonObject(rawText);
  },

  saveText: (name: string, text: string) => saveAuthFileText(name, text),

  saveJsonObject: (name: string, json: Record<string, unknown>) =>
    saveAuthFileText(name, JSON.stringify(json)),

  // OAuth 排除模型
  async getOauthExcludedModels(): Promise<Record<string, string[]>> {
    const data = await getConfigValue(OAUTH_EXCLUDED_MODELS_ENDPOINT, {});
    return normalizeOauthExcludedModels(data);
  },

  saveOauthExcludedModels: (provider: string, models: string[]) =>
    updateOauthProviderMap(OAUTH_EXCLUDED_MODELS_ENDPOINT, provider, models),

  deleteOauthExcludedEntry: (provider: string) =>
    updateOauthProviderMap(OAUTH_EXCLUDED_MODELS_ENDPOINT, provider),

  replaceOauthExcludedModels: (map: Record<string, string[]>) =>
    queueOauthMapWrite(OAUTH_EXCLUDED_MODELS_ENDPOINT, async () => {
      // Whole-map replacement is an explicit user intent; bind it to the current revision.
      await putConfigValue(OAUTH_EXCLUDED_MODELS_ENDPOINT, normalizeOauthExcludedModels(map));
    }),

  // OAuth 模型别名
  async getOauthModelAlias(): Promise<Record<string, OAuthModelAliasEntry[]>> {
    const data = await getConfigValue(OAUTH_MODEL_ALIAS_ENDPOINT, {});
    return normalizeOauthModelAlias(data);
  },

  // 用现有 LTS 路由判断功能支持；策略和写入版本来自同一次 V8 YAML 读取。
  async getOauthModelPolicySnapshot() {
    const assertConnection = guardConfigConnection();
    await ltsExtensionClient.get('/oauth-model-policy');
    const snapshot = await configFileApi.fetchConfigYaml();
    assertConnection();
    const doc = oauthPolicyDocument(snapshot.content);
    const oauth = doc.get('oauth', true);
    const raw: unknown = isMap(oauth) ? oauth.toJS(doc) : {};
    if (!isRecord(raw)) throw new Error('Invalid OAuth configuration map');
    return {
      ...snapshot,
      raw,
      value: normalizeOauthModelPolicy(raw['model-policy'] ?? {}),
      excludedModels: normalizeOauthExcludedModels(raw['excluded-models'] ?? {}),
    };
  },

  async getOauthModelPolicy(): Promise<OAuthModelPolicy> {
    return (await authFilesApi.getOauthModelPolicySnapshot()).value;
  },

  async saveOauthModelPolicy(
    provider: string,
    policy: OAuthModelPolicyEntry | null,
    snapshot: ConfigYamlSnapshot,
    moveExcludedModels = false
  ) {
    if (!apiClient.isCurrentConnection(snapshot.generation)) {
      throw new DOMException('The management connection changed.', 'AbortError');
    }
    const key = normalizeOAuthProviderKey(provider);
    if (!key) throw new Error('Invalid OAuth provider');
    const { first, tail } = splitConfigStream(snapshot.content);
    const doc = oauthPolicyDocument(snapshot.content, true);
    updatePolicyProvider(
      doc,
      'model-policy',
      key,
      policy === null
        ? undefined
        : {
            allowlist: serializeOauthModelPolicyList(policy.allowlist),
            denylist: serializeOauthModelPolicyList(policy.denylist),
          }
    );
    // 将旧排除规则并入 denylist 时，一次带版本的 PUT 同时保存新规则并删除旧项。
    if (moveExcludedModels) updatePolicyProvider(doc, 'excluded-models', key);
    await configFileApi.saveConfigYaml(joinConfigStream(serializeConfigHead(doc, first), tail), snapshot);
  },

  // 模型策略预览（只读，不联网发现）
  async getModelPolicyPreview(name: string): Promise<ModelPolicyPreview | null> {
    const data = await ltsExtensionClient.get<Record<string, unknown>>(
      `/auth-files/models/policy-preview?name=${encodeURIComponent(name)}`
    );
    const status =
      typeof data.catalog_status === 'string'
        ? data.catalog_status
        : typeof data.status === 'string'
          ? data.status
          : '';
    if (status === 'catalog_unknown') return null;
    const evaluations = Array.isArray(data.evaluations) ? data.evaluations : [];
    return {
      auth_id: typeof data.auth_id === 'string' ? data.auth_id : '',
      provider: typeof data.provider === 'string' ? data.provider : '',
      catalog_status: status || 'snapshot',
      evaluations: evaluations.filter(
        (item): item is ModelPolicyEvaluation =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as ModelPolicyEvaluation).model_id === 'string' &&
          typeof (item as ModelPolicyEvaluation).allowed === 'boolean'
      ),
    };
  },
  saveOauthModelAlias: async (channel: string, aliases: OAuthModelAliasEntry[]) => {
    const normalizedChannel = normalizeOAuthProviderKey(String(channel ?? ''));
    const normalizedAliases =
      normalizeOauthModelAlias({ [normalizedChannel]: aliases })[normalizedChannel] ?? [];
    await updateOauthProviderMap(
      OAUTH_MODEL_ALIAS_ENDPOINT,
      normalizedChannel,
      serializeOauthModelAliases(normalizedAliases)
    );
  },

  deleteOauthModelAlias: async (channel: string) => {
    const normalizedChannel = normalizeOAuthProviderKey(String(channel ?? ''));
    await updateOauthProviderMap(OAUTH_MODEL_ALIAS_ENDPOINT, normalizedChannel);
  },

  // 获取认证凭证支持的模型
  async getModelsForAuthFile(
    name: string
  ): Promise<{ id: string; display_name?: string; type?: string; owned_by?: string }[]> {
    const data = await apiClient.get<Record<string, unknown>>(
      `/credentials/models?name=${encodeURIComponent(name)}`
    );
    const models = data.models ?? data['models'];
    return Array.isArray(models)
      ? (models as { id: string; display_name?: string; type?: string; owned_by?: string }[])
      : [];
  },

  // 重新发现单个凭证的模型，并让 Core 同步更新 registry 与 scheduler。
  async refreshModelsForAuthFile(
    name: string
  ): Promise<{ id: string; display_name?: string; type?: string; owned_by?: string }[]> {
    // LTS extension: Core has no v8 equivalent for per-credential model rediscovery.
    const data = await ltsExtensionClient.post<{ models?: unknown }>(
      `/auth-files/models/refresh?name=${encodeURIComponent(name)}`,
      undefined,
      { timeout: 45_000 }
    );
    return Array.isArray(data.models)
      ? (data.models as { id: string; display_name?: string; type?: string; owned_by?: string }[])
      : [];
  },

  // 获取指定 channel 的模型定义
  async getModelDefinitions(
    channel: string
  ): Promise<{ id: string; display_name?: string; type?: string; owned_by?: string }[]> {
    const normalizedChannel = normalizeOAuthProviderKey(String(channel ?? ''));
    if (!normalizedChannel) return [];
    const data = await apiClient.get<Record<string, unknown>>(
      `/routing/model-definitions/${encodeURIComponent(normalizedChannel)}`
    );
    const models = data.models ?? data['models'];
    return Array.isArray(models)
      ? (models as { id: string; display_name?: string; type?: string; owned_by?: string }[])
      : [];
  },
};

import { apiClient, ltsExtensionClient } from './client';
import { guardConfigConnection, putConfigValue, readConfigSnapshot } from './configValue';
import { isRecord } from '@/utils/helpers';
import type {
  PluginConfigField,
  PluginConfigObject,
  PluginDeleteResult,
  PluginListEntry,
  PluginListResponse,
  PluginMetadata,
  PluginMenu,
  PluginOAuthProviderEntry,
  PluginStoreEntry,
  PluginStoreInstallResult,
  PluginStorePlatform,
  PluginStoreResponse,
  PluginStoreSource,
  PluginStoreSourceError,
} from '@/types';

const asString = (value: unknown): string => {
  if (value === undefined || value === null) return '';
  return String(value);
};

const asBoolean = (value: unknown): boolean => value === true;

const normalizeConfigField = (value: unknown): PluginConfigField | null => {
  if (!isRecord(value)) return null;
  const name = asString(value.name).trim();
  if (!name) return null;
  const enumValues = Array.isArray(value.enum_values)
    ? value.enum_values.map((item) => asString(item)).filter(Boolean)
    : [];
  return {
    name,
    type: asString(value.type).trim() || 'string',
    enumValues,
    description: asString(value.description).trim(),
  };
};

const normalizeConfigFields = (value: unknown): PluginConfigField[] =>
  Array.isArray(value)
    ? (value.map((item) => normalizeConfigField(item)).filter(Boolean) as PluginConfigField[])
    : [];

const normalizeMetadata = (value: unknown): PluginMetadata | null => {
  if (!isRecord(value)) return null;
  const name = asString(value.name).trim();
  const version = asString(value.version).trim();
  const author = asString(value.author).trim();
  const githubRepository = asString(value.github_repository).trim();
  const logo = asString(value.logo).trim();
  const configFields = normalizeConfigFields(value.config_fields);

  if (!name && !version && !author && !githubRepository && !logo && configFields.length === 0) {
    return null;
  }

  return {
    name,
    version,
    author,
    githubRepository,
    logo,
    configFields,
  };
};

const normalizeMenu = (value: unknown): PluginMenu | null => {
  if (!isRecord(value)) return null;
  const path = asString(value.path).trim();
  const menu = asString(value.menu).trim();
  if (!path && !menu) return null;
  return {
    path,
    menu,
    description: asString(value.description).trim(),
  };
};

const normalizeMenus = (value: unknown): PluginMenu[] =>
  Array.isArray(value)
    ? (value.map((item) => normalizeMenu(item)).filter(Boolean) as PluginMenu[])
    : [];

const normalizeStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((item) => asString(item).trim()).filter(Boolean)
    : [];

const normalizeOAuthProviderEntries = (value: unknown): PluginOAuthProviderEntry[] =>
  Array.isArray(value)
    ? (value
        .map((item): PluginOAuthProviderEntry | null => {
          if (!isRecord(item)) return null;
          const identifier = asString(item.identifier).trim();
          if (!identifier) return null;
          return {
            identifier,
            name: asString(item.name).trim(),
            logo: asString(item.logo).trim(),
          };
        })
        .filter(Boolean) as PluginOAuthProviderEntry[])
    : [];

export const getPluginOAuthProviders = (
  plugin: Pick<PluginListEntry, 'oauthProvider' | 'oauthProviders' | 'oauthProviderEntries'>
): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (raw?: string) => {
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  for (const provider of plugin.oauthProviders ?? []) add(provider);
  add(plugin.oauthProvider);
  for (const entry of plugin.oauthProviderEntries ?? []) add(entry.identifier);
  return out;
};

export const hasEnabledPluginOAuthProvider = (
  plugins: readonly PluginListEntry[],
  provider: string
): boolean => {
  const target = provider.trim().toLowerCase();
  if (!target) return false;
  return plugins.some(
    (plugin) =>
      plugin.effectiveEnabled &&
      plugin.supportsOAuth &&
      getPluginOAuthProviders(plugin).includes(target)
  );
};

const positiveVersion = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const normalizePluginEntry = (value: unknown): PluginListEntry | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id).trim();
  if (!id) return null;

  const fused = value.registered === true && value.fused === true;
  const metadata = normalizeMetadata(value.metadata);
  const configFields = normalizeConfigFields(value.config_fields);
  const oauthProviderRaw = asString(value.oauth_provider).trim();
  const oauthProvidersRaw = normalizeStringList(value.oauth_providers);
  const oauthProviderEntries = normalizeOAuthProviderEntries(value.oauth_provider_entries);
  const oauthProviders =
    oauthProvidersRaw.length > 0
      ? oauthProvidersRaw
      : oauthProviderRaw
        ? [oauthProviderRaw]
        : oauthProviderEntries.map((entry) => entry.identifier);
  const oauthProvider = oauthProviderRaw || oauthProviders[0] || '';

  return {
    id,
    path: asString(value.path).trim(),
    configured: asBoolean(value.configured),
    registered: asBoolean(value.registered),
    schemaVersion: value.registered === true ? positiveVersion(value.schema_version) : undefined,
    supportsSessionBindingAdvisor:
      value.registered === true && value.supports_session_binding_advisor === true,
    supportsSessionBindingOutcomeObserver:
      value.registered === true && value.supports_session_binding_outcome_observer === true,
    supportsSessionBindingRestorer:
      value.registered === true && value.supports_session_binding_restorer === true,
    fused,
    enabled: value.enabled !== false,
    effectiveEnabled: !fused && asBoolean(value.effective_enabled),
    supportsOAuth: asBoolean(value.supports_oauth),
    supportsAuth: asBoolean(value.supports_auth),
    supportsQuota: asBoolean(value.supports_quota),
    quotaProvider: asString(value.quota_provider).trim(),
    oauthProvider,
    oauthProviders,
    oauthProviderEntries,
    authProvider: asString(value.auth_provider).trim(),
    supportsReadiness: asBoolean(value.supports_readiness),
    executorProvider: asString(value.executor_provider).trim(),
    logo: asString(value.logo || metadata?.logo).trim(),
    configFields: configFields.length > 0 ? configFields : (metadata?.configFields ?? []),
    menus: normalizeMenus(value.menus),
    metadata,
  };
};

const normalizePluginList = (value: unknown): PluginListResponse => {
  const source = isRecord(value) ? value : {};
  const plugins = Array.isArray(source.plugins)
    ? (source.plugins
        .map((item) => normalizePluginEntry(item))
        .filter(Boolean) as PluginListEntry[])
    : [];

  return {
    pluginsEnabled: asBoolean(source.plugins_enabled),
    pluginAbiVersion: positiveVersion(source.plugin_abi_version),
    pluginAbiVersions: Array.isArray(source.plugin_abi_versions)
      ? [
          ...new Set(
            source.plugin_abi_versions.filter((v): v is number => positiveVersion(v) !== undefined)
          ),
        ]
      : undefined,
    pluginSchemaVersion: positiveVersion(source.plugin_schema_version),
    pluginsDir: asString(source.plugins_dir).trim() || 'plugins',
    plugins,
  };
};

const normalizePluginConfig = (value: unknown): PluginConfigObject =>
  isRecord(value) ? { ...value } : {};

const normalizeDeleteResult = (value: unknown): PluginDeleteResult => {
  const source = isRecord(value) ? value : {};
  return {
    status: asString(source.status).trim(),
    id: asString(source.id).trim(),
    path: asString(source.path).trim(),
    fileDeleted: asBoolean(source.file_deleted),
    configuredRemoved: asBoolean(source.configured_removed),
    restartRequired: asBoolean(source.restart_required),
  };
};

const normalizeStoreEntry = (value: unknown): PluginStoreEntry | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id).trim();
  if (!id) return null;
  const sourceId = asString(value.source_id).trim();
  const storeId = asString(value.store_id).trim() || (sourceId ? `${sourceId}/${id}` : id);

  const tags = Array.isArray(value.tags)
    ? value.tags.map((item) => asString(item).trim()).filter(Boolean)
    : [];
  const platforms = Array.isArray(value.platforms)
    ? (value.platforms
        .map((item): PluginStorePlatform | null => {
          if (!isRecord(item)) return null;
          const goos = asString(item.goos).trim();
          const goarch = asString(item.goarch).trim();
          return goos || goarch ? { goos, goarch } : null;
        })
        .filter(Boolean) as PluginStorePlatform[])
    : [];

  return {
    storeId,
    sourceId,
    sourceName: asString(value.source_name).trim(),
    sourceUrl: asString(value.source_url).trim(),
    id,
    name: asString(value.name).trim(),
    description: asString(value.description).trim(),
    author: asString(value.author).trim(),
    version: asString(value.version).trim(),
    repository: asString(value.repository).trim(),
    installType: asString(value.install_type).trim(),
    authRequired: asBoolean(value.auth_required),
    authConfigured: asBoolean(value.auth_configured),
    platforms,
    logo: asString(value.logo).trim(),
    homepage: asString(value.homepage).trim(),
    license: asString(value.license).trim(),
    tags,
    installed: asBoolean(value.installed),
    installedVersion: asString(value.installed_version).trim(),
    path: asString(value.path).trim(),
    configured: asBoolean(value.configured),
    registered: asBoolean(value.registered),
    enabled: asBoolean(value.enabled),
    effectiveEnabled: asBoolean(value.effective_enabled),
    updateAvailable: asBoolean(value.update_available),
  };
};

const normalizeStoreSourceError = (value: unknown): PluginStoreSourceError | null => {
  if (!isRecord(value)) return null;
  const sourceId = asString(value.source_id).trim();
  const sourceUrl = asString(value.source_url).trim();
  const message = asString(value.message).trim();
  if (!sourceId && !sourceUrl && !message) return null;
  return {
    sourceId,
    sourceName: asString(value.source_name).trim(),
    sourceUrl,
    message,
  };
};

const normalizeStoreSource = (value: unknown): PluginStoreSource | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id).trim();
  const url = asString(value.url).trim();
  if (!id && !url) return null;
  return {
    id,
    name: asString(value.name).trim(),
    url,
  };
};

const normalizeStoreList = (value: unknown): PluginStoreResponse => {
  const source = isRecord(value) ? value : {};
  const plugins = Array.isArray(source.plugins)
    ? (source.plugins
        .map((item) => normalizeStoreEntry(item))
        .filter(Boolean) as PluginStoreEntry[])
    : [];
  const sources = Array.isArray(source.sources)
    ? (source.sources
        .map((item) => normalizeStoreSource(item))
        .filter(Boolean) as PluginStoreSource[])
    : [];
  const sourceErrors = Array.isArray(source.source_errors)
    ? (source.source_errors
        .map((item) => normalizeStoreSourceError(item))
        .filter(Boolean) as PluginStoreSourceError[])
    : [];

  return {
    pluginsEnabled: asBoolean(source.plugins_enabled),
    pluginsDir: asString(source.plugins_dir).trim() || 'plugins',
    sources,
    sourceErrors,
    plugins,
  };
};

const normalizeInstallResult = (value: unknown): PluginStoreInstallResult => {
  const source = isRecord(value) ? value : {};
  return {
    status: asString(source.status).trim(),
    sourceId: asString(source.source_id).trim(),
    sourceName: asString(source.source_name).trim(),
    sourceUrl: asString(source.source_url).trim(),
    id: asString(source.id).trim(),
    version: asString(source.version).trim(),
    installType: asString(source.install_type).trim(),
    path: asString(source.path).trim(),
    pluginsEnabled: asBoolean(source.plugins_enabled),
    restartRequired: asBoolean(source.restart_required),
  };
};

export interface PluginStoreInstallOptions {
  sourceId?: string;
  version?: string;
}

// 只允许已知账号读取操作。路径由客户端生成，插件清单只用于核对所有者和实例。
export async function readPluginAccountRoute<T>(
  id: 'copilot' | 'codebuddy' | 'qoder',
  params: { state: string } | { auth_index: string },
  signal?: AbortSignal
): Promise<T> {
  if (!['copilot', 'codebuddy', 'qoder'].includes(id) || (id === 'copilot') !== ('state' in params)) {
    throw new Error('plugin_unavailable');
  }
  const assertConnection = guardConfigConnection();
  const listing = await apiClient.get<unknown>('/plugins', { signal });
  assertConnection();
  signal?.throwIfAborted();
  if (!isRecord(listing) || !Array.isArray(listing.plugins) || listing.plugins_enabled !== true) {
    throw new Error('plugin_unavailable');
  }
  const action = id === 'copilot' ? 'login-info' : 'summary';
  const legacyPath = `/plugins/${id}/${action}`;
  const entries = listing.plugins.filter(isRecord);
  const scoped = 'plugin_abi_versions' in listing || entries.some((item) =>
    ['management_routes', 'runtime_generation', 'artifact_sha256', 'fused'].some((field) => field in item)
  );
  const owners = entries.filter((item) => {
    if (item.registered !== true || item.effective_enabled !== true || item.fused === true) return false;
    // 库文件可改名。核对注册名或 ID，再核对宿主登记的精确路由。
    const name = isRecord(item.metadata) ? item.metadata.name : undefined;
    if (![id, `cpa-provider-${id}`].some((alias) => alias === item.id || alias === name)) return false;
    if (!scoped) return true;
    return item.fused === false && Array.isArray(item.management_routes) && item.management_routes.some(
      (route: unknown) => isRecord(route) && route.method === 'GET' && route.path === `/v0/management${legacyPath}`
    );
  });
  if (owners.length !== 1) throw new Error('plugin_unavailable');
  // 只有旧 Core 缺少整个实例描述时才使用 v0，不能在新版拒绝调用后降级重试。
  if (!scoped) {
    const result = await ltsExtensionClient.get<T>(legacyPath, { params, signal });
    assertConnection();
    return result;
  }
  const entry = owners[0];
  const owner = entry.id;
  const generation = positiveVersion(entry.runtime_generation);
  const digest = entry.artifact_sha256;
  if (typeof owner !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(owner) ||
      !generation || (digest !== undefined && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest)))) {
    throw new Error('plugin_unavailable');
  }
  const result = await apiClient.get<T>(`/plugin-routes/${owner}/plugins/${id}/${action}`, {
    params,
    signal,
    headers: {
      'X-CPA-Plugin-Generation': String(generation),
      ...(digest ? { 'X-CPA-Plugin-SHA256': digest } : {}),
    },
  });
  assertConnection();
  return result;
}

export const pluginsApi = {
  async list(): Promise<PluginListResponse> {
    const data = await apiClient.get('/plugins');
    return normalizePluginList(data);
  },

  // LTS extension: plugin readiness has no v8 route.
  readiness: (id: string, authIndex?: string) =>
    ltsExtensionClient.get<unknown>(`/plugins/${encodeURIComponent(id)}/readiness`, {
      params: authIndex ? { auth_index: authIndex } : {},
    }),

  /** v8 config field `plugins.configs.<id>.enabled`, written with If-Match. */
  updateEnabled: (id: string, enabled: boolean) =>
    putConfigValue(`/config/plugins/configs/${encodeURIComponent(id)}/enabled`, enabled),

  async deletePlugin(id: string): Promise<PluginDeleteResult> {
    const data = await apiClient.delete(`/plugins/${encodeURIComponent(id)}`);
    return normalizeDeleteResult(data);
  },

  async getConfig(id: string): Promise<PluginConfigObject> {
    const { value } = await readConfigSnapshot<unknown>(
      `/config/plugins/configs/${encodeURIComponent(id)}`,
      {}
    );
    return normalizePluginConfig(value);
  },

  async patchConfig(id: string, changes: PluginConfigObject) {
    // Form fields are complete values: clearing removes a field and editing an
    // object replaces that object. A v8 PATCH would instead retain nulls and
    // recursively merge objects, so merge touched fields into the latest object
    // and replace only this plugin instance (never the complete config tree).
    const path = `/config/plugins/configs/${encodeURIComponent(id)}`;
    const assertConnection = guardConfigConnection();
    const { value, revision } = await readConfigSnapshot<unknown>(path, {});
    assertConnection();
    const next = normalizePluginConfig(value);
    for (const [key, change] of Object.entries(changes)) {
      if (change === null) delete next[key];
      else next[key] = change;
    }
    return putConfigValue(path, next, revision);
  },
};

export const pluginStoreApi = {
  async list(): Promise<PluginStoreResponse> {
    const data = await apiClient.get('/plugins/store');
    return normalizeStoreList(data);
  },

  async install(
    id: string,
    options: PluginStoreInstallOptions = {}
  ): Promise<PluginStoreInstallResult> {
    const path = `/plugins/store/${encodeURIComponent(id)}/install`;
    const params = new URLSearchParams();
    const sourceId = options.sourceId?.trim();
    const version = options.version?.trim();
    if (sourceId) params.set('source', sourceId);
    if (version) params.set('version', version);
    const query = params.size > 0 ? `?${params.toString()}` : '';
    const data = await apiClient.post(`${path}${query}`, version ? { version } : undefined);
    return normalizeInstallResult(data);
  },
};

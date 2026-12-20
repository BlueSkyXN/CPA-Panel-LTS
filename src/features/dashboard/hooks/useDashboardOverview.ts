import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authFilesApi } from '@/services/api';
import { useAuthStore, useConfigStore, useModelsStore } from '@/stores';
import { useInterval } from '@/hooks/useInterval';
import { useApiKeysForModels } from '@/hooks/useApiKeysForModels';
import { useProviderRecentRequests } from '@/components/providers/hooks/useProviderRecentRequests';
import {
  isRecentRequestBucketList,
  mergeRecentRequestBucketGroups,
  normalizeRecentRequestUsageEntry,
  sumRecentRequests,
  type RecentRequestBucket,
} from '@/utils/recentRequests';
import type { AmpcodeConfig, Config } from '@/types';
import type { AuthFileItem } from '@/types/authFile';
import {
  TRAFFIC_BUCKET_MINUTES,
  type CredentialHealth,
  type DashboardCounts,
  type ProviderTraffic,
  type TrafficWindow,
} from '../types';

const EMPTY_TRAFFIC: TrafficWindow = {
  buckets: [],
  totalSuccess: 0,
  totalFailure: 0,
  total: 0,
  successRate: null,
  peakTotal: 0,
  peakIndex: -1,
  activeBuckets: 0,
  windowMinutes: 0,
};

/** `api-key-usage` 的键形如 `<baseUrl>|<apiKey>`，取第一个分隔符之后的部分 */
const apiKeyFromCompositeKey = (compositeKey: string): string => {
  const separatorIndex = compositeKey.indexOf('|');
  return separatorIndex < 0 ? '' : compositeKey.slice(separatorIndex + 1).trim();
};

const providerIdOfAuthFile = (file: AuthFileItem): string => {
  const candidate = String(file.type ?? file.provider ?? '')
    .trim()
    .toLowerCase();
  return candidate && candidate !== 'empty' ? candidate : 'unknown';
};

const buildTrafficWindow = (bucketGroups: RecentRequestBucket[][]): TrafficWindow => {
  const buckets = mergeRecentRequestBucketGroups(bucketGroups);
  if (buckets.length === 0) {
    return EMPTY_TRAFFIC;
  }

  let totalSuccess = 0;
  let totalFailure = 0;
  let peakTotal = 0;
  let peakIndex = -1;
  let activeBuckets = 0;

  buckets.forEach((bucket, index) => {
    const bucketTotal = bucket.success + bucket.failed;
    totalSuccess += bucket.success;
    totalFailure += bucket.failed;
    if (bucketTotal > 0) {
      activeBuckets += 1;
    }
    if (bucketTotal > peakTotal) {
      peakTotal = bucketTotal;
      peakIndex = index;
    }
  });

  const total = totalSuccess + totalFailure;

  return {
    buckets,
    totalSuccess,
    totalFailure,
    total,
    successRate: total > 0 ? (totalSuccess / total) * 100 : null,
    peakTotal,
    peakIndex,
    activeBuckets,
    windowMinutes: buckets.length * TRAFFIC_BUCKET_MINUTES,
  };
};

interface ProviderAccumulator {
  credentials: number;
  bucketGroups: RecentRequestBucket[][];
}

/** LTS 保留的 ampcode 供应商：任一上游配置存在即计为 1 个已配置供应商 */
const countAmpcodeConfig = (value: AmpcodeConfig | undefined): number => {
  if (!value) return 0;
  const configured =
    Boolean(value.upstreamUrl?.trim()) ||
    Boolean(value.upstreamApiKey?.trim()) ||
    (value.upstreamApiKeys?.length ?? 0) > 0 ||
    (value.modelMappings?.length ?? 0) > 0 ||
    value.forceModelMappings === true;
  return configured ? 1 : 0;
};

const createAccumulator = (): ProviderAccumulator => ({
  credentials: 0,
  bucketGroups: [],
});

/** Provider fleet totals must use the same rolling buckets shown by the traffic chart. */
export const summarizeProviderTraffic = (bucketGroups: RecentRequestBucket[][]) => {
  const buckets = mergeRecentRequestBucketGroups(bucketGroups);
  const { success, failure } = sumRecentRequests(buckets);
  const total = success + failure;

  return {
    buckets,
    success,
    failure,
    total,
    successRate: total > 0 ? (success / total) * 100 : null,
  };
};

export const getProviderKeyCounts = (config: Config) => ({
  gemini: config.geminiApiKeys?.length ?? 0,
  interactions: config.interactionsApiKeys?.length ?? 0,
  codex: config.codexApiKeys?.length ?? 0,
  ampcode: countAmpcodeConfig(config.ampcode),
  xai: config.xaiApiKeys?.length ?? 0,
  claude: config.claudeApiKeys?.length ?? 0,
  vertex: config.vertexApiKeys?.length ?? 0,
  openai: config.openaiCompatibility?.length ?? 0,
});

export function resolveTrafficState(
  keysLoaded: boolean,
  keysFailed: boolean,
  filesLoaded: boolean,
  filesFailed: boolean
) {
  if (keysLoaded && filesLoaded) return keysFailed || filesFailed ? 'stale' : 'ready';
  if ((!keysLoaded && !keysFailed) || (!filesLoaded && !filesFailed)) return 'loading';
  return keysLoaded || filesLoaded ? 'partial' : 'unavailable';
}

/**
 * 汇总仪表盘所需的全部数据。
 *
 * 流量数据有两个互不重叠的来源：`api-key-usage`（配置内联的 API Key 凭证）
 * 与 `auth-files`（文件/运行时凭证）。后端对二者的判定条件互斥，但插件提供的
 * 凭证理论上可同时命中，因此这里按 `account_type` + `account` 做一次防御性去重。
 */
export function useDashboardOverview() {
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const apiBase = useAuthStore((state) => state.apiBase);
  const config = useConfigStore((state) => state.config);
  const fetchConfig = useConfigStore((state) => state.fetchConfig);

  const models = useModelsStore((state) => state.models);
  const modelsLoading = useModelsStore((state) => state.loading);
  const modelsError = useModelsStore((state) => state.error);
  const fetchModelsFromStore = useModelsStore((state) => state.fetchModels);

  const connected = connectionStatus === 'connected';
  const resolveApiKeysForModels = useApiKeysForModels();

  const {
    usageByProvider,
    refreshRecentRequests,
    hasLoaded: keysLoaded,
    failed: keysFailed,
    updatedAt: keysUpdatedAt,
  } = useProviderRecentRequests({
    enabled: connected,
  });

  const managementKey = useAuthStore((state) => state.managementKey);
  const scope = useMemo(
    () => ({ apiBase, managementKey, connected }),
    [apiBase, managementKey, connected]
  );
  const requestId = useRef(0);
  const [authSnapshot, setAuthSnapshot] = useState({
    scope,
    files: null as AuthFileItem[] | null,
    failed: false,
    updatedAt: 0,
  });
  const current = authSnapshot.scope === scope ? authSnapshot : null;
  const authFiles = current?.files ?? null;
  const filesFailed = current?.failed ?? false;
  const trafficState = resolveTrafficState(keysLoaded, keysFailed, authFiles !== null, filesFailed);

  const loadAuthFiles = useCallback(async () => {
    if (!scope.connected) return;
    const id = ++requestId.current;
    try {
      const { files } = await authFilesApi.list();
      if (id !== requestId.current) return;
      // 只有磁盘记录的凭据可能缺少流量字段，已有请求桶则需逐项校验。
      if (
        files.some(
          (file) =>
            file.recent_requests !== undefined && !isRecentRequestBucketList(file.recent_requests)
        )
      ) {
        throw new TypeError('Invalid credential traffic response');
      }
      setAuthSnapshot({ scope, files, failed: false, updatedAt: Date.now() });
    } catch (error) {
      if (id === requestId.current) {
        setAuthSnapshot((prev) =>
          prev.scope === scope
            ? { ...prev, failed: true }
            : { scope, files: null, failed: true, updatedAt: 0 }
        );
      }
      throw error;
    }
  }, [scope]);

  useInterval(() => void loadAuthFiles().catch(() => undefined), connected ? 240_000 : null);

  const loadModels = useCallback(async () => {
    if (!connected || !apiBase) return;
    try {
      const apiKeys = await resolveApiKeysForModels();
      await fetchModelsFromStore(apiBase, apiKeys[0]);
    } catch {
      // 模型列表失败不应影响仪表盘其余部分
    }
  }, [connected, apiBase, resolveApiKeysForModels, fetchModelsFromStore]);

  useEffect(() => {
    if (!connected) return;
    void fetchConfig().catch(() => undefined);
    void loadAuthFiles().catch(() => undefined);
    void loadModels();
  }, [connected, fetchConfig, loadAuthFiles, loadModels]);

  const refresh = useCallback(async () => {
    if (!connected) return;
    const results = await Promise.allSettled([
      fetchConfig(undefined, true),
      loadAuthFiles(),
      loadModels(),
      refreshRecentRequests(),
    ]);
    // Header refresh displays a localized error without echoing management payloads.
    if (results.some((result) => result.status === 'rejected')) throw new Error();
  }, [connected, fetchConfig, loadAuthFiles, loadModels, refreshRecentRequests]);

  const providerKeyCounts = useMemo(() => (config ? getProviderKeyCounts(config) : null), [config]);

  const { traffic, providers } = useMemo(() => {
    const accumulators = new Map<string, ProviderAccumulator>();
    const allBucketGroups: RecentRequestBucket[][] = [];
    const apiKeysFromUsage = new Set<string>();

    const accumulatorFor = (providerId: string): ProviderAccumulator => {
      const existing = accumulators.get(providerId);
      if (existing) return existing;
      const created = createAccumulator();
      accumulators.set(providerId, created);
      return created;
    };

    usageByProvider.forEach((entriesByKey, providerId) => {
      const accumulator = accumulatorFor(providerId);
      entriesByKey.forEach((entry, compositeKey) => {
        const apiKey = apiKeyFromCompositeKey(compositeKey);
        if (apiKey) {
          apiKeysFromUsage.add(apiKey);
        }
        accumulator.credentials += 1;
        if (entry.recentRequests.length > 0) {
          accumulator.bucketGroups.push(entry.recentRequests);
          allBucketGroups.push(entry.recentRequests);
        }
      });
    });

    (authFiles ?? []).forEach((file) => {
      const accountType = String(file.account_type ?? '')
        .trim()
        .toLowerCase();
      const account = String(file.account ?? '').trim();
      // 已经由 api-key-usage 统计过的凭证不再重复计入
      if (accountType === 'api_key' && account && apiKeysFromUsage.has(account)) {
        return;
      }

      const accumulator = accumulatorFor(providerIdOfAuthFile(file));
      const entry = normalizeRecentRequestUsageEntry(file);
      accumulator.credentials += 1;
      if (entry.recentRequests.length > 0) {
        accumulator.bucketGroups.push(entry.recentRequests);
        allBucketGroups.push(entry.recentRequests);
      }
    });

    const providerRows: ProviderTraffic[] = Array.from(accumulators.entries())
      .map(([id, accumulator]) => {
        const summary = summarizeProviderTraffic(accumulator.bucketGroups);
        return {
          id,
          credentials: accumulator.credentials,
          ...summary,
        };
      })
      .sort(
        (a, b) => b.total - a.total || b.credentials - a.credentials || a.id.localeCompare(b.id)
      );

    return {
      traffic: buildTrafficWindow(allBucketGroups),
      providers: providerRows,
    };
  }, [usageByProvider, authFiles]);

  const credentials = useMemo<CredentialHealth | null>(() => {
    if (!authFiles) return null;

    let disabled = 0;
    let unavailable = 0;
    const countsByType = new Map<string, number>();

    authFiles.forEach((file) => {
      if (file.disabled) {
        disabled += 1;
      } else if (file.unavailable) {
        unavailable += 1;
      }
      const type = providerIdOfAuthFile(file);
      countsByType.set(type, (countsByType.get(type) ?? 0) + 1);
    });

    return {
      total: authFiles.length,
      active: authFiles.length - disabled - unavailable,
      disabled,
      unavailable,
      byType: Array.from(countsByType.entries())
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    };
  }, [authFiles]);

  const counts = useMemo<DashboardCounts>(
    () => ({
      managementKeys: config ? (config.apiKeys?.length ?? 0) : null,
      providerKeys: providerKeyCounts
        ? Object.values(providerKeyCounts).reduce((sum, count) => sum + count, 0)
        : null,
      credentials: authFiles ? authFiles.length : null,
      models: modelsLoading || modelsError ? null : models.length,
    }),
    [config, providerKeyCounts, authFiles, models.length, modelsLoading, modelsError]
  );

  return {
    connectionStatus,
    connected,
    config,
    counts,
    providerKeyCounts,
    traffic,
    providers,
    credentials,
    /** 首屏骨架的判定：配置与凭证都还没回来 */
    initialLoading: connected && !config && authFiles === null,
    trafficUpdatedAt: Math.min(keysUpdatedAt, current?.updatedAt ?? 0),
    trafficState,
    keysFailed,
    filesFailed,
    refresh,
  };
}

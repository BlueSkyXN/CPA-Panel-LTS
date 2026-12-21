import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient, authFilesApi } from '@/services/api';
import { useAuthStore, useConfigStore, useModelsStore } from '@/stores';
import { useInterval } from '@/hooks/useInterval';
import { useApiKeysForModels } from '@/hooks/useApiKeysForModels';
import {
  useProviderRecentRequestsLoader,
  type ProviderRecentRequests,
} from '@/components/providers/hooks/useProviderRecentRequests';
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

/** 流量总数、趋势和供应商明细必须来自同一次、同一时间窗口的读取。 */
export function buildDashboardTraffic(
  usageByProvider: ProviderRecentRequests,
  authFiles: AuthFileItem[]
) {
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

  authFiles.forEach((file) => {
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

  // Core 按服务器时间滚动分桶。即使两次请求都成功，也可能刚好跨过十分钟边界。
  const reference = allBucketGroups[0];
  for (const group of allBucketGroups.slice(1)) {
    if (
      group.length !== reference.length ||
      group.some((bucket, index) => !bucket.time || bucket.time !== reference[index].time)
    )
      return null;
  }

  const providerRows: ProviderTraffic[] = Array.from(accumulators.entries())
    .map(([id, accumulator]) => {
      const summary = summarizeProviderTraffic(accumulator.bucketGroups);
      return {
        id,
        credentials: accumulator.credentials,
        ...summary,
      };
    })
    .sort((a, b) => b.total - a.total || b.credentials - a.credentials || a.id.localeCompare(b.id));

  return {
    traffic: buildTrafficWindow(allBucketGroups),
    providers: providerRows,
  };
}

type TrafficSnapshot = NonNullable<ReturnType<typeof buildDashboardTraffic>> & {
  updatedAt: number;
};

type DashboardRead = {
  generation: number;
  files: AuthFileItem[] | null;
  snapshot: TrafficSnapshot | null;
  keysFailed: boolean;
  filesFailed: boolean;
  windowMismatch: boolean;
};

export function resolveTrafficState(read?: DashboardRead) {
  if (!read) return 'loading';
  if (!read.keysFailed && !read.filesFailed && !read.windowMismatch) return 'ready';
  if (read.snapshot) return 'stale';
  return read.keysFailed && read.filesFailed ? 'unavailable' : 'partial';
}

async function loadCredentialTraffic() {
  const { files } = await authFilesApi.list();
  // 仅从磁盘加载的凭据可能没有流量字段。
  if (
    files.some(
      (file) =>
        file.recent_requests !== undefined && !isRecentRequestBucketList(file.recent_requests)
    )
  ) {
    throw new TypeError('Invalid credential traffic response');
  }
  return files;
}

async function readTrafficWindow(loadKeys: () => Promise<ProviderRecentRequests>) {
  const updatedAt = Date.now();
  const [keys, credentials] = await Promise.allSettled([loadKeys(), loadCredentialTraffic()]);
  const files = credentials.status === 'fulfilled' ? credentials.value : null;
  const totals =
    keys.status === 'fulfilled' && files ? buildDashboardTraffic(keys.value, files) : null;

  return {
    files,
    snapshot: totals ? { ...totals, updatedAt } : null,
    keysFailed: keys.status === 'rejected',
    filesFailed: credentials.status === 'rejected',
    windowMismatch: keys.status === 'fulfilled' && files !== null && !totals,
  };
}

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

  const refreshRecentRequests = useProviderRecentRequestsLoader();
  const generation = apiClient.getConnectionGeneration();
  const requestId = useRef(0);
  const [read, setRead] = useState<DashboardRead>();
  const current = connected && read?.generation === generation ? read : undefined;
  const authFiles = current?.files ?? null;
  const filesFailed = current?.filesFailed ?? false;
  const keysFailed = current?.keysFailed ?? false;
  const trafficState = resolveTrafficState(current);
  const traffic = current?.snapshot?.traffic ?? EMPTY_TRAFFIC;
  const providers = current?.snapshot?.providers ?? [];

  const loadTraffic = useCallback(async () => {
    if (!connected) return;
    const id = ++requestId.current;
    const isCurrent = () => id === requestId.current && apiClient.isCurrentConnection(generation);
    if (!isCurrent()) return;
    return readTrafficWindow(refreshRecentRequests)
      .then((first) =>
        // 跨桶时只重读一次，网络失败等待下次手动或定时刷新。
        first.windowMismatch && isCurrent() ? readTrafficWindow(refreshRecentRequests) : first
      )
      .then((next) => {
        if (!isCurrent()) return;
        setRead((previous) => {
          const prior = previous?.generation === generation ? previous : undefined;
          return {
            ...next,
            generation,
            files: next.files ?? prior?.files ?? null,
            snapshot: next.snapshot ?? prior?.snapshot ?? null,
          };
        });
        if (!next.snapshot) throw new Error('Incomplete dashboard traffic');
      });
  }, [connected, generation, refreshRecentRequests]);

  useInterval(() => void loadTraffic().catch(() => undefined), connected ? 240_000 : null);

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
    void loadTraffic().catch(() => undefined);
    void loadModels();
    return () => {
      requestId.current += 1;
    };
  }, [connected, fetchConfig, loadTraffic, loadModels]);

  const refresh = useCallback(async () => {
    if (!connected) return;
    const results = await Promise.allSettled([
      fetchConfig(undefined, true),
      loadTraffic(),
      loadModels(),
    ]);
    // Header refresh displays a localized error without echoing management payloads.
    if (results.some((result) => result.status === 'rejected')) throw new Error();
  }, [connected, fetchConfig, loadTraffic, loadModels]);

  const providerKeyCounts = useMemo(() => (config ? getProviderKeyCounts(config) : null), [config]);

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
    trafficUpdatedAt: current?.snapshot?.updatedAt ?? 0,
    windowMismatch: current?.windowMismatch ?? false,
    trafficState,
    keysFailed,
    filesFailed,
    refresh,
  };
}

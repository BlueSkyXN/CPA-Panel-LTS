import { ltsExtensionClient } from './client';
import { isExecution } from '@/utils/usage/execution';
import { isRecord } from '@/utils/helpers';
import type {
  UsageQueryDetails,
  UsageQueryPage,
  UsageQueryMetrics,
  UsageQueryRequest,
  UsageQuerySession,
  UsageQuerySummary,
} from '@/types/usageQuery';

const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string');
const envelope = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) && v.version === 1 && typeof v.bound === 'string' && v.bound.length > 0;
const ratio = (v: unknown) =>
  isRecord(v) && number(v.numerator) && number(v.denominator) && number(v.samples);
export const isUsageQueryMetrics = (v: unknown): v is UsageQueryMetrics => {
  if (!isRecord(v)) return false;
  if (
    ![
      'requests',
      'success',
      'failure',
      'tokens',
      'input',
      'output',
      'reasoning',
      'cache_read',
      'cache_write',
      'prompt',
      'latency_ms',
      'latency_samples',
      'ttfb_samples',
    ].every((k) => number(v[k]))
  )
    return false;
  if (!['output_tps', 'average_tps', 'visible_tps', 'reasoning_ratio'].every((k) => ratio(v[k])))
    return false;
  return (
    v.prices === undefined ||
    (Array.isArray(v.prices) &&
      v.prices.every(
        (p) =>
          isRecord(p) &&
          typeof p.model === 'string' &&
          ['std', 'fast', 'ultrafast'].includes(String(p.tier)) &&
          ['effective', 'response', 'outbound', 'request', 'assumed'].includes(
            String(p.evidence)
          ) &&
          ['short', 'long'].includes(String(p.band)) &&
          ['requests', 'tokens', 'prompt', 'cache_read', 'cache_write', 'output'].every((k) =>
            number(p[k])
          )
      ))
  );
};
const invalid = (): never => {
  throw new Error('Invalid usage query response');
};
const detail = (v: unknown) => {
  if (
    !isRecord(v) ||
    (v.execution !== undefined && !isExecution(v.execution)) ||
    typeof v.timestamp !== 'string' ||
    typeof v.source !== 'string' ||
    typeof v.auth_index !== 'string' ||
    (v.account_id !== undefined && typeof v.account_id !== 'string') ||
    (v.upstream_origin !== undefined && typeof v.upstream_origin !== 'string') ||
    (v.upstream_endpoint !== undefined && typeof v.upstream_endpoint !== 'string') ||
    (v.upstream_transport !== undefined && typeof v.upstream_transport !== 'string') ||
    (v.upstream_model !== undefined &&
      v.upstream_model !== null &&
      typeof v.upstream_model !== 'string') ||
    typeof v.failed !== 'boolean' ||
    !isRecord(v.tokens)
  )
    return false;
  const tokens = v.tokens;
  return (
    ['input_tokens', 'output_tokens', 'reasoning_tokens', 'cached_tokens', 'total_tokens'].every(
      (k) => number(tokens[k])
    ) &&
    ['cache_read_tokens', 'cache_creation_tokens'].every(
      (k) => tokens[k] === undefined || number(tokens[k])
    )
  );
};
export function decodeUsageQuerySession(v: unknown): UsageQuerySession {
  if (
    !envelope(v) ||
    !number(v.now_ms) ||
    !number(v.max_page_size) ||
    (v.service_tier_version !== undefined &&
      (!Number.isSafeInteger(v.service_tier_version) || Number(v.service_tier_version) < 1)) ||
    !strings(v.models) ||
    (v.export_version !== undefined &&
      (!Number.isSafeInteger(v.export_version) || Number(v.export_version) < 1)) ||
    (v.max_export_page_size !== undefined &&
      (!Number.isSafeInteger(v.max_export_page_size) || Number(v.max_export_page_size) < 1)) ||
    (v.export_version === 1 && v.max_export_page_size === undefined) ||
    (v.analytics_version !== undefined &&
      (!number(v.analytics_version) || !Number.isSafeInteger(v.analytics_version))) ||
    (v.execution_version !== undefined && !Number.isSafeInteger(v.execution_version)) ||
    (v.upstream_target_version !== undefined &&
      (!Number.isSafeInteger(v.upstream_target_version) || Number(v.upstream_target_version) < 1)) ||
    (v.reasoning_observation_version !== undefined &&
      (!Number.isSafeInteger(v.reasoning_observation_version) || Number(v.reasoning_observation_version) < 1)) ||
    (v.cache_observation_version !== undefined &&
      (!Number.isSafeInteger(v.cache_observation_version) || Number(v.cache_observation_version) < 1)) ||
    (v.max_analytics_rows !== undefined && !number(v.max_analytics_rows))
  )
    return invalid();
  // Negotiate once. Earlier Core versions reject unknown fields in a query.
  const { service_tier_version, ...session } = v;
  return {
    ...session,
    ...(Number(service_tier_version) >= 2 ? { service_tier_version: 2 } : {}),
  } as unknown as UsageQuerySession;
}
export function decodeUsageQuerySummary(v: unknown): UsageQuerySummary {
  if (!envelope(v) || !number(v.now_ms) || !isUsageQueryMetrics(v.totals) || !isRecord(v.groups))
    return invalid();
  if (v.classified !== undefined && (!number(v.classified) || v.classified > v.totals.requests)) return invalid();
  if (v.compaction !== undefined && (!isRecord(v.compaction) || !isUsageQueryMetrics(v.compaction.metrics) ||
      !number(v.classified) || v.compaction.metrics.requests > v.classified ||
      !isRecord(v.compaction.failures) || !Object.values(v.compaction.failures).every(number))) return invalid();
  for (const groups of Object.values(v.groups)) {
    if (
      !Array.isArray(groups) ||
      !groups.every(
        (g) =>
          isRecord(g) &&
          isUsageQueryMetrics(g.metrics) &&
          ['api', 'model', 'source', 'auth_index'].every(
            (k) => g[k] === undefined || typeof g[k] === 'string'
          ) &&
          (g.start_ms === undefined || number(g.start_ms))
      )
    )
      return invalid();
  }
  return v as unknown as UsageQuerySummary;
}
function decodeUsageQueryPage(v: unknown, maxItems: number): UsageQueryPage {
  if (
    !envelope(v) ||
    !number(v.total) ||
    !Array.isArray(v.items) ||
    v.items.length > maxItems ||
    (v.next_cursor !== undefined && typeof v.next_cursor !== 'string')
  )
    return invalid();
  if (
    !v.items.every(
      (item) =>
        isRecord(item) &&
        typeof item.id === 'string' &&
        typeof item.api === 'string' &&
        typeof item.model === 'string' &&
        detail(item.detail)
    )
  )
    return invalid();
  return v as unknown as UsageQueryPage;
}
export const decodeUsageQueryExport = (v: unknown): UsageQueryPage => decodeUsageQueryPage(v, 1000);
export function decodeUsageQueryDetails(v: unknown): UsageQueryDetails {
  decodeUsageQueryPage(v, 200);
  if (!isRecord(v) || !isUsageQueryMetrics(v.metrics)) return invalid();
  if (v.options !== undefined) {
    const o = v.options;
    if (
      !isRecord(o) ||
      !isUsageQueryMetrics(o.metrics) ||
      (o.has_default_effort !== undefined && typeof o.has_default_effort !== 'boolean') ||
      !['models', 'apis', 'auth_indices', 'efforts'].every((k) => strings(o[k])) ||
      !Array.isArray(o.identities) ||
      !o.identities.every(
        (id) => isRecord(id) && typeof id.source === 'string' && typeof id.auth_index === 'string'
      )
    )
      return invalid();
  }
  return v as unknown as UsageQueryDetails;
}

export const usageQueryApi = {
  capabilities: async () =>
    decodeUsageQuerySession(await ltsExtensionClient.get<unknown>('/usage/query/capabilities')),
  summary: async (q: UsageQueryRequest, signal?: AbortSignal) =>
    decodeUsageQuerySummary(
      await ltsExtensionClient.post<unknown>('/usage/query/summary', q, { signal, timeout: 30_000 })
    ),
  pricing: async (q: UsageQueryRequest, signal?: AbortSignal) =>
    decodeUsageQuerySummary(
      await ltsExtensionClient.post<unknown>('/usage/query/pricing', q, { signal, timeout: 30_000 })
    ),
  exportPage: async (q: UsageQueryRequest, signal?: AbortSignal) =>
    decodeUsageQueryExport(
      await ltsExtensionClient.post<unknown>('/usage/query/export', q, { signal, timeout: 30_000 })
    ),
  details: async (q: UsageQueryRequest, signal?: AbortSignal) =>
    decodeUsageQueryDetails(
      await ltsExtensionClient.post<unknown>('/usage/query/details', q, { signal, timeout: 30_000 })
    ),
};

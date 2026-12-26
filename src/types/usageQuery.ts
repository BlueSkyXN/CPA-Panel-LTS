import type { CacheValueState } from '@/utils/usage/cacheAnalytics';
import type { UsageDetail } from '@/utils/usage';
import type { UpstreamTransport } from '@/utils/usage/requestSize';
import type { DisplayServiceTier, ServiceTierFlow } from '@/utils/usage/serviceTier';

export interface UsageQuerySession {
  service_tier_version?: 2;
  version: 1;
  bound: string;
  now_ms: number;
  models: string[];
  max_page_size: number;
  export_version?: number;
  max_export_page_size?: number;
  analytics_version?: number;
  execution_version?: number;
  upstream_target_version?: number;
  cache_observation_version?: number;
  reasoning_observation_version?: number;
  max_analytics_rows?: number;
}
export interface UsageQueryIdentity {
  source: string;
  auth_index: string;
}
export interface UsageQueryFilter {
  request_kind?: 'compaction' | 'inference';
  compaction_mode?: 'native' | 'cpa';
  client_transport?: 'http' | 'sse' | 'websocket';
  upstream_transport?: UpstreamTransport;
  summary_model?: string;
  planning_requests?: number;
  inference_requests?: number;
  model?: string;
  api?: string;
  auth_index?: string;
  identities?: UsageQueryIdentity[];
  tier?: DisplayServiceTier;
  tier_flow?: ServiceTierFlow;
  effort?: string;
  effort_default?: boolean;
  failed?: boolean;
  cached?: boolean;
  cache_read_state?: CacheValueState;
  cache_write_state?: CacheValueState;
  metric?: string;
  minimum?: number;
  maximum?: number;
}
export type UsageQueryModule =
  | 'models'
  | 'api_models'
  | 'credentials'
  | 'hours'
  | 'days'
  | 'minutes'
  | 'rates'
  | 'status'
  | 'health';
export interface UsageQueryRequest {
  service_tier_version?: 2;
  bound?: string;
  now_ms?: number;
  from_ms?: number;
  to_ms?: number;
  hour_from_ms?: number;
  timezone?: string;
  modules?: UsageQueryModule[];
  filter?: UsageQueryFilter;
  limit?: number;
  cursor?: string;
  include_options?: boolean;
  rules?: Record<string, { long_threshold?: number }>;
}
export interface UsageQueryRatio {
  numerator: number;
  denominator: number;
  samples: number;
}
export interface UsageQueryPriceGroup {
  model: string;
  tier: DisplayServiceTier;
  evidence: 'effective' | 'response' | 'outbound' | 'request' | 'assumed';
  band: 'short' | 'long';
  requests: number;
  tokens: number;
  prompt: number;
  cache_read: number;
  cache_write: number;
  output: number;
}
export interface UsageQueryMetrics {
  requests: number;
  success: number;
  failure: number;
  tokens: number;
  input: number;
  output: number;
  reasoning: number;
  cache_read: number;
  cache_write: number;
  prompt: number;
  latency_ms: number;
  latency_samples: number;
  ttfb_samples: number;
  output_tps: UsageQueryRatio;
  average_tps: UsageQueryRatio;
  visible_tps: UsageQueryRatio;
  reasoning_ratio: UsageQueryRatio;
  prices?: UsageQueryPriceGroup[];
}
export interface UsageQueryGroup {
  api?: string;
  model?: string;
  source?: string;
  auth_index?: string;
  start_ms?: number;
  metrics: UsageQueryMetrics;
}
export interface UsageQuerySummary {
  classified?: number;
  compaction?: { metrics: UsageQueryMetrics; failures: Record<string, number> };
  version: 1;
  bound: string;
  now_ms: number;
  totals: UsageQueryMetrics;
  groups: Partial<Record<UsageQueryModule, UsageQueryGroup[]>>;
}
export interface UsageQueryItem {
  id: string;
  api: string;
  model: string;
  detail: UsageDetail;
}
export interface UsageQueryOptions {
  models: string[];
  apis: string[];
  identities: UsageQueryIdentity[];
  auth_indices: string[];
  efforts: string[];
  has_default_effort?: boolean;
  metrics: UsageQueryMetrics;
}
export interface UsageQueryPage {
  version: 1;
  bound: string;
  items: UsageQueryItem[];
  total: number;
  next_cursor?: string;
}
export interface UsageQueryDetails extends UsageQueryPage {
  metrics: UsageQueryMetrics;
  options?: UsageQueryOptions;
}

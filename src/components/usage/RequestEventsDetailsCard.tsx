import {
  Fragment,
  useEffect,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ThHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import {
  CacheDiagnosticsDetails,
  cacheFieldSummary,
  readCacheObservation,
  type CacheEventsView,
  type CacheUsageRow,
} from '@/lts/cacheDiagnostics';
import { CACHE_STATES, cacheValueState, isCacheValueState, type CacheValueState } from '@/utils/usage/cacheAnalytics';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconChevronDown, IconSettings, IconSlidersHorizontal } from '@/components/ui/icons';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Sheet } from '@/components/ui/Sheet';
import { useLocalStorage } from '@/hooks/useLocalStorage';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { authFilesApi } from '@/services/api/authFiles';
import { optionalLocalStorage, optionalSessionStorage } from '@/services/storage/optionalStorage';
import type { GeminiKeyConfig, ProviderKeyConfig, OpenAIProviderConfig } from '@/types';
import type { AuthFileItem } from '@/types/authFile';
import type { CredentialInfo } from '@/types/sourceInfo';
import { buildSourceInfoMap, resolveSourceDisplay } from '@/utils/sourceResolver';
import { formatFileSize } from '@/utils/format';
import { parseTimestampMs } from '@/utils/timestamp';
import { isLargeRequestConnectFailure, readUpstreamTarget, upstreamPayloadBytes } from '@/utils/usage/requestSize';
import {
  classifyServiceTier,
  calculateAverageTps,
  calculateCostEstimate,
  calculateDecodeDurationMs,
  calculateFirstContentMs,
  calculateReasoningRatio,
  resolvePerformanceTokens,
  calculateOutputTps,
  calculateVisibleAverageTps,
  collectUsageDetails,
  extractFailureReason,
  extractFailureStatus,
  extractLatencyMs,
  extractTTFAMs,
  extractTTFBMs,
  extractTTFTMs,
  extractTimingVersion,
  extractTotalTokens,
  formatDurationMs,
  formatPerSecondValue,
  LATENCY_SOURCE_FIELD,
  TTFB_SOURCE_FIELD,
  normalizeAuthIndex,
  normalizeUsageSourceId,
  normalizeSemanticTimingMs,
  resolveServiceTier,
  summarizeUsagePerformance,
  type CostEstimateStatus,
  type DisplayServiceTier,
  type PriceProfileV3,
  type ResolvedServiceTier,
  type UsageCustomTimeRange,
  type UsagePresetTimeRange,
  type UsageTimeRange,
  type UsageDetail,
} from '@/utils/usage';
import {
  getUsageCacheTokenCounts,
  getUsageNonCacheReadInputTokenCount,
} from '@/utils/usage/cacheTokens';
import {
  normalizeReasoningEffort,
  observedReasoningTokens,
  readReasoningObservation,
  type ReasoningObservation,
} from '@/utils/usage/reasoningEffort';
import { EventActionMenu } from './EventActionMenu';
import { eventCost, eventDuration } from './eventDisplay';
import { ExecutionFilters, ExecutionInsights } from './ExecutionInsights';
import { transportLabel, matchesExecution, type ExecutionFilter, type Execution } from '@/utils/usage/execution';
import { describeFailureReason } from '@/utils/usage/failureReason';
import { SERVICE_TIER_FLOWS, serviceTierFlow } from '@/utils/usage/serviceTier';
import { normalizeResponseCyberProgram } from '@/utils/usage/cyberProgram';
import { downloadBlob } from '@/utils/download';
import { logsApi } from '@/services/api/logs';
import styles from '@/pages/UsagePage.module.scss';
import type { UsageQuerySession, UsageQueryFilter } from '@/types/usageQuery';
import { queryItemDetail, useUsageQueryDetails } from './hooks/useUsageQueryDetails';
import { buildRequestEventFilterOptions } from './requestEventFilterOptions';
import { analyticsQueryFilter, type AnalyticsFilters } from '@/utils/usage/analyticsFilters';
import { useNotificationStore } from '@/stores/useNotificationStore';
import { preparePriceProfile } from '@/utils/usage/pricing';

const ALL_FILTER = '__all__';
const SERVICE_TIER_FAST_FILTER = '__service_tier_fast__';
const SERVICE_TIER_STD_FILTER = '__service_tier_std__';
const SERVICE_TIER_FILTER_VALUES = {
  ultrafast: '__service_tier_ultrafast__',
  fast: SERVICE_TIER_FAST_FILTER,
  std: SERVICE_TIER_STD_FILTER,
  fast_to_std: '__service_tier_fast_to_std__',
  std_to_fast: '__service_tier_std_to_fast__',
};
const REQUEST_EVENT_FILTERS_STORAGE_KEY = 'cpa-request-event-filters-v1';

function readStoredEventFilters(): Record<string, string> {
  try {
    const raw = optionalSessionStorage.getItem(REQUEST_EVENT_FILTERS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'string'));
    }
  } catch { /* Storage may be unavailable. */ }
  return {};
}

function saveStoredEventFilters(filters: Record<string, string>) {
  const saved = { ...filters };
  delete saved.serviceTierV2;
  // Old panels restore All when serviceTier is absent. Their next explicit tier choice takes precedence.
  if (saved.serviceTier === SERVICE_TIER_FILTER_VALUES.ultrafast) {
    saved.serviceTierV2 = saved.serviceTier;
    delete saved.serviceTier;
  }
  try {
    optionalSessionStorage.setItem(REQUEST_EVENT_FILTERS_STORAGE_KEY, JSON.stringify(saved));
  } catch { /* Keep the selection in memory when storage is unavailable. */ }
}
const DEFAULT_EFFORT_FILTER = '__reasoning_effort_default__';
const REASONING_EFFORT_LEGACY_UNKNOWN_FILTER = '__reasoning_effort_legacy_unknown__';
const REASONING_EFFORT_RAW_FILTER_PREFIX = '__reasoning_effort_raw__:';
const RESULT_SUCCESS_FILTER = '__result_success__';
const RESULT_FAILED_FILTER = '__result_failed__';
const CACHE_PRESENT_FILTER = '__cache_present__';
const CACHE_ABSENT_FILTER = '__cache_absent__';
const REQUEST_EVENTS_PAGE_SIZE = 100;
const REQUEST_IDENTITY_ENDPOINT_REGEX = /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+\/\S*/i;
const maskRequestKey = (value: string): string => {
  if (value.length <= 4) return '**';
  if (value.length <= 7) return `${value.slice(0, 1)}**${value.slice(-1)}`;
  return `${value.slice(0, 2)}**${value.slice(-2)}`;
};
const LEGACY_COLUMN_VISIBILITY_STORAGE_KEYS = [
  'cli-proxy-usage-request-event-columns-v1',
  'cli-proxy-usage-request-event-columns-v2',
] as const;
const COLUMN_VISIBILITY_STORAGE_KEY = 'cli-proxy-usage-request-event-columns-v3';

const REQUEST_EVENT_PRESET_TIME_RANGES = ['1h', '3h', '6h', '12h', '24h', '48h', '7d', '14d', '30d', '90d'] as const;
const REQUEST_EVENT_TIME_RANGES = ['page', 'all', ...REQUEST_EVENT_PRESET_TIME_RANGES] as const;
type RequestEventTimeRange = (typeof REQUEST_EVENT_TIME_RANGES)[number];

const REQUEST_EVENT_TIME_RANGE_MS: Record<
  Exclude<RequestEventTimeRange, 'page' | 'all'>,
  number
> = {
  '1h': 1 * 60 * 60 * 1000,
  '3h': 3 * 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '48h': 48 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '14d': 14 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

const PAGE_TIME_RANGE_MS: Record<UsagePresetTimeRange, number> = {
  '1h': 1 * 60 * 60 * 1000,
  '3h': 3 * 60 * 60 * 1000,
  '6h': 6 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '48h': 48 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '14d': 14 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '90d': 90 * 24 * 60 * 60 * 1000,
};

const PAGE_TIME_RANGE_LABEL_KEYS: Record<UsageTimeRange, string> = {
  ...REQUEST_EVENT_PRESET_TIME_RANGES.reduce(
    (labels, preset) => {
      labels[preset] = `usage_stats.range_${preset}`;
      return labels;
    },
    {} as Record<UsagePresetTimeRange, string>
  ),
  custom: 'usage_stats.range_custom',
  all: 'usage_stats.range_all',
};

// Below 90% is abnormal. 90% up to 95% is only the floor; 95% and above is normal.
const CACHE_RATE_ABNORMAL_THRESHOLD = 0.9;
const CACHE_RATE_NORMAL_THRESHOLD = 0.95;

const REQUEST_EVENT_COLUMN_IDS = [
  'timestamp',
  'model',
  'upstreamModel',
  'requestKey',
  'source',
  'authIndex',
  'tier',
  'result',
  'requestKind',
  'inbound',
  'transport',
  'requestSize',
  'latency',
  'ttfb',
  'firstContent',
  'ttft',
  'ttfa',
  'outputTps',
  'averageTps',
  'visibleAverageTps',
  'reasoningRatio',
  'effort',
  'totalInputTokens',
  'nonCacheReadInputTokens',
  'totalOutputTokens',
  'displayedOutputTokens',
  'reasoningTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'totalTokens',
  'cost',
  'requestLog',
] as const;

type RequestEventColumnId = (typeof REQUEST_EVENT_COLUMN_IDS)[number];
type RequestEventColumnVisibility = Record<RequestEventColumnId, boolean>;
type RequestIdentityType = 'configured-key' | 'endpoint' | 'caller' | 'unknown';
type RequestEventCacheRateTone = 'unavailable' | 'low' | 'medium' | 'high' | 'anomaly';
type RequestEventCostTone =
  | 'unavailable'
  | 'inactive'
  | 'free'
  | 'micro'
  | 'low'
  | 'medium'
  | 'elevated'
  | 'high'
  | 'critical';
type RequestEventReasoningEffortTone =
  | 'empty'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'
  | 'other';

type RequestEventHeaderTooltipState = {
  key: string;
  text: string;
  anchorEl: HTMLTableCellElement;
  left: number;
  top: number;
  width: number;
  transform: string;
};

const buildRequestEventHeaderTooltipState = (
  key: string,
  text: string,
  anchorEl: HTMLTableCellElement
): RequestEventHeaderTooltipState => {
  const viewportMargin = 16;
  const tooltipOffset = 8;
  const tooltipSafeHeight = 132;
  const width = Math.min(360, Math.max(0, window.innerWidth - viewportMargin * 2));
  const rect = anchorEl.getBoundingClientRect();
  const halfWidth = width / 2;
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, viewportMargin + halfWidth),
    Math.max(viewportMargin + halfWidth, window.innerWidth - viewportMargin - halfWidth)
  );
  const openBelow =
    window.innerHeight - rect.bottom >= tooltipSafeHeight || rect.top < tooltipSafeHeight;

  return {
    key,
    text,
    anchorEl,
    left,
    top: openBelow ? rect.bottom + tooltipOffset : rect.top - tooltipOffset,
    width,
    transform: openBelow ? 'translateX(-50%)' : 'translate(-50%, -100%)',
  };
};

const REQUEST_EVENT_NUMERIC_METRIC_IDS = [
  'totalInputTokens',
  'nonCacheReadInputTokens',
  'totalOutputTokens',
  'displayedOutputTokens',
  'reasoningTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'totalTokens',
] as const;

type RequestEventNumericMetricId = (typeof REQUEST_EVENT_NUMERIC_METRIC_IDS)[number];

const DEFAULT_COLUMN_VISIBILITY: RequestEventColumnVisibility = {
  timestamp: true,
  model: true,
  upstreamModel: false,
  requestKey: true,
  source: false,
  authIndex: false,
  tier: true,
  result: true,
  requestKind: true,
  inbound: true,
  transport: true,
  requestSize: true,
  latency: true,
  ttfb: true,
  firstContent: true,
  ttft: true,
  ttfa: true,
  outputTps: true,
  averageTps: true,
  visibleAverageTps: false,
  reasoningRatio: false,
  effort: true,
  totalInputTokens: true,
  nonCacheReadInputTokens: true,
  totalOutputTokens: true,
  displayedOutputTokens: true,
  reasoningTokens: true,
  cacheReadTokens: true,
  cacheWriteTokens: true,
  totalTokens: true,
  cost: true,
  // Request logs exist only when Core request-log is enabled, so the action column is opt-in.
  requestLog: false,
};

const COLUMN_VISIBILITY_CUSTOM_BACKUP_KEY = 'cli-proxy-usage-request-event-columns-custom-backup';
// 紧凑排查视图：默认列集合里挑出定位单条问题所需的最小集合；
// 完整列集合与用户自定义配置不受影响。
const COMPACT_COLUMN_VISIBILITY: RequestEventColumnVisibility = {
  ...DEFAULT_COLUMN_VISIBILITY,
  ttfb: false,
  firstContent: false,
  ttft: false,
  outputTps: false,
  averageTps: false,
  nonCacheReadInputTokens: false,
  displayedOutputTokens: false,
  reasoningTokens: false,
  cacheWriteTokens: false,
};

const CACHE_PRESET_COLUMNS = new Set<RequestEventColumnId>([
  'timestamp', 'model', 'authIndex', 'result', 'transport', 'totalInputTokens', 'cacheReadTokens', 'cacheWriteTokens',
]);
const CACHE_COLUMN_VISIBILITY = Object.fromEntries(
  REQUEST_EVENT_COLUMN_IDS.map((id) => [id, CACHE_PRESET_COLUMNS.has(id)])
) as RequestEventColumnVisibility;

const eventColumns = (...ids: RequestEventColumnId[]) =>
  Object.fromEntries(
    REQUEST_EVENT_COLUMN_IDS.map((id) => [id, ids.includes(id)])
  ) as RequestEventColumnVisibility;

const WORKSPACE_VIEWS = {
  regular: eventColumns(
    'timestamp',
    'model',
    'source',
    'tier',
    'result',
    'latency',
    'ttfb',
    'averageTps',
    'effort',
    'cacheReadTokens',
    'totalTokens',
    'cost'
  ),
  performance: eventColumns(
    'timestamp',
    'model',
    'result',
    'latency',
    'ttfb',
    'firstContent',
    'ttft',
    'ttfa',
    'outputTps',
    'averageTps'
  ),
  tokens: eventColumns(
    'timestamp',
    'model',
    'source',
    'totalInputTokens',
    'totalOutputTokens',
    'reasoningTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'totalTokens',
    'cost'
  ),
  full: DEFAULT_COLUMN_VISIBILITY,
};
type WorkspaceView = keyof typeof WORKSPACE_VIEWS | 'custom';
type RequestEventRow = {
  id: string;
  timestamp: string;
  timestampMs: number;
  timestampLabel: string;
  model: string;
  requestedModel: string | null;
  upstreamModel: string | null;
  requestIdentityToken: string;
  requestIdentityType: RequestIdentityType;
  requestIdentityLabel: string;
  requestKeyHint: string;
  requestKeyConfigIndex: number | null;
  sourceKey: string;
  sourceRaw: string;
  source: string;
  sourceType: string;
  authIndex: string;
  accountId?: string;
  serviceTier: string | null;
  requestServiceTier: string | null;
  outboundServiceTier: string | null;
  responseServiceTier: string | null;
  effectiveServiceTier: string | null;
  responseCyberProgram: string | null;
  executionLabel: string;
  resolvedServiceTier: ResolvedServiceTier;
  requestDisplayServiceTier: DisplayServiceTier | null;
  serviceTierFilterValue: string;
  requestServiceTierLabel: string | null;
  serviceTierLabel: string;
  serviceTierTitle: string;
  reasoningEffort: string | null;
  reasoningEffortFilterValue: string;
  reasoningEffortLabel: string;
  failed: boolean;
  failureStatus: number | null;
  failureReason: string | null;
  traceId: string | null;
  requestId?: string;
  diagnosticsId?: string;
  diagnosticsInstanceId?: string;
  cacheObservation?: unknown;
  execution?: Execution;
  upstreamTransport: string | null;
  upstreamTarget: ReturnType<typeof readUpstreamTarget>;
  upstreamRequestBytes: number | null;
  upstreamRequestWireBytes: number | null;
  upstreamRequestEncoding: string | null;
  largeConnectFailure: boolean;
  latencyMs: number | null;
  ttfbMs: number | null;
  timingVersion: number | null;
  firstContentMs: number | null;
  ttftMs: number | null;
  ttfaMs: number | null;
  outputTiming: UsageDetail['output_timing'];
  decodeDurationMs: number | null;
  outputTps: number | null;
  averageTps: number | null;
  visibleAverageTps: number | null;
  reasoningRatio: number | null;
  inputTokens: number;
  nonCacheReadInputTokens: number;
  outputTokens: number;
  displayedOutputTokens: number | null;
  performanceOutputTokens: number | null;
  performanceReasoningTokens: number | null;
  tokenBreakdown: UsageDetail['token_breakdown'];
  reasoningTokens: number | null;
  reasoningTokensLabel: string;
  reasoningObservation?: ReasoningObservation;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheRate: number | null;
  cacheRateTone: RequestEventCacheRateTone;
  longContext: boolean;
  totalTokens: number;
  costAmount: number | null;
  costStatus: CostEstimateStatus;
  costTone: RequestEventCostTone;
};

const isRequestEventNumericMetricId = (value: string): value is RequestEventNumericMetricId =>
  REQUEST_EVENT_NUMERIC_METRIC_IDS.some((candidate) => candidate === value);

const getRequestEventNumericValue = (
  row: RequestEventRow,
  metric: RequestEventNumericMetricId
): number => {
  switch (metric) {
    case 'totalInputTokens':
      return row.inputTokens;
    case 'nonCacheReadInputTokens':
      return row.nonCacheReadInputTokens;
    case 'totalOutputTokens':
      return row.outputTokens;
    case 'displayedOutputTokens':
      return row.displayedOutputTokens ?? Number.NaN;
    case 'reasoningTokens':
      return row.reasoningTokens ?? Number.NaN;
    case 'cacheReadTokens':
      return row.cacheReadTokens;
    case 'cacheWriteTokens':
      return row.cacheWriteTokens;
    case 'totalTokens':
      return row.totalTokens;
  }
};

const parseNumericFilterBound = (value: string): number | null => {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

const resolveNumericFilterPopoverStyle = (trigger: HTMLElement): CSSProperties => {
  const viewportMargin = 16;
  const popoverOffset = 8;
  const popoverWidth = Math.min(420, Math.max(0, window.innerWidth - viewportMargin * 2));
  const triggerBounds = trigger.getBoundingClientRect();
  const left = Math.min(
    Math.max(triggerBounds.left, viewportMargin),
    Math.max(viewportMargin, window.innerWidth - popoverWidth - viewportMargin)
  );
  const spaceBelow = window.innerHeight - triggerBounds.bottom - viewportMargin - popoverOffset;
  const spaceAbove = triggerBounds.top - viewportMargin - popoverOffset;
  const openBelow = spaceBelow >= 420 || spaceBelow >= spaceAbove;
  const availableHeight = Math.max(0, openBelow ? spaceBelow : spaceAbove);
  const verticalPosition = openBelow
    ? { top: triggerBounds.bottom + popoverOffset }
    : { bottom: window.innerHeight - triggerBounds.top + popoverOffset };

  return {
    position: 'fixed',
    left,
    width: popoverWidth,
    maxHeight: Math.min(620, availableHeight),
    ...verticalPosition,
  };
};

const numericFilterPopoverStylesEqual = (
  current: CSSProperties | null,
  next: CSSProperties
): boolean =>
  current?.position === next.position &&
  current?.top === next.top &&
  current?.bottom === next.bottom &&
  current?.left === next.left &&
  current?.width === next.width &&
  current?.maxHeight === next.maxHeight;

export interface RequestEventsDetailsCardProps {
  workspace?: boolean;
  initialAnalyticsFilters?: AnalyticsFilters | null;
  /** 下钻携带的初始结果筛选：只显示失败记录。 */
  initialResultFailed?: boolean;
  initialCacheReadState?: CacheValueState;
  initialCacheWriteState?: CacheValueState;
  onAnalyze?: (row: CacheUsageRow, view: CacheEventsView) => void;
  restoreCacheView?: CacheEventsView;
  querySession?: UsageQuerySession | null;
  usage: unknown;
  loading: boolean;
  pageTimeRange: UsageTimeRange;
  /** pageTimeRange 为 'custom' 时的自定义起止窗口（毫秒）；无效或缺失时退化为不过滤 */
  pageTimeRangeCustom?: UsageCustomTimeRange | null;
  referenceNowMs: number;
  priceProfile: PriceProfileV3;
  requestApiKeys: string[];
  geminiKeys: GeminiKeyConfig[];
  claudeConfigs: ProviderKeyConfig[];
  codexConfigs: ProviderKeyConfig[];
  vertexConfigs: ProviderKeyConfig[];
  openaiProviders: OpenAIProviderConfig[];
}

const toNumber = (value: unknown): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return parsed;
};

const getReasoningEffortFilterValue = (reasoningEffort: string | null): string => {
  if (!reasoningEffort) return REASONING_EFFORT_LEGACY_UNKNOWN_FILTER;
  return `${REASONING_EFFORT_RAW_FILTER_PREFIX}${encodeURIComponent(
    reasoningEffort.toLowerCase()
  )}`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isRequestEventTimeRange = (value: string): value is RequestEventTimeRange =>
  REQUEST_EVENT_TIME_RANGES.some((candidate) => candidate === value);

const normalizeColumnVisibility = (value: unknown): RequestEventColumnVisibility => {
  const record = isRecord(value) ? value : {};
  const normalized = REQUEST_EVENT_COLUMN_IDS.reduce<RequestEventColumnVisibility>(
    (normalized, columnId) => {
      normalized[columnId] =
        typeof record[columnId] === 'boolean'
          ? (record[columnId] as boolean)
          : DEFAULT_COLUMN_VISIBILITY[columnId];
      return normalized;
    },
    { ...DEFAULT_COLUMN_VISIBILITY }
  );

  const hasStableVisibleColumn = REQUEST_EVENT_COLUMN_IDS.some(
    (columnId) => columnId !== 'latency' && normalized[columnId]
  );
  if (!hasStableVisibleColumn) {
    normalized.timestamp = true;
  }

  return normalized;
};

const needsColumnVisibilityNormalization = (
  stored: unknown,
  normalized: RequestEventColumnVisibility
): boolean => {
  if (!isRecord(stored)) return true;
  const allowedIds = new Set<string>(REQUEST_EVENT_COLUMN_IDS);
  return (
    Object.keys(stored).some((key) => !allowedIds.has(key)) ||
    REQUEST_EVENT_COLUMN_IDS.some((columnId) => stored[columnId] !== normalized[columnId])
  );
};

const getReasoningEffortTone = (
  reasoningEffort: string | null
): RequestEventReasoningEffortTone => {
  if (!reasoningEffort) return 'empty';
  switch (reasoningEffort.trim().toLowerCase()) {
    case 'none':
      return 'none';
    case 'minimal':
      return 'minimal';
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    case 'xhigh':
      return 'xhigh';
    case 'max':
      return 'max';
    case 'ultra':
      return 'ultra';
    default:
      return 'other';
  }
};

const getReasoningEffortClassName = (reasoningEffort: string | null): string => {
  const tone = getReasoningEffortTone(reasoningEffort);
  if (tone === 'empty') {
    return `${styles.requestEventsEffortBadge} ${styles.requestEventsEffortEmpty}`;
  }
  const toneClassName = {
    none: styles.requestEventsEffortNone,
    minimal: styles.requestEventsEffortMinimal,
    low: styles.requestEventsEffortLow,
    medium: styles.requestEventsEffortMedium,
    high: styles.requestEventsEffortHigh,
    xhigh: styles.requestEventsEffortXHigh,
    max: styles.requestEventsEffortMax,
    ultra: styles.requestEventsEffortUltra,
    other: styles.requestEventsEffortOther,
  }[tone];
  return `${styles.requestEventsEffortBadge} ${toneClassName}`;
};

const resolveCacheRate = (inputTokens: number, cacheReadTokens: number): number | null => {
  if (inputTokens <= 0) return null;
  return Math.max(cacheReadTokens / inputTokens, 0);
};

const getCacheRateTone = (
  cacheRate: number | null,
  inputTokens: number,
  cacheReadTokens: number
): RequestEventCacheRateTone => {
  if (cacheReadTokens > 0 && (inputTokens <= 0 || cacheReadTokens > inputTokens)) {
    return 'anomaly';
  }
  if (inputTokens <= 0) return 'unavailable';
  if (cacheRate === null) return 'unavailable';
  if (cacheRate < CACHE_RATE_ABNORMAL_THRESHOLD) return 'low';
  if (cacheRate < CACHE_RATE_NORMAL_THRESHOLD) return 'medium';
  return 'high';
};

const getCacheRateToneClassName = (tone: RequestEventCacheRateTone): string =>
  ({
    unavailable: styles.requestEventsCacheRateUnavailable,
    low: styles.requestEventsCacheRateLow,
    medium: styles.requestEventsCacheRateMedium,
    high: styles.requestEventsCacheRateHigh,
    anomaly: styles.requestEventsCacheRateAnomaly,
  })[tone];

const encodeCsv = (value: string | number): string => {
  const text = String(value ?? '');
  const trimmedLeft = text.replace(/^\s+/, '');
  const safeText = trimmedLeft && /^[=+\-@]/.test(trimmedLeft) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
};

const formatRequestEventCostUsd = (value: number, locale: string): string => {
  if (value === 0) return '$0.00';

  if (value < 0.01) {
    const cents = value * 100;
    if (Number(cents.toFixed(4)) === 0) return '≈0';
    return `${cents.toLocaleString(locale, {
      maximumFractionDigits: 4,
    })}¢`;
  }

  return `$${value.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })}`;
};

const formatReasoningRatioValue = (value: number | null, locale: string, empty = '--'): string => {
  if (value === null || !Number.isFinite(value) || value < 0) return empty;
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value);
};

const getRequestEventCostTone = (
  amount: number | null,
  status: CostEstimateStatus,
  totalTokens: number
): RequestEventCostTone => {
  if (status !== 'priced' || amount === null) return 'unavailable';
  if (amount === 0) return totalTokens > 0 ? 'free' : 'inactive';
  if (amount < 0.01) return 'micro';
  if (amount < 0.05) return 'low';
  if (amount < 0.1) return 'medium';
  if (amount < 0.2) return 'elevated';
  if (amount < 0.5) return 'high';
  return 'critical';
};

export function RequestEventsDetailsCard({
  workspace = false,
  usage,
  loading: parentLoading,
  querySession = null,
  initialAnalyticsFilters = null,
  initialResultFailed = false,
  initialCacheReadState,
  initialCacheWriteState,
  onAnalyze,
  restoreCacheView,
  pageTimeRange,
  pageTimeRangeCustom = null,
  referenceNowMs,
  priceProfile,
  requestApiKeys,
  geminiKeys,
  claudeConfigs,
  codexConfigs,
  vertexConfigs,
  openaiProviders,
}: RequestEventsDetailsCardProps) {
  const { t, i18n } = useTranslation();
  const useNumericFilterSheet = useMediaQuery('(max-width: 768px)');
  const mobileWorkspace = workspace && useNumericFilterSheet;
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const emptyValue = workspace ? '—' : '-';
  const [analysis, setAnalysis] = useState<'performance' | 'compression' | null>(null);
  const displayDuration = workspace ? eventDuration : formatDurationMs;
  const displaySpeed = workspace
    ? (value: number | null) => (value === null || !Number.isFinite(value) ? '—' : value.toFixed(2))
    : formatPerSecondValue;
  const moreFiltersId = useId();
  const eventKeys = workspace ? 'usage_stats.event_display.' : 'usage_stats.';
  const latencyHint = t(eventKeys + 'latency_unit_hint', {
    field: LATENCY_SOURCE_FIELD,
    unit: t('usage_stats.duration_unit_ms'),
  });
  const ttfbHint = t(eventKeys + 'request_events_ttfb_hint', {
    field: TTFB_SOURCE_FIELD,
    unit: t('usage_stats.duration_unit_ms'),
  });
  const firstContentHint = t(eventKeys + 'request_events_first_content_hint');
  const ttftHint = t(eventKeys + 'request_events_ttft_hint');
  const ttfaHint = t(eventKeys + 'request_events_ttfa_hint');
  const visibleAverageTpsHint = t(eventKeys + 'request_events_visible_average_tps_hint');
  const reasoningRatioHint = t(eventKeys + 'request_events_reasoning_ratio_hint');
  const outputTpsHint = t(eventKeys + 'request_events_output_tps_hint');
  const averageTpsHint = t(eventKeys + 'request_events_average_tps_hint');
  const nonCacheReadInputHint = t('usage_stats.request_events_non_cache_read_input_tokens_hint');
  const displayedOutputHint = t('usage_stats.request_events_output_tokens_hint');
  const requestKeyColumnHint = t('usage_stats.request_events_request_key_hint');
  const cacheRateFormatter = useMemo(
    () =>
      new Intl.NumberFormat(i18n.language, {
        style: 'percent',
        maximumFractionDigits: 1,
      }),
    [i18n.language]
  );
  const numericBoundFormatter = useMemo(
    () =>
      new Intl.NumberFormat(i18n.language, {
        maximumFractionDigits: 20,
      }),
    [i18n.language]
  );

  // 筛选状态在空结果响应触发的运行区重建后仍需存活，否则用户会看到筛选被
  // 静默清空、"筛选只剩当前页数据"的假象；与页面级 range 的 draft 保留策略一致。
  const loadPersistedFilters = (): Record<string, string> => {
    if (restoreCacheView) return { ...restoreCacheView.filters };
    if (initialAnalyticsFilters) return {
      model: initialAnalyticsFilters.model ?? ALL_FILTER,
      source: initialAnalyticsFilters.source?.value ?? ALL_FILTER,
      serviceTier:
        initialAnalyticsFilters.tier ? SERVICE_TIER_FILTER_VALUES[initialAnalyticsFilters.tier] : ALL_FILTER,
      reasoningEffort: initialAnalyticsFilters.effortDefault
        ? DEFAULT_EFFORT_FILTER
        : initialAnalyticsFilters.effort === undefined
          ? ALL_FILTER
          : getReasoningEffortFilterValue(normalizeReasoningEffort(initialAnalyticsFilters.effort)),
      ...(initialResultFailed ? { result: RESULT_FAILED_FILTER } : {}),
    };
    const { serviceTierV2, ...filters } = readStoredEventFilters();
    if (filters.serviceTier === undefined && serviceTierV2 === SERVICE_TIER_FILTER_VALUES.ultrafast) {
      filters.serviceTier = serviceTierV2;
    }
    if (initialResultFailed) filters.result = RESULT_FAILED_FILTER;
    return filters;
  };
  useEffect(() => {
    const stored = readStoredEventFilters();
    if (stored.serviceTier === SERVICE_TIER_FILTER_VALUES.ultrafast) saveStoredEventFilters(stored);
  }, []);
  // 惰性初始化：useRef 的参数每次渲染都会求值，直接传入会在时钟 tick 等
  // 重渲染里反复读 sessionStorage。
  const persistedFiltersRef = useRef<Record<string, string> | null>(null);
  if (persistedFiltersRef.current === null) persistedFiltersRef.current = loadPersistedFilters();
  const persistedFilters = persistedFiltersRef;
  const persistFilter = (name: string, value: string) => {
    persistedFilters.current = { ...persistedFilters.current, [name]: value };
    if (initialAnalyticsFilters) return;
    saveStoredEventFilters(persistedFilters.current);
  };
  const persisted = persistedFiltersRef.current ?? {};
  const [modelFilter, setModelFilter] = useState(persisted.model ?? ALL_FILTER);
  const [requestKeyFilter, setRequestKeyFilter] = useState(persisted.requestKey ?? ALL_FILTER);
  const [sourceFilter, setSourceFilter] = useState(persisted.source ?? ALL_FILTER);
  const [authIndexFilter, setAuthIndexFilter] = useState(persisted.authIndex ?? ALL_FILTER);
  const [serviceTierFilter, setServiceTierFilter] = useState(
    persisted.serviceTier ?? ALL_FILTER
  );
  const [reasoningEffortFilter, setReasoningEffortFilter] = useState(
    persisted.reasoningEffort ?? ALL_FILTER
  );
  const [resultFilter, setResultFilter] = useState(persisted.result ?? ALL_FILTER);
  const [timeRangeFilter, setTimeRangeFilterBase] = useState<RequestEventTimeRange>(
    !workspace && isRequestEventTimeRange(persisted.timeRange) ? persisted.timeRange : 'page'
  );
  const setTimeRangeFilter = (value: RequestEventTimeRange) => {
    setTimeRangeFilterBase(value);
    persistFilter('timeRange', value);
  };
  const [timeRangeClockMs, setTimeRangeClockMs] = useState(0);
  const supportsExecution = !querySession || querySession.execution_version === 1;
  const [executionFilter, setExecutionFilter] = useState<ExecutionFilter>(restoreCacheView?.execution ?? {});
  const [cacheFilter, setCacheFilter] = useState(persisted.cache ?? ALL_FILTER);
  const supportsRequestedUltrafast = !querySession || querySession.service_tier_version === 2;
  const reportProfile = useMemo(() => preparePriceProfile(priceProfile), [priceProfile]);
  const unavailableTier = !supportsRequestedUltrafast && serviceTierFilter === SERVICE_TIER_FILTER_VALUES.ultrafast;
  const supportsReasoning = !querySession || querySession.reasoning_observation_version === 1;
  const unavailableDefault = !supportsReasoning && reasoningEffortFilter === DEFAULT_EFFORT_FILTER;
  const supportsRelayQuery = querySession?.upstream_target_version === 1;
  const unavailableRelay = Boolean(querySession) && !supportsRelayQuery &&
    executionFilter.upstream_transport === 'websocket_relay';
  const unavailableFilter = unavailableTier || unavailableDefault || unavailableRelay;
  const supportsCacheStates = !querySession || querySession.cache_observation_version === 1;
  const [cacheReadState, setCacheReadState] = useState((restoreCacheView ? persisted.cacheReadState : initialCacheReadState) ?? persisted.cacheReadState);
  const [cacheWriteState, setCacheWriteState] = useState((restoreCacheView ? persisted.cacheWriteState : initialCacheWriteState) ?? persisted.cacheWriteState);
  const applyCacheState = (field: 'read' | 'write', state: string) => {
    const update = field === 'read' ? setCacheReadState : setCacheWriteState;
    update(state);
    persistFilter(field === 'read' ? 'cacheReadState' : 'cacheWriteState', state);
  };
  const [numericMetricFilter, setNumericMetricFilter] = useState(
    isRequestEventNumericMetricId(persisted.numericMetric) ? persisted.numericMetric : ALL_FILTER
  );
  const [numericMinimumFilter, setNumericMinimumFilter] = useState(persisted.numericMinimum ?? '');
  const [numericMaximumFilter, setNumericMaximumFilter] = useState(persisted.numericMaximum ?? '');
  // 各筛选 setter 统一持久化；载荷是枚举值或原始值，不含任何敏感数据。
  const setModelFilterPersisted = (value: string) => {
    setModelFilter(value);
    persistFilter('model', value);
  };
  // request key 的提交函数在选项构建之后定义（commitRequestKeyFilter），
  // 以便同时持久化解析出的 api 字符串与展示标签。
  const setSourceFilterPersisted = (value: string) => {
    setSourceFilter(value);
    persistFilter('source', value);
  };
  const setAuthIndexFilterPersisted = (value: string) => {
    setAuthIndexFilter(value);
    persistFilter('authIndex', value);
  };
  const setServiceTierFilterPersisted = (value: string) => {
    setServiceTierFilter(value);
    persistFilter('serviceTier', value);
  };
  const setReasoningEffortFilterPersisted = (value: string) => {
    setReasoningEffortFilter(value);
    persistFilter('reasoningEffort', value);
  };
  const setResultFilterPersisted = (value: string) => {
    setResultFilter(value);
    persistFilter('result', value);
  };
  const setCacheFilterPersisted = (value: string) => {
    setCacheFilter(value);
    persistFilter('cache', value);
  };
  // 记住"值→展示标签"，窗口收窄导致选项消失时保持触发器文本可读。
  // 上次会话持久化的标签作为初始种子，新挂载在 options 未就绪时也能显示可读文本。
  const requestKeyLabelSeed = useRef(
    new Map<string, string>(
      persisted.requestKeyLabel && persisted.requestKey !== ALL_FILTER
        ? [[persisted.requestKey, persisted.requestKeyLabel]]
        : []
    )
  );
  const requestKeyLabelMemory = useRef(new Map<string, string>());
  const sourceLabelMemory = useRef(new Map<string, string>());
  const [numericFilterOpen, setNumericFilterOpen] = useState(false);
  const [numericFilterPresentation, setNumericFilterPresentation] = useState<
    'popover' | 'sheet' | null
  >(null);
  const [numericFilterPopoverStyle, setNumericFilterPopoverStyle] = useState<CSSProperties | null>(
    null
  );
  const [draftNumericMetricFilter, setDraftNumericMetricFilter] =
    useState<RequestEventNumericMetricId>('totalTokens');
  const [draftNumericMinimumFilter, setDraftNumericMinimumFilter] = useState('');
  const [draftNumericMaximumFilter, setDraftNumericMaximumFilter] = useState('');
  const [authFileMap, setAuthFileMap] = useState<Map<string, CredentialInfo>>(new Map());
  const [requestLogDownloads, setRequestLogDownloads] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [columnSettingsOpen, setColumnSettingsOpen] = useState(false);
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(() => new Set(restoreCacheView ? [restoreCacheView.selectedRowId] : []));
  const toggleExpandedRow = (rowId: string) => {
    setExpandedRows((current) => {
      const next = new Set(current);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };
  const [activeHeaderTooltip, setActiveHeaderTooltip] =
    useState<RequestEventHeaderTooltipState | null>(null);
  const [storedColumnVisibility, setStoredColumnVisibility] = useLocalStorage<unknown>(
    COLUMN_VISIBILITY_STORAGE_KEY,
    DEFAULT_COLUMN_VISIBILITY
  );
  const customColumnVisibility = useMemo(
    () => normalizeColumnVisibility(storedColumnVisibility),
    [storedColumnVisibility]
  );
  const [cachePreset, setCachePreset] = useState(restoreCacheView?.cachePreset ?? Boolean(initialCacheReadState || initialCacheWriteState));
  const [cachePresetOverrides, setCachePresetOverrides] = useState<Partial<RequestEventColumnVisibility>>({});
  // 切换预设时保留自定义列，只有手动勾选列时才更新原配置。
  const [savedView, setSavedView] = useLocalStorage<WorkspaceView | null>(
    'cli-proxy-usage-event-workspace-view',
    null
  );
  const hasCustomColumns = REQUEST_EVENT_COLUMN_IDS.some(
    (id) => customColumnVisibility[id] !== DEFAULT_COLUMN_VISIBILITY[id]
  );
  const view =
    typeof savedView === 'string' &&
    (savedView === 'custom' || Object.prototype.hasOwnProperty.call(WORKSPACE_VIEWS, savedView))
      ? savedView
      : hasCustomColumns
        ? 'custom'
        : 'regular';
  const baseColumns = workspace && view !== 'custom' ? WORKSPACE_VIEWS[view] : customColumnVisibility;
  const columnVisibility = cachePreset
    ? { ...CACHE_COLUMN_VISIBILITY, ...cachePresetOverrides }
    : baseColumns;
  // 视图模式从当前列配置推导：与紧凑预设完全一致即视为紧凑视图，
  // 其余（默认或自定义）都是完整视图，避免第二份可能漂移的状态。
  const compactView =
    REQUEST_EVENT_COLUMN_IDS.every((columnId) =>
      columnId === 'requestLog'
        ? !customColumnVisibility[columnId]
        : customColumnVisibility[columnId] === COMPACT_COLUMN_VISIBILITY[columnId]
    );
  const applyCompactView = (compact: boolean) => {
    setCachePreset(false);
    setCachePresetOverrides({});
    if (compact) {
      // 备份当前自定义配置，切回完整视图时恢复。
      try {
        optionalLocalStorage.setItem(
          COLUMN_VISIBILITY_CUSTOM_BACKUP_KEY,
          JSON.stringify(customColumnVisibility)
        );
      } catch {
        /* 存储不可用时仅在内存中切换。 */
      }
      setStoredColumnVisibility(COMPACT_COLUMN_VISIBILITY);
    } else {
      let restored: RequestEventColumnVisibility | null = null;
      try {
        const raw = optionalLocalStorage.getItem(COLUMN_VISIBILITY_CUSTOM_BACKUP_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          restored = normalizeColumnVisibility(parsed);
        }
      } catch {
        /* 损坏的备份退回默认列。 */
      }
      setStoredColumnVisibility(restored ?? DEFAULT_COLUMN_VISIBILITY);
    }
  };
  const columnSettingsId = useId();
  const headerTooltipId = useId();
  const numericFilterId = useId();
  const numericMetricSelectId = useId();
  const numericFilterErrorId = useId();
  const columnSettingsRef = useRef<HTMLDivElement | null>(null);
  const columnSettingsPanelRef = useRef<HTMLDivElement | null>(null);
  const numericFilterRef = useRef<HTMLDivElement | null>(null);
  const numericFilterPanelRef = useRef<HTMLDivElement | null>(null);
  const numericFilterPopoverRafRef = useRef<number | null>(null);

  const showHeaderTooltip = (key: string, text: string, anchorEl: HTMLTableCellElement) => {
    setActiveHeaderTooltip(buildRequestEventHeaderTooltipState(key, text, anchorEl));
  };

  const hideHeaderTooltip = (key: string) => {
    setActiveHeaderTooltip((current) => (current?.key === key ? null : current));
  };

  const getHeaderTooltipProps = (
    key: string,
    text: string
  ): ThHTMLAttributes<HTMLTableCellElement> => ({
    tabIndex: 0,
    'aria-label': text,
    'aria-describedby': activeHeaderTooltip?.key === key ? headerTooltipId : undefined,
    onMouseEnter: (event) => showHeaderTooltip(key, text, event.currentTarget),
    onMouseLeave: (event) => {
      if (document.activeElement !== event.currentTarget) hideHeaderTooltip(key);
    },
    onFocus: (event) => showHeaderTooltip(key, text, event.currentTarget),
    onBlur: () => hideHeaderTooltip(key),
  });

  useEffect(() => {
    if (!activeHeaderTooltip) return;

    const updatePosition = () => {
      setActiveHeaderTooltip((current) => {
        if (!current || !document.body.contains(current.anchorEl)) return null;
        return buildRequestEventHeaderTooltipState(current.key, current.text, current.anchorEl);
      });
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [activeHeaderTooltip]);

  useEffect(() => {
    try {
      const currentValue = optionalLocalStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY);
      let shouldPersistCurrent = currentValue === null;
      if (currentValue !== null) {
        try {
          const parsedCurrent = JSON.parse(currentValue) as unknown;
          shouldPersistCurrent = needsColumnVisibilityNormalization(
            parsedCurrent,
            customColumnVisibility
          );
        } catch {
          shouldPersistCurrent = true;
        }
      }
      const shouldNormalizeState = needsColumnVisibilityNormalization(
        storedColumnVisibility,
        customColumnVisibility
      );
      if (shouldPersistCurrent || shouldNormalizeState) {
        const canonicalValue = JSON.stringify(customColumnVisibility);
        optionalLocalStorage.setItem(COLUMN_VISIBILITY_STORAGE_KEY, canonicalValue);
        if (optionalLocalStorage.getItem(COLUMN_VISIBILITY_STORAGE_KEY) !== canonicalValue) {
          return;
        }
        setStoredColumnVisibility(customColumnVisibility);
      }

      // v1/v2 were development-era defaults. v3 starts from the formal
      // caller-key-visible, Source/Auth-hidden, and eight-Token-visible default set.
      LEGACY_COLUMN_VISIBILITY_STORAGE_KEYS.forEach((key) => {
        optionalLocalStorage.removeItem(key);
      });
    } catch {
      // Preserve legacy keys when the canonical v3 value cannot be written and verified.
    }
  }, [customColumnVisibility, setStoredColumnVisibility, storedColumnVisibility]);

  useEffect(() => {
    if (!columnSettingsOpen) return;

    columnSettingsPanelRef.current
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')
      ?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      if (!columnSettingsRef.current?.contains(event.target as Node)) {
        setColumnSettingsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setColumnSettingsOpen(false);
      columnSettingsRef.current
        ?.querySelector<HTMLButtonElement>('[data-column-settings-trigger]')
        ?.focus();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [columnSettingsOpen]);

  useEffect(() => {
    if (!numericFilterOpen || numericFilterPresentation !== 'popover') return;

    numericFilterPanelRef.current?.querySelector<HTMLInputElement>('input')?.focus();
    const updatePopoverPosition = () => {
      const trigger = numericFilterRef.current?.querySelector<HTMLElement>(
        '[data-numeric-filter-trigger]'
      );
      if (!trigger) return;
      const nextStyle = resolveNumericFilterPopoverStyle(trigger);
      setNumericFilterPopoverStyle((currentStyle) =>
        numericFilterPopoverStylesEqual(currentStyle, nextStyle) ? currentStyle : nextStyle
      );
    };
    const schedulePopoverPositionUpdate = () => {
      if (numericFilterPopoverRafRef.current !== null) return;
      numericFilterPopoverRafRef.current = window.requestAnimationFrame(() => {
        numericFilterPopoverRafRef.current = null;
        updatePopoverPosition();
      });
    };
    updatePopoverPosition();

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const metricListbox = document.getElementById(`${numericMetricSelectId}-listbox`);
      if (numericFilterRef.current?.contains(target) || metricListbox?.contains(target)) return;
      setNumericFilterOpen(false);
      setNumericFilterPresentation(null);
    };
    const handleScroll = (event: Event) => {
      const target = event.target;
      const metricListbox = document.getElementById(`${numericMetricSelectId}-listbox`);
      if (
        target instanceof Node &&
        (numericFilterPanelRef.current?.contains(target) || metricListbox?.contains(target))
      ) {
        return;
      }
      schedulePopoverPositionUpdate();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setNumericFilterOpen(false);
      setNumericFilterPresentation(null);
      numericFilterRef.current
        ?.querySelector<HTMLButtonElement>('[data-numeric-filter-trigger]')
        ?.focus();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', schedulePopoverPositionUpdate);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', schedulePopoverPositionUpdate);
      window.removeEventListener('scroll', handleScroll, true);
      if (numericFilterPopoverRafRef.current !== null) {
        window.cancelAnimationFrame(numericFilterPopoverRafRef.current);
        numericFilterPopoverRafRef.current = null;
      }
    };
  }, [numericFilterOpen, numericFilterPresentation, numericMetricSelectId]);

  useEffect(() => {
    if (!numericFilterOpen || numericFilterPresentation === null) return;
    const expectedPresentation = useNumericFilterSheet ? 'sheet' : 'popover';
    if (numericFilterPresentation === expectedPresentation) return;

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setNumericFilterOpen(false);
      setNumericFilterPresentation(null);
      numericFilterRef.current
        ?.querySelector<HTMLButtonElement>('[data-numeric-filter-trigger]')
        ?.focus();
    });
    return () => {
      cancelled = true;
    };
  }, [numericFilterOpen, numericFilterPresentation, useNumericFilterSheet]);

  useEffect(() => {
    let cancelled = false;
    authFilesApi
      .list()
      .then((res) => {
        if (cancelled) return;
        const files = Array.isArray(res) ? res : (res as { files?: AuthFileItem[] })?.files;
        if (!Array.isArray(files)) return;
        const map = new Map<string, CredentialInfo>();
        files.forEach((file) => {
          const key = normalizeAuthIndex(file['auth_index'] ?? file.authIndex);
          if (!key) return;
          map.set(key, {
            name: file.name || key,
            type: (file.type || file.provider || '').toString(),
          });
        });
        setAuthFileMap(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const sourceInfoMap = useMemo(
    () =>
      buildSourceInfoMap({
        geminiApiKeys: geminiKeys,
        claudeApiKeys: claudeConfigs,
        codexApiKeys: codexConfigs,
        vertexApiKeys: vertexConfigs,
        openaiCompatibility: openaiProviders,
      }),
    [claudeConfigs, codexConfigs, geminiKeys, openaiProviders, vertexConfigs]
  );

  const queryWindow = useMemo(() => {
    const selection = isRequestEventTimeRange(timeRangeFilter) ? timeRangeFilter : 'page';
    if (selection === 'all' || selection === 'page' && pageTimeRange === 'all') return null;
    if (selection === 'page' && pageTimeRange === 'custom') return pageTimeRangeCustom;
    const now = selection === 'page' ? referenceNowMs : Math.max(referenceNowMs, timeRangeClockMs);
    const preset = selection === 'page' ? pageTimeRange : selection;
    const duration = preset in PAGE_TIME_RANGE_MS ? PAGE_TIME_RANGE_MS[preset as UsagePresetTimeRange] : 0;
    return now > 0 && duration > 0 ? { startMs: now - duration, endMs: now } : null;
  }, [timeRangeFilter, pageTimeRange, pageTimeRangeCustom, referenceNowMs, timeRangeClockMs]);
  const remote = useUsageQueryDetails(unavailableFilter ? null : querySession, queryWindow ? { from_ms: queryWindow.startMs, to_ms: queryWindow.endMs } : {}, (options) => {
    const filter: UsageQueryFilter = supportsExecution ? { ...executionFilter } : {};
    // 筛选是用户意图：窗口收窄后 options 可能不再包含已选值（该窗口内无流量）。
    // 此时仍然下推，由服务端返回真实的 0 条；丢掉条件会造成"筛选失效、
    // 只剩当前页数据"的假象。
    if (modelFilter !== ALL_FILTER) filter.model = modelFilter;
    if (requestKeyFilter !== ALL_FILTER) {
      const index = Number(requestKeyFilter.replace('request-identity-', ''));
      if (Number.isInteger(index)) {
        // options 未就绪或该下标已不在当前窗口时，优先用上次会话解析出的
        // api 字符串下推；两者都没有才退回占位符，保证条件不被丢弃。
        const persistedNow = persistedFilters.current;
        const rememberedApi =
          persistedNow !== null && persistedNow.requestKey === requestKeyFilter
            ? persistedNow.requestKeyValue
            : '';
        filter.api = options?.apis[index] ?? (rememberedApi || `__unresolved-${requestKeyFilter}`);
      }
    }
    if (sourceFilter !== ALL_FILTER && sourceFilter === initialAnalyticsFilters?.source?.value) {
      if (!options) return null;
      const selection = analyticsQueryFilter({ source: initialAnalyticsFilters.source }, options);
      if (selection.empty) return null;
      filter.identities = selection.filter.identities;
    } else if (sourceFilter !== ALL_FILTER) {
      const identities = options?.identities.filter((id) => {
        const source = normalizeUsageSourceId(id.source);
        const info = resolveSourceDisplay(source, id.auth_index, sourceInfoMap, authFileMap);
        return (info.identityKey ?? `source:${source || info.displayName}`) === sourceFilter;
      });
      if (identities?.length) {
        filter.identities = identities;
      } else {
        // 窗口收窄后该来源在此窗口没有流量；按 identityKey 前缀反解出原始值
        // 继续下推，让服务端返回真实的 0 条，而不是丢掉来源条件。
        if (sourceFilter.startsWith('auth:')) {
          filter.identities = [{ source: '', auth_index: sourceFilter.slice(5) }];
        } else if (sourceFilter.startsWith('source:')) {
          filter.identities = [{ source: sourceFilter.slice(7), auth_index: '' }];
        }
      }
    }
    if (authIndexFilter !== ALL_FILTER) filter.auth_index = authIndexFilter === '-' ? '' : authIndexFilter;
    if (serviceTierFilter !== ALL_FILTER) {
      const flow = SERVICE_TIER_FLOWS.find((item) => SERVICE_TIER_FILTER_VALUES[item] === serviceTierFilter);
      if (!flow) return null;
      filter.tier_flow = flow;
    }
    if (reasoningEffortFilter === DEFAULT_EFFORT_FILTER) {
      filter.effort_default = true;
    } else if (reasoningEffortFilter === REASONING_EFFORT_LEGACY_UNKNOWN_FILTER) {
      filter.effort = '';
      if (supportsReasoning) filter.effort_default = false;
    } else if (reasoningEffortFilter !== ALL_FILTER) {
      filter.effort = decodeURIComponent(reasoningEffortFilter.slice(REASONING_EFFORT_RAW_FILTER_PREFIX.length));
    }
    if (resultFilter !== ALL_FILTER) filter.failed = resultFilter === RESULT_FAILED_FILTER;
    if (cacheFilter !== ALL_FILTER) filter.cached = cacheFilter === CACHE_PRESENT_FILTER;
    if (supportsCacheStates) {
      if (isCacheValueState(cacheReadState)) filter.cache_read_state = cacheReadState;
      if (isCacheValueState(cacheWriteState)) filter.cache_write_state = cacheWriteState;
    }
    if (isRequestEventNumericMetricId(numericMetricFilter)) {
      filter.metric = numericMetricFilter;
      const min = parseNumericFilterBound(numericMinimumFilter), max = parseNumericFilterBound(numericMaximumFilter);
      if (min !== null) filter.minimum = min;
      if (max !== null) filter.maximum = max;
    }
    return filter;
  }, restoreCacheView?.navigation);
  const loading = parentLoading || remote.loading;
  const remoteSources = useMemo(() => {
    const entries = (remote.options?.identities ?? []).map((id) => {
      const source = normalizeUsageSourceId(id.source);
      const info = resolveSourceDisplay(source, id.auth_index, sourceInfoMap, authFileMap);
      return { value: info.identityKey ?? `source:${source || info.displayName}`, label: info.displayName, auth: id.auth_index, raw: source, type: info.type };
    });
    const labels = new Map<string, Set<string>>();
    for (const e of entries) { const set = labels.get(e.label) ?? new Set<string>(); set.add(e.value); labels.set(e.label, set); }
    return Array.from(new Map(entries.map((e) => [e.value, { value: e.value, label: (labels.get(e.label)?.size ?? 0) > 1 ? `${e.label} · ${e.auth || (e.raw !== e.label ? e.raw : '') || e.type || e.value}` : e.label }])).values());
  }, [remote.options, sourceInfoMap, authFileMap]);
  const remoteSourceLabels = useMemo(() => new Map(remoteSources.map((source) => [source.value, source.label])), [remoteSources]);
  const buildRows = useCallback((details: UsageDetail[]): RequestEventRow[] => {
    const configuredKeyIndexes = new Map<string, number>();
    requestApiKeys.forEach((key, index) => {
      const trimmed = String(key || '').trim();
      if (trimmed && !configuredKeyIndexes.has(trimmed)) {
        configuredKeyIndexes.set(trimmed, index + 1);
      }
    });
    const requestIdentityTokens = new Map<string, string>((querySession ? remote.options?.apis ?? [] : []).map((api, index) => [api || '__unknown__', `request-identity-${index}`]));

    const resolveRequestIdentityUncached = (value: unknown) => {
      const apiBucket = String(value ?? '').trim();
      const identityKey = apiBucket || '__unknown__';
      let requestIdentityToken = requestIdentityTokens.get(identityKey);
      if (!requestIdentityToken) {
        requestIdentityToken = `request-identity-${requestIdentityTokens.size}`;
        requestIdentityTokens.set(identityKey, requestIdentityToken);
      }

      const configuredIndex = configuredKeyIndexes.get(apiBucket);
      if (configuredIndex !== undefined) {
        const requestKeyHint = maskRequestKey(apiBucket);
        return {
          requestIdentityToken,
          requestIdentityType: 'configured-key' as const,
          requestIdentityLabel: t('usage_stats.request_events_request_key_configured', {
            index: configuredIndex,
            key: requestKeyHint,
          }),
          requestKeyHint,
          requestKeyConfigIndex: configuredIndex,
        };
      }

      if (REQUEST_IDENTITY_ENDPOINT_REGEX.test(apiBucket)) {
        return {
          requestIdentityToken,
          requestIdentityType: 'endpoint' as const,
          requestIdentityLabel: t('usage_stats.request_events_request_identity_endpoint', {
            value: apiBucket,
          }),
          requestKeyHint: apiBucket,
          requestKeyConfigIndex: null,
        };
      }

      if (!apiBucket || apiBucket.toLowerCase() === 'unknown') {
        return {
          requestIdentityToken,
          requestIdentityType: 'unknown' as const,
          requestIdentityLabel: t('usage_stats.request_events_request_identity_unknown'),
          requestKeyHint: '',
          requestKeyConfigIndex: null,
        };
      }

      const requestKeyHint = maskRequestKey(apiBucket);
      return {
        requestIdentityToken,
        requestIdentityType: 'caller' as const,
        requestIdentityLabel: t('usage_stats.request_events_request_identity_caller', {
          value: requestKeyHint,
        }),
        requestKeyHint,
        requestKeyConfigIndex: null,
      };
    };

    const identityCache = new Map<string, ReturnType<typeof resolveRequestIdentityUncached>>();
    const resolveRequestIdentity = (value: unknown) => {
      const key = String(value ?? '').trim();
      const cached = identityCache.get(key);
      if (cached) return cached;
      const resolved = resolveRequestIdentityUncached(value);
      identityCache.set(key, resolved);
      return resolved;
    };
    const tierLabels = { ultrafast: t('usage_stats.request_events_tier_ultrafast'), fast: t('usage_stats.request_events_tier_fast'), std: t('usage_stats.request_events_tier_standard') };
    const legacyEffortLabel = t('usage_stats.request_events_effort_legacy_unknown');
    const defaultEffortLabel = t('usage_stats.request_events_effort_default');
    const missingTokensLabel = t('usage_stats.request_events_reasoning_absent');
    const invalidTokensLabel = t('usage_stats.request_events_reasoning_invalid');
    const sourceCache = new Map<string, ReturnType<typeof resolveSourceDisplay>>();
    const baseRows = details.map((detail, index) => {
      const timestamp = detail.timestamp;
      const timestampMs =
        typeof detail.__timestampMs === 'number' && detail.__timestampMs > 0
          ? detail.__timestampMs
          : parseTimestampMs(timestamp);
      const sourceRaw = String(detail.source ?? '').trim();
      const authIndexRaw = detail.auth_index as unknown;
      const authIndex =
        authIndexRaw === null || authIndexRaw === undefined || authIndexRaw === ''
          ? '-'
          : String(authIndexRaw);
      const sourceCacheKey = JSON.stringify([sourceRaw, authIndexRaw]);
      const sourceInfo = sourceCache.get(sourceCacheKey) ?? resolveSourceDisplay(sourceRaw, authIndexRaw, sourceInfoMap, authFileMap);
      sourceCache.set(sourceCacheKey, sourceInfo);
      const source = sourceInfo.displayName;
      const sourceKey = sourceInfo.identityKey ?? `source:${sourceRaw || source}`;
      const sourceType = sourceInfo.type;
      const model = String(detail.__modelName ?? '').trim() || '-';
      const upstreamModel =
        typeof detail.upstream_model === 'string' ? detail.upstream_model.trim() || null : null;
      const requestIdentity = resolveRequestIdentity(detail.__apiBucket);
      const serviceTier = detail.service_tier ?? null;
      const requestServiceTier = detail.request_service_tier ?? null;
      const outboundServiceTier = detail.outbound_service_tier ?? null;
      const responseServiceTier = detail.response_service_tier ?? null;
      const effectiveServiceTier = detail.effective_service_tier ?? null;
      const resolvedServiceTier = resolveServiceTier({
        serviceTier,
        requestServiceTier,
        outboundServiceTier,
        responseServiceTier,
        effectiveServiceTier,
      }, supportsRequestedUltrafast);
      const serviceTierFilterValue =
        SERVICE_TIER_FILTER_VALUES[serviceTierFlow(resolvedServiceTier)];
      const getServiceTierLabel = (tier: DisplayServiceTier) => tierLabels[tier];
      const serviceTierLabel = getServiceTierLabel(resolvedServiceTier.tier);
      const responseCyberProgram = normalizeResponseCyberProgram(detail.response_cyber_program);
      const cyberProgramLabel = t(`usage_stats.cyber_program_${responseCyberProgram ?? 'missing'}`);
      const executionLabel = responseCyberProgram === 'daybreak_blue'
        ? t(`usage_stats.execution_blue_${resolvedServiceTier.tier}`)
        : serviceTierLabel + (responseCyberProgram === 'standard' ? '' : ' ?');
      const requestDisplayServiceTier = classifyServiceTier(resolvedServiceTier.rawRequest, supportsRequestedUltrafast);
      const requestServiceTierLabel = requestDisplayServiceTier
        ? getServiceTierLabel(requestDisplayServiceTier)
        : null;
      const describeServiceTierValue = (raw: string | null) => {
        if (!raw) return t('usage_stats.request_events_tier_value_missing');
        const tier = classifyServiceTier(raw);
        if (!tier) {
          return t('usage_stats.request_events_tier_value_unknown', { raw });
        }
        return t('usage_stats.request_events_tier_value_known', {
          tier: getServiceTierLabel(tier),
          raw,
        });
      };
      const evidenceLabel = () => t(
        `usage_stats.request_events_tier_evidence_${resolvedServiceTier.evidence}`
      );
      const serviceTierTitle = () => [
        t('usage_stats.request_events_tier_chain_client', {
          value: describeServiceTierValue(resolvedServiceTier.rawRequest),
        }),
        t('usage_stats.request_events_tier_chain_outbound', {
          value: describeServiceTierValue(resolvedServiceTier.rawOutbound),
        }),
        t('usage_stats.request_events_tier_chain_response', {
          value: describeServiceTierValue(resolvedServiceTier.rawResponse),
        }),
        t('usage_stats.request_events_tier_chain_effective', {
          value: describeServiceTierValue(resolvedServiceTier.rawEffective),
        }),
        t('usage_stats.request_events_tier_chain_resolved', {
          tier: serviceTierLabel,
          evidence: evidenceLabel(),
        }),
        t('usage_stats.cyber_program_response', { value: cyberProgramLabel }),
      ].join('\n');
      const reasoningEffort = normalizeReasoningEffort(detail.reasoning_effort);
      const reasoningObservation = readReasoningObservation(
        detail.reasoning_observation, reasoningEffort, detail.tokens?.reasoning_tokens
      );
      const isDefault = reasoningObservation?.effort === 'absent';
      const reasoningEffortFilterValue = isDefault
        ? DEFAULT_EFFORT_FILTER
        : getReasoningEffortFilterValue(reasoningEffort);
      const reasoningEffortLabel = reasoningEffort ?? (isDefault ? defaultEffortLabel : legacyEffortLabel);
      const inputTokens = Math.max(toNumber(detail.tokens?.input_tokens), 0);
      const outputTokens = Math.max(toNumber(detail.tokens?.output_tokens), 0);
      const reasoningTokens = observedReasoningTokens(detail.tokens?.reasoning_tokens, reasoningObservation);
      const reasoningTokensLabel = reasoningTokens?.toLocaleString() ?? (
        reasoningObservation?.tokens === 'absent' ? missingTokensLabel :
        reasoningObservation?.tokens === 'invalid' ? invalidTokensLabel : legacyEffortLabel
      );
      const { cacheReadTokens, cacheWriteTokens } = getUsageCacheTokenCounts(detail.tokens);
      const nonCacheReadInputTokens = getUsageNonCacheReadInputTokenCount(detail.tokens);
      const performanceTokens = resolvePerformanceTokens(detail.tokens, detail.token_breakdown);
      const performanceOutputTokens = performanceTokens.outputTokens;
      const performanceReasoningTokens = reasoningTokens === null ? null : performanceTokens.reasoningTokens;
      const displayedOutputTokens = reasoningTokens === null ? null : performanceTokens.nonReasoningTokens;
      const cacheEvidence = readCacheObservation(detail.cache_observation);
      const observedRead = cacheEvidence?.read.value;
      const cacheRate = !cacheEvidence
        ? resolveCacheRate(inputTokens, cacheReadTokens)
        : observedRead !== undefined && observedRead <= inputTokens
          ? resolveCacheRate(inputTokens, observedRead)
          : null;
      const totalTokens = Math.max(
        toNumber(detail.tokens?.total_tokens),
        extractTotalTokens(detail)
      );
      const latencyMs = extractLatencyMs(detail);
      const ttfbMs = extractTTFBMs(detail);
      const timingVersion = extractTimingVersion(detail);
      const ttftMs = normalizeSemanticTimingMs(extractTTFTMs(detail), latencyMs, ttfbMs);
      const ttfaMs = normalizeSemanticTimingMs(extractTTFAMs(detail), latencyMs, ttfbMs);
      const firstContentMs = calculateFirstContentMs(ttftMs, ttfaMs);
      const outputTiming = detail.output_timing;
      const decodeDurationMs = calculateDecodeDurationMs(latencyMs, ttfbMs, outputTiming);
      const outputTps = calculateOutputTps(performanceOutputTokens, latencyMs, ttfbMs, outputTiming);
      const averageTps = calculateAverageTps(performanceOutputTokens, latencyMs);
      const visibleAverageTps = calculateVisibleAverageTps(
        performanceOutputTokens,
        performanceReasoningTokens,
        latencyMs
      );
      const reasoningRatio = calculateReasoningRatio(performanceOutputTokens, performanceReasoningTokens);
      const costEstimate = calculateCostEstimate(detail, reportProfile, resolvedServiceTier);
      const longContext = costEstimate.contextBand === 'long';
      const costAmount = costEstimate.status === 'priced' ? costEstimate.amount : null;

      return {
        id: detail.__queryId ?? `${timestamp}-${model}-${requestIdentity.requestIdentityToken}-${sourceKey}-${authIndex}-${index}`,
        timestamp,
        timestampMs: Number.isNaN(timestampMs) ? 0 : timestampMs,
        get timestampLabel() { return Number.isNaN(timestampMs) ? timestamp || '-' : new Date(timestampMs).toLocaleString(i18n.language); },
        model,
        requestedModel: typeof detail.alias === 'string' ? detail.alias.trim() || null : null,
        upstreamModel,
        ...requestIdentity,
        sourceKey,
        sourceRaw: sourceRaw || '-',
        source,
        sourceType,
        authIndex,
        accountId: detail.account_id?.trim() || undefined,
        serviceTier,
        requestServiceTier,
        outboundServiceTier,
        responseServiceTier,
        effectiveServiceTier,
        responseCyberProgram,
        executionLabel,
        resolvedServiceTier,
        requestDisplayServiceTier,
        serviceTierFilterValue,
        requestServiceTierLabel,
        serviceTierLabel,
        get serviceTierTitle() { return serviceTierTitle(); },
        reasoningEffort,
        reasoningEffortFilterValue,
        reasoningEffortLabel,
        failed: detail.failed === true,
        failureStatus: detail.failed === true ? extractFailureStatus(detail) : null,
        failureReason: detail.failed === true ? extractFailureReason(detail) : null,
        traceId: detail.trace_id ?? null,
        requestId: detail.request_id,
        diagnosticsId: detail.diagnostics_id,
        diagnosticsInstanceId: detail.diagnostics_instance_id,
        cacheObservation: cacheEvidence,
        execution: detail.execution,
        upstreamTransport: detail.upstream_transport ?? null,
        upstreamTarget: readUpstreamTarget(detail),
        upstreamRequestBytes: upstreamPayloadBytes(detail),
        upstreamRequestWireBytes: detail.upstream_request_wire_bytes ?? null,
        upstreamRequestEncoding: detail.upstream_request_encoding ?? null,
        largeConnectFailure: isLargeRequestConnectFailure(detail),
        latencyMs,
        ttfbMs,
        timingVersion,
        firstContentMs,
        ttftMs,
        ttfaMs,
        outputTiming,
        decodeDurationMs,
        outputTps,
        averageTps,
        visibleAverageTps,
        reasoningRatio,
        inputTokens,
        nonCacheReadInputTokens,
        outputTokens,
        displayedOutputTokens,
        performanceOutputTokens,
        performanceReasoningTokens,
        tokenBreakdown: detail.token_breakdown,
        reasoningTokens,
        reasoningTokensLabel,
        reasoningObservation,
        cacheReadTokens,
        cacheWriteTokens,
        cacheRate,
        cacheRateTone: getCacheRateTone(cacheRate, inputTokens, observedRead ?? (!cacheEvidence ? cacheReadTokens : 0)),
        longContext,
        totalTokens,
        costAmount,
        costStatus: costEstimate.status,
        costTone: getRequestEventCostTone(costAmount, costEstimate.status, totalTokens),
      };
    });

    const sourceLabelKeyMap = new Map<string, Set<string>>();
    if (!querySession) baseRows.forEach((row) => {
      const keys = sourceLabelKeyMap.get(row.source) ?? new Set<string>();
      keys.add(row.sourceKey);
      sourceLabelKeyMap.set(row.source, keys);
    });

    const buildDisambiguatedSourceLabel = (row: RequestEventRow) => {
      const labelKeyCount = sourceLabelKeyMap.get(row.source)?.size ?? 0;
      if (labelKeyCount <= 1) {
        return row.source;
      }

      if (row.authIndex !== '-') {
        return `${row.source} · ${row.authIndex}`;
      }

      if (row.sourceRaw !== '-' && row.sourceRaw !== row.source) {
        return `${row.source} · ${row.sourceRaw}`;
      }

      if (row.sourceType) {
        return `${row.source} · ${row.sourceType}`;
      }

      return `${row.source} · ${row.sourceKey}`;
    };

    baseRows.forEach((row) => {
      row.source = querySession ? (remoteSourceLabels.get(row.sourceKey) ?? row.source) : buildDisambiguatedSourceLabel(row);
    });
    // Query pages already have a stable server order, including timestamp ties.
    return querySession ? baseRows : baseRows.sort((a, b) => b.timestampMs - a.timestampMs);
  }, [authFileMap, i18n.language, reportProfile, requestApiKeys, sourceInfoMap, t, querySession, remote.options, remoteSourceLabels, supportsRequestedUltrafast]);
  const rows = useMemo(() => buildRows(querySession ? (remote.data?.items ?? []).map(queryItemDetail) : collectUsageDetails(usage)), [buildRows, querySession, remote.data, usage]);

  const effectiveTimeRangeFilter = isRequestEventTimeRange(timeRangeFilter)
    ? timeRangeFilter
    : 'page';
  const shouldTrackTime = effectiveTimeRangeFilter !== 'page' && effectiveTimeRangeFilter !== 'all';
  const effectiveNowMs = shouldTrackTime
    ? Math.max(referenceNowMs, timeRangeClockMs)
    : referenceNowMs;

  // 页面时间范围对应的绝对窗口；null 表示不过滤
  const pageTimeRangeWindow = useMemo(() => {
    if (pageTimeRange === 'all') return null;
    if (pageTimeRange === 'custom') {
      if (!pageTimeRangeCustom || pageTimeRangeCustom.endMs < pageTimeRangeCustom.startMs) {
        return null;
      }
      return pageTimeRangeCustom;
    }
    if (effectiveNowMs <= 0) return null;
    return { startMs: effectiveNowMs - PAGE_TIME_RANGE_MS[pageTimeRange], endMs: effectiveNowMs };
  }, [effectiveNowMs, pageTimeRange, pageTimeRangeCustom]);

  const timeScopedRows = useMemo(() => {
    if (effectiveTimeRangeFilter === 'all') return rows;
    if (effectiveNowMs <= 0) return rows;

    const windowMs =
      effectiveTimeRangeFilter === 'page'
        ? pageTimeRangeWindow
        : (() => {
            const durationMs = REQUEST_EVENT_TIME_RANGE_MS[effectiveTimeRangeFilter];
            return { startMs: effectiveNowMs - durationMs, endMs: effectiveNowMs };
          })();
    if (!windowMs) return rows;

    return rows.filter(
      (row) =>
        row.timestampMs > 0 &&
        row.timestampMs >= windowMs.startMs &&
        row.timestampMs <= windowMs.endMs
    );
  }, [effectiveNowMs, effectiveTimeRangeFilter, pageTimeRangeWindow, rows]);

  const hasLatencyData = useMemo(
    () => querySession ? (remote.options?.metrics.latency_samples ?? 0) > 0 : timeScopedRows.some((row) => row.latencyMs !== null),
    [timeScopedRows, querySession, remote.options]
  );
  const hasTTFBData = useMemo(
    () => querySession ? (remote.options?.metrics.ttfb_samples ?? 0) > 0 : timeScopedRows.some((row) => row.ttfbMs !== null),
    [timeScopedRows, querySession, remote.options]
  );
  const hasOutputTpsData = useMemo(
    () => querySession ? (remote.options?.metrics.output_tps.samples ?? 0) > 0 : timeScopedRows.some((row) => row.outputTps !== null),
    [timeScopedRows, querySession, remote.options]
  );
  const hasAverageTpsData = useMemo(
    () => querySession ? (remote.options?.metrics.average_tps.samples ?? 0) > 0 : timeScopedRows.some((row) => row.averageTps !== null),
    [timeScopedRows, querySession, remote.options]
  );

  const modelOptions = useMemo(
    () =>
      buildRequestEventFilterOptions(
        querySession ? remote.options?.models ?? [] : timeScopedRows.map((row) => row.model),
        modelFilter,
        { value: ALL_FILTER, label: t('usage_stats.filter_all') }
      ),
    [t, timeScopedRows, querySession, remote.options, modelFilter]
  );

  const requestKeyOptions = useMemo(() => {
    const optionMap = new Map<string, string>();
    if (querySession) {
      // 选项只来自服务端 options（覆盖整个查询窗口）：本地页行值可能与服务端
      // 规范化键不一致，选中后无法下推，会退化为当前页本地过滤。
      (remote.options?.apis ?? []).forEach((api, index) => {
        const configured = requestApiKeys.findIndex((key) => key.trim() === api.trim());
        const label = configured >= 0 ? t('usage_stats.request_events_request_key_configured', { index: configured + 1, key: maskRequestKey(api) }) : REQUEST_IDENTITY_ENDPOINT_REGEX.test(api) ? t('usage_stats.request_events_request_identity_endpoint', { value: api }) : !api || api.toLowerCase() === 'unknown' ? t('usage_stats.request_events_request_identity_unknown') : t('usage_stats.request_events_request_identity_caller', { value: maskRequestKey(api) });
        optionMap.set(`request-identity-${index}`, label);
      });
    } else {
      timeScopedRows.forEach((row) => {
        if (!optionMap.has(row.requestIdentityToken)) {
          optionMap.set(row.requestIdentityToken, row.requestIdentityLabel);
        }
      });
    }
    requestKeyLabelMemory.current = new Map(
      Array.from(optionMap.entries()).filter(([value]) => value !== ALL_FILTER)
    );
    // 已选值不随窗口收窄消失；沿用记忆中的标签（含上次会话的种子），
    // 避免触发器显示成原始值。
    if (requestKeyFilter !== ALL_FILTER && !optionMap.has(requestKeyFilter))
      optionMap.set(
        requestKeyFilter,
        requestKeyLabelMemory.current.get(requestKeyFilter) ??
          requestKeyLabelSeed.current.get(requestKeyFilter) ??
          requestKeyFilter
      );

    return [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...Array.from(optionMap.entries()).map(([value, label]) => ({ value, label })),
    ];
  }, [t, timeScopedRows, querySession, remote.options, requestApiKeys, requestKeyFilter]);
  // 选中 request key 时同步记下解析出的 api 字符串与标签；下次挂载在 options
  // 未就绪或窗口内已无该下标时，可直接下推真实值并保持触发器文本可读，
  // 省掉一次注定为空的占位查询。
  const commitRequestKeyFilter = (value: string) => {
    setRequestKeyFilter(value);
    persistFilter('requestKey', value);
    if (value === ALL_FILTER) {
      persistFilter('requestKeyValue', '');
      persistFilter('requestKeyLabel', '');
      return;
    }
    const index = Number(value.replace('request-identity-', ''));
    const resolved = Number.isInteger(index) ? remote.options?.apis[index] : undefined;
    persistFilter('requestKeyValue', resolved ?? '');
    persistFilter(
      'requestKeyLabel',
      requestKeyOptions.find((option) => option.value === value)?.label ?? ''
    );
  };

  const sourceOptions = useMemo(() => {
    const optionMap = new Map<string, string>();
    if (querySession) remoteSources.forEach((source) => optionMap.set(source.value, source.label));
    else
      timeScopedRows.forEach((row) => {
        if (!optionMap.has(row.sourceKey)) {
          optionMap.set(row.sourceKey, row.source);
        }
      });
    sourceLabelMemory.current = new Map(
      Array.from(optionMap.entries()).filter(([value]) => value !== ALL_FILTER)
    );
    // 已选值不随窗口收窄消失；沿用记忆中的标签，避免触发器显示成原始值。
    if (sourceFilter !== ALL_FILTER && !optionMap.has(sourceFilter))
      optionMap.set(sourceFilter, sourceLabelMemory.current.get(sourceFilter) ?? (sourceFilter === initialAnalyticsFilters?.source?.value ? initialAnalyticsFilters.source.label : sourceFilter));

    return [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...Array.from(optionMap.entries()).map(([value, label]) => ({
        value,
        label,
      })),
    ];
  }, [t, timeScopedRows, querySession, remoteSources, sourceFilter, initialAnalyticsFilters]);

  const authIndexOptions = useMemo(
    () =>
      buildRequestEventFilterOptions(
        querySession
          ? (remote.options?.auth_indices ?? []).map((id) => id || '-')
          : timeScopedRows.map((row) => row.authIndex),
        authIndexFilter,
        { value: ALL_FILTER, label: t('usage_stats.filter_all') }
      ),
    [t, timeScopedRows, querySession, remote.options, authIndexFilter]
  );

  const serviceTierOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...(supportsRequestedUltrafast || serviceTierFilter === SERVICE_TIER_FILTER_VALUES.ultrafast
        ? [{
            value: SERVICE_TIER_FILTER_VALUES.ultrafast,
            label: t(supportsRequestedUltrafast
              ? 'usage_stats.request_events_tier_ultrafast'
              : 'usage_stats.request_events_tier_ultrafast_upgrade'),
          }]
        : []),
      { value: SERVICE_TIER_FAST_FILTER, label: t('usage_stats.request_events_tier_fast') },
      { value: SERVICE_TIER_STD_FILTER, label: t('usage_stats.request_events_tier_standard') },
      { value: SERVICE_TIER_FILTER_VALUES.fast_to_std, label: t('usage_stats.request_events_tier_fast_to_std') },
      { value: SERVICE_TIER_FILTER_VALUES.std_to_fast, label: t('usage_stats.request_events_tier_std_to_fast') },
    ],
    [t, supportsRequestedUltrafast, serviceTierFilter]
  );

  const reasoningEffortOptions = useMemo(() => {
    const optionMap = new Map<string, string>();
    if (querySession) {
      // query 模式只提供可下推的服务端值，避免选中后只能过滤当前页。
      if (supportsReasoning && remote.options?.has_default_effort)
        optionMap.set(DEFAULT_EFFORT_FILTER, t('usage_stats.request_events_effort_default'));
      (remote.options?.efforts ?? []).forEach((effort) => optionMap.set(getReasoningEffortFilterValue(effort || null), effort || t('usage_stats.request_events_effort_legacy_unknown')));
    } else
      timeScopedRows.forEach((row) => {
        if (!optionMap.has(row.reasoningEffortFilterValue)) {
          optionMap.set(row.reasoningEffortFilterValue, row.reasoningEffortLabel);
        }
      });
    if (reasoningEffortFilter !== ALL_FILTER && !optionMap.has(reasoningEffortFilter)) {
      const legacy = reasoningEffortFilter === REASONING_EFFORT_LEGACY_UNKNOWN_FILTER;
      const isDefault = reasoningEffortFilter === DEFAULT_EFFORT_FILTER;
      const raw = legacy || isDefault
        ? null
        : decodeURIComponent(reasoningEffortFilter.slice(REASONING_EFFORT_RAW_FILTER_PREFIX.length));
      optionMap.set(reasoningEffortFilter, isDefault
        ? t('usage_stats.request_events_effort_default')
        : raw || t('usage_stats.request_events_effort_legacy_unknown'));
    }

    return [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      ...Array.from(optionMap.entries())
        .sort(([, left], [, right]) => left.localeCompare(right, i18n.language))
        .map(([value, label]) => ({ value, label })),
    ];
  }, [i18n.language, t, timeScopedRows, querySession, remote.options, reasoningEffortFilter, supportsReasoning]);

  const resultOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      { value: RESULT_SUCCESS_FILTER, label: t('stats.success') },
      { value: RESULT_FAILED_FILTER, label: t('stats.failure') },
    ],
    [t]
  );

  const timeRangeOptions = useMemo(() => {
    const pageRangeLabel = t(PAGE_TIME_RANGE_LABEL_KEYS[pageTimeRange]);

    return [
      {
        value: 'page',
        label: t('usage_stats.request_events_range_page', { range: pageRangeLabel }),
      },
      { value: 'all', label: t('usage_stats.range_all') },
      ...REQUEST_EVENT_PRESET_TIME_RANGES.map((range) => ({
        value: range,
        label: t(`usage_stats.range_${range}`),
      })),
    ];
  }, [pageTimeRange, t]);

  const cacheOptions = useMemo(
    () => [
      { value: ALL_FILTER, label: t('usage_stats.filter_all') },
      { value: CACHE_PRESENT_FILTER, label: t('usage_stats.request_events_cache_present') },
      { value: CACHE_ABSENT_FILTER, label: t('usage_stats.request_events_cache_absent') },
    ],
    [t]
  );

  const numericMetricOptions = useMemo(
    () => [
      {
        value: 'totalInputTokens',
        label: t('usage_stats.request_events_total_input_tokens'),
      },
      {
        value: 'nonCacheReadInputTokens',
        label: t('usage_stats.request_events_non_cache_read_input_tokens'),
      },
      {
        value: 'totalOutputTokens',
        label: t(eventKeys + 'request_events_total_output_tokens'),
      },
      {
        value: 'displayedOutputTokens',
        label: t('usage_stats.request_events_explicit_output_tokens'),
      },
      { value: 'reasoningTokens', label: t(eventKeys + 'reasoning_tokens') },
      { value: 'cacheReadTokens', label: t(eventKeys + 'cache_read_tokens') },
      { value: 'cacheWriteTokens', label: t(eventKeys + 'cache_write_tokens') },
      { value: 'totalTokens', label: t(eventKeys + 'total_tokens') },
    ],
    [t, eventKeys]
  );

  const columnOptions = useMemo(
    () => [
      {
        id: 'timestamp' as const,
        label: t('usage_stats.request_events_timestamp'),
      },
      { id: 'model' as const, label: t('usage_stats.model_name') },
      { id: 'upstreamModel' as const, label: t('usage_stats.request_events_upstream_model_column') },
      { id: 'requestKey' as const, label: t('usage_stats.request_events_request_key') },
      { id: 'source' as const, label: t('usage_stats.request_events_source') },
      { id: 'authIndex' as const, label: t('usage_stats.request_events_auth_index') },
      { id: 'tier' as const, label: t('usage_stats.request_events_tier') },
      { id: 'result' as const, label: t('usage_stats.request_events_result') },
      { id: 'requestKind' as const, label: t('execution.request_kind') },
      { id: 'inbound' as const, label: t('execution.client_transport') },
      { id: 'transport' as const, label: t('execution.upstream_transport') },
      { id: 'requestSize' as const, label: t('usage_stats.request_events_request_size') },
      { id: 'latency' as const, label: t('usage_stats.time') },
      { id: 'ttfb' as const, label: t(eventKeys + 'request_events_ttfb') },
      {
        id: 'firstContent' as const,
        label: t('usage_stats.request_events_first_content'),
      },
      { id: 'ttft' as const, label: t('usage_stats.request_events_ttft') },
      { id: 'ttfa' as const, label: t('usage_stats.request_events_ttfa') },
      { id: 'outputTps' as const, label: t(eventKeys + 'request_events_output_tps') },
      { id: 'averageTps' as const, label: t(eventKeys + 'request_events_average_tps') },
      {
        id: 'visibleAverageTps' as const,
        label: t('usage_stats.request_events_visible_average_tps'),
      },
      {
        id: 'reasoningRatio' as const,
        label: t(eventKeys + 'request_events_reasoning_ratio'),
      },
      { id: 'effort' as const, label: t('usage_stats.request_events_effort') },
      {
        id: 'totalInputTokens' as const,
        label: t('usage_stats.request_events_total_input_tokens'),
      },
      {
        id: 'nonCacheReadInputTokens' as const,
        label: t('usage_stats.request_events_non_cache_read_input_tokens'),
      },
      {
        id: 'totalOutputTokens' as const,
        label: t(eventKeys + 'request_events_total_output_tokens'),
      },
      {
        id: 'displayedOutputTokens' as const,
        label: t('usage_stats.request_events_explicit_output_tokens'),
      },
      { id: 'reasoningTokens' as const, label: t(eventKeys + 'reasoning_tokens') },
      { id: 'cacheReadTokens' as const, label: t(eventKeys + 'cache_read_tokens') },
      { id: 'cacheWriteTokens' as const, label: t(eventKeys + 'cache_write_tokens') },
      { id: 'totalTokens' as const, label: t(eventKeys + 'total_tokens') },
      { id: 'cost' as const, label: t(eventKeys + 'request_events_cost_estimate') },
      { id: 'requestLog' as const, label: t('usage_stats.request_events_request_log') },
    ],
    [t, eventKeys]
  );

  const modelOptionSet = useMemo(
    () => new Set(modelOptions.map((option) => option.value)),
    [modelOptions]
  );
  const requestKeyOptionSet = useMemo(
    () => new Set(requestKeyOptions.map((option) => option.value)),
    [requestKeyOptions]
  );
  const sourceOptionSet = useMemo(
    () => new Set(sourceOptions.map((option) => option.value)),
    [sourceOptions]
  );
  const authIndexOptionSet = useMemo(
    () => new Set(authIndexOptions.map((option) => option.value)),
    [authIndexOptions]
  );
  const serviceTierOptionSet = useMemo(
    () => new Set(serviceTierOptions.map((option) => option.value)),
    [serviceTierOptions]
  );
  const reasoningEffortOptionSet = useMemo(
    () => new Set(reasoningEffortOptions.map((option) => option.value)),
    [reasoningEffortOptions]
  );
  const numericMetricOptionSet = useMemo(
    () => new Set(numericMetricOptions.map((option) => option.value)),
    [numericMetricOptions]
  );

  // 筛选是用户意图：窗口收窄后，已选值可能不在当前窗口的 options 里（例如
  // All Time 选中 gpt-b 后切到 24h）。此时不能把筛选静默重置为 All，否则
  // 下推条件被丢弃，用户会看到"筛选只作用于当前页"的假象。把仍在生效的
  // 已选值并入选项集合，保持下推诚实——窗口内无匹配就是真实的 0 条。
  const withSelection = (set: Set<string>, value: string): Set<string> => {
    if (value === ALL_FILTER || set.has(value)) return set;
    const next = new Set(set);
    next.add(value);
    return next;
  };
  const modelOptionSetWithSelection = useMemo(
    () => withSelection(modelOptionSet, modelFilter),
    [modelOptionSet, modelFilter]
  );
  const requestKeyOptionSetWithSelection = useMemo(
    () => withSelection(requestKeyOptionSet, requestKeyFilter),
    [requestKeyOptionSet, requestKeyFilter]
  );
  const sourceOptionSetWithSelection = useMemo(
    () => withSelection(sourceOptionSet, sourceFilter),
    [sourceOptionSet, sourceFilter]
  );
  const authIndexOptionSetWithSelection = useMemo(
    () => withSelection(authIndexOptionSet, authIndexFilter),
    [authIndexOptionSet, authIndexFilter]
  );
  const serviceTierOptionSetWithSelection = useMemo(
    () => withSelection(serviceTierOptionSet, serviceTierFilter),
    [serviceTierOptionSet, serviceTierFilter]
  );
  const reasoningEffortOptionSetWithSelection = useMemo(
    () => withSelection(reasoningEffortOptionSet, reasoningEffortFilter),
    [reasoningEffortOptionSet, reasoningEffortFilter]
  );

  const effectiveModelFilter = modelOptionSetWithSelection.has(modelFilter)
    ? modelFilter
    : ALL_FILTER;
  const effectiveRequestKeyFilter = requestKeyOptionSetWithSelection.has(requestKeyFilter)
    ? requestKeyFilter
    : ALL_FILTER;
  const effectiveSourceFilter = sourceOptionSetWithSelection.has(sourceFilter)
    ? sourceFilter
    : ALL_FILTER;
  const effectiveAuthIndexFilter = authIndexOptionSetWithSelection.has(authIndexFilter)
    ? authIndexFilter
    : ALL_FILTER;
  const effectiveServiceTierFilter = serviceTierOptionSetWithSelection.has(serviceTierFilter)
    ? serviceTierFilter
    : ALL_FILTER;
  const effectiveReasoningEffortFilter = reasoningEffortOptionSetWithSelection.has(
    reasoningEffortFilter
  )
    ? reasoningEffortFilter
    : ALL_FILTER;
  const effectiveNumericMetricFilter = numericMetricOptionSet.has(numericMetricFilter)
    ? numericMetricFilter
    : ALL_FILTER;
  const numericMinimumValue = parseNumericFilterBound(numericMinimumFilter);
  const numericMaximumValue = parseNumericFilterBound(numericMaximumFilter);
  const hasAppliedNumericFilter =
    isRequestEventNumericMetricId(effectiveNumericMetricFilter) &&
    (numericMinimumValue !== null || numericMaximumValue !== null);
  const draftNumericMinimumValue = parseNumericFilterBound(draftNumericMinimumFilter);
  const draftNumericMaximumValue = parseNumericFilterBound(draftNumericMaximumFilter);
  const draftNumericMinimumInvalid =
    draftNumericMinimumFilter.trim() !== '' && draftNumericMinimumValue === null;
  const draftNumericMaximumInvalid =
    draftNumericMaximumFilter.trim() !== '' && draftNumericMaximumValue === null;
  const draftNumericRangeInvalid =
    draftNumericMinimumValue !== null &&
    draftNumericMaximumValue !== null &&
    draftNumericMinimumValue > draftNumericMaximumValue;
  const draftNumericFilterInvalid =
    draftNumericMinimumInvalid || draftNumericMaximumInvalid || draftNumericRangeInvalid;
  const draftNumericFilterHasBounds =
    draftNumericMinimumValue !== null || draftNumericMaximumValue !== null;
  const draftNumericFilterError =
    draftNumericMinimumInvalid || draftNumericMaximumInvalid
      ? t('usage_stats.request_events_numeric_invalid')
      : draftNumericRangeInvalid
        ? t('usage_stats.request_events_numeric_range_invalid')
        : '';
  const formatNumericRange = (minimum: number | null, maximum: number | null): string => {
    if (minimum !== null && maximum !== null) {
      return `${numericBoundFormatter.format(minimum)}–${numericBoundFormatter.format(maximum)}`;
    }
    if (minimum !== null) return `≥ ${numericBoundFormatter.format(minimum)}`;
    if (maximum !== null) return `≤ ${numericBoundFormatter.format(maximum)}`;
    return '';
  };
  const getNumericMetricLabel = (metric: string): string =>
    numericMetricOptions.find((option) => option.value === metric)?.label ??
    t('usage_stats.request_events_numeric_filter');
  const numericAppliedSummary = hasAppliedNumericFilter
    ? `${getNumericMetricLabel(effectiveNumericMetricFilter)} · ${formatNumericRange(
        numericMinimumValue,
        numericMaximumValue
      )}`
    : '';
  const numericDraftSummary =
    !draftNumericFilterInvalid && draftNumericFilterHasBounds
      ? `${getNumericMetricLabel(draftNumericMetricFilter)} · ${formatNumericRange(
          draftNumericMinimumValue,
          draftNumericMaximumValue
        )}`
      : '';

  useEffect(() => {
    if (!shouldTrackTime) return;

    const updateClock = () => setTimeRangeClockMs(Date.now());
    updateClock();
    const intervalId = window.setInterval(updateClock, 60 * 1000);
    return () => window.clearInterval(intervalId);
  }, [effectiveTimeRangeFilter, shouldTrackTime]);

  const filteredRows = useMemo(
    () =>
      querySession ? rows : timeScopedRows.filter((row) => {
        const modelMatched =
          effectiveModelFilter === ALL_FILTER || row.model === effectiveModelFilter;
        const requestKeyMatched =
          effectiveRequestKeyFilter === ALL_FILTER ||
          row.requestIdentityToken === effectiveRequestKeyFilter;
        const sourceMatched =
          effectiveSourceFilter === ALL_FILTER ||
          (effectiveSourceFilter === initialAnalyticsFilters?.source?.value
            ? initialAnalyticsFilters.source.identities.some((id) => id.source === row.sourceRaw && id.auth_index === (row.authIndex === '-' ? '' : row.authIndex))
            : row.sourceKey === effectiveSourceFilter);
        const authIndexMatched =
          effectiveAuthIndexFilter === ALL_FILTER || row.authIndex === effectiveAuthIndexFilter;
        const serviceTierMatched =
          effectiveServiceTierFilter === ALL_FILTER ||
          row.serviceTierFilterValue === effectiveServiceTierFilter;
        const reasoningEffortMatched =
          effectiveReasoningEffortFilter === ALL_FILTER ||
          row.reasoningEffortFilterValue === effectiveReasoningEffortFilter;
        const resultMatched =
          resultFilter === ALL_FILTER ||
          (resultFilter === RESULT_FAILED_FILTER ? row.failed : !row.failed);
        const hasCacheTokens = row.cacheReadTokens > 0 || row.cacheWriteTokens > 0;
        const cacheMatched =
          cacheFilter === ALL_FILTER ||
          (cacheFilter === CACHE_PRESENT_FILTER ? hasCacheTokens : !hasCacheTokens);
        const obs = readCacheObservation(row.cacheObservation);
        const cacheStateMatched =
          (!isCacheValueState(cacheReadState) || cacheReadState === cacheValueState(obs?.read)) &&
          (!isCacheValueState(cacheWriteState) || cacheWriteState === cacheValueState(obs?.write));
        const numericMetric = isRequestEventNumericMetricId(effectiveNumericMetricFilter)
          ? effectiveNumericMetricFilter
          : null;
        const numericValue = numericMetric ? getRequestEventNumericValue(row, numericMetric) : null;
        const numericMatched =
          numericMetric === null ||
          ((numericMinimumValue === null || numericValue! >= numericMinimumValue) &&
            (numericMaximumValue === null || numericValue! <= numericMaximumValue));
        return (
          matchesExecution(executionFilter, row.execution, row.upstreamTransport) &&
          modelMatched &&
          requestKeyMatched &&
          sourceMatched &&
          authIndexMatched &&
          serviceTierMatched &&
          reasoningEffortMatched &&
          resultMatched &&
          cacheMatched &&
          cacheStateMatched &&
          numericMatched
        );
      }),
    [
      executionFilter,
      cacheFilter,
      cacheReadState,
      cacheWriteState,
      initialAnalyticsFilters,
      effectiveAuthIndexFilter,
      effectiveModelFilter,
      effectiveRequestKeyFilter,
      effectiveReasoningEffortFilter,
      effectiveServiceTierFilter,
      effectiveSourceFilter,
      effectiveNumericMetricFilter,
      numericMaximumValue,
      numericMinimumValue,
      resultFilter,
      timeScopedRows,
      querySession,
      rows,
    ]
  );

  // Reset to the first page on a new filter/snapshot without an effect-driven rerender.
  const [pagination, setPagination] = useState<{ rows: RequestEventRow[]; page: number } | null>(null);
  const filteredCount = querySession ? remote.data?.total ?? 0 : filteredRows.length;
  const pageSize = querySession ? remote.pageSize : REQUEST_EVENTS_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(filteredCount / pageSize));
  const currentPage = querySession ? remote.page : pagination && pagination.rows === filteredRows
    ? Math.min(pagination.page, pageCount - 1)
    : Math.min(restoreCacheView?.page ?? 0, pageCount - 1);
  const renderedRows = useMemo(
    () => querySession ? filteredRows : filteredRows.slice(currentPage * REQUEST_EVENTS_PAGE_SIZE, (currentPage + 1) * REQUEST_EVENTS_PAGE_SIZE),
    [currentPage, filteredRows, querySession]
  );
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const restoredFocus = useRef(false);
  useEffect(() => {
    if (!restoreCacheView || restoredFocus.current || loading) return;
    const table = tableScrollRef.current;
    const target = [...(table?.querySelectorAll<HTMLButtonElement>('[data-cache-analysis-trigger]') ?? [])]
      .find((button) => button.dataset.cacheAnalysisTrigger === restoreCacheView.selectedRowId);
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      table?.closest('.content')?.scrollTo({ top: restoreCacheView.scrollTop, behavior: 'instant' });
      target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      target.focus({ preventScroll: true });
      restoredFocus.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [restoreCacheView, renderedRows, loading]);
  const openCacheAnalysis = (row: RequestEventRow) => {
    const target: CacheUsageRow = {
      instance_id: row.diagnosticsInstanceId, diagnostics_id: row.diagnosticsId,
      request_id: row.requestId,
      at: row.timestamp, model: row.model, auth_index: row.authIndex,
      trace_id: row.traceId ?? undefined, input_tokens: row.inputTokens,
      cache_observation: readCacheObservation(row.cacheObservation),
      cache_read_tokens: row.cacheReadTokens, cache_write_tokens: row.cacheWriteTokens,
      available: false, matched: [],
    };
    onAnalyze?.(target, {
      filters: { ...persistedFilters.current, cacheReadState: cacheReadState ?? ALL_FILTER,
        cacheWriteState: cacheWriteState ?? ALL_FILTER, numericMinimum: numericMinimumFilter,
        numericMaximum: numericMaximumFilter },
      session: querySession, navigation: remote.navigationSnapshot,
      page: currentPage, execution: executionFilter, cachePreset, selectedRowId: row.id,
      scrollTop: tableScrollRef.current?.closest('.content')?.scrollTop ?? 0,
    });
  };
  const changePage = (page: number) => {
    if (querySession) remote.setPage(page); else setPagination({ rows: filteredRows, page });
    tableScrollRef.current?.scrollTo({ top: 0 });
  };

  const performanceSummary = useMemo(
    () => {
      if (querySession && remote.data) {
        const m = remote.data.metrics;
        const metric = (r: typeof m.output_tps, scale: number) => ({ value: r.denominator > 0 ? r.numerator * scale / r.denominator : null, sampleCount: r.samples });
        return { totalCount: remote.data.total, outputTps: metric(m.output_tps, 1000), averageTps: metric(m.average_tps, 1000), visibleAverageTps: metric(m.visible_tps, 1000), reasoningRatio: metric(m.reasoning_ratio, 1) };
      }
      return summarizeUsagePerformance(
        filteredRows.map((row) => ({
          outputTokens: row.performanceOutputTokens,
          reasoningTokens: row.performanceReasoningTokens,
          latencyMs: row.latencyMs,
          ttfbMs: row.ttfbMs,
          outputTiming: row.outputTiming,
        }))
      );
    },
    [filteredRows, querySession, remote.data]
  );

  const hasActiveFilters =
    Object.keys(executionFilter).length > 0 ||
    effectiveModelFilter !== ALL_FILTER ||
    effectiveRequestKeyFilter !== ALL_FILTER ||
    effectiveSourceFilter !== ALL_FILTER ||
    effectiveAuthIndexFilter !== ALL_FILTER ||
    effectiveServiceTierFilter !== ALL_FILTER ||
    effectiveReasoningEffortFilter !== ALL_FILTER ||
    resultFilter !== ALL_FILTER ||
    effectiveTimeRangeFilter !== 'page' ||
    cacheFilter !== ALL_FILTER ||
    (supportsCacheStates && (isCacheValueState(cacheReadState) || isCacheValueState(cacheWriteState))) ||
    hasAppliedNumericFilter;

  const openNumericFilter = () => {
    setDraftNumericMetricFilter(
      isRequestEventNumericMetricId(effectiveNumericMetricFilter)
        ? effectiveNumericMetricFilter
        : 'totalTokens'
    );
    setDraftNumericMinimumFilter(numericMinimumFilter);
    setDraftNumericMaximumFilter(numericMaximumFilter);
    const nextPresentation = useNumericFilterSheet ? 'sheet' : 'popover';
    setNumericFilterPresentation(nextPresentation);
    if (nextPresentation === 'popover') {
      const trigger = numericFilterRef.current?.querySelector<HTMLElement>(
        '[data-numeric-filter-trigger]'
      );
      if (trigger) setNumericFilterPopoverStyle(resolveNumericFilterPopoverStyle(trigger));
    }
    setNumericFilterOpen(true);
  };

  const closeNumericFilter = () => {
    const shouldRestoreFocusImmediately = numericFilterPresentation !== 'sheet';
    setNumericFilterOpen(false);
    setNumericFilterPresentation(null);
    if (shouldRestoreFocusImmediately) {
      numericFilterRef.current
        ?.querySelector<HTMLButtonElement>('[data-numeric-filter-trigger]')
        ?.focus();
    }
  };

  const handleApplyNumericFilter = () => {
    if (draftNumericFilterInvalid || !draftNumericFilterHasBounds) return;
    setNumericMetricFilter(draftNumericMetricFilter);
    persistFilter('numericMetric', draftNumericMetricFilter);
    persistFilter('numericMinimum', draftNumericMinimumFilter.trim());
    persistFilter('numericMaximum', draftNumericMaximumFilter.trim());
    setNumericMinimumFilter(draftNumericMinimumFilter.trim());
    setNumericMaximumFilter(draftNumericMaximumFilter.trim());
    closeNumericFilter();
  };

  const handleClearNumericFilter = () => {
    setNumericMetricFilter(ALL_FILTER);
    persistFilter('numericMetric', ALL_FILTER);
    persistFilter('numericMinimum', '');
    persistFilter('numericMaximum', '');
    setNumericMinimumFilter('');
    setNumericMaximumFilter('');
    setDraftNumericMetricFilter('totalTokens');
    setDraftNumericMinimumFilter('');
    setDraftNumericMaximumFilter('');
    closeNumericFilter();
  };

  const handleClearFilters = () => {
    setExecutionFilter({});
    setModelFilter(ALL_FILTER);
    setRequestKeyFilter(ALL_FILTER);
    setSourceFilter(ALL_FILTER);
    setAuthIndexFilter(ALL_FILTER);
    setServiceTierFilter(ALL_FILTER);
    setReasoningEffortFilter(ALL_FILTER);
    setResultFilter(ALL_FILTER);
    setTimeRangeFilter('page');
    setCacheFilter(ALL_FILTER);
    setCacheReadState(ALL_FILTER);
    setCacheWriteState(ALL_FILTER);
    setNumericMetricFilter(ALL_FILTER);
    setNumericMinimumFilter('');
    setNumericMaximumFilter('');
    setDraftNumericMetricFilter('totalTokens');
    setDraftNumericMinimumFilter('');
    setDraftNumericMaximumFilter('');
    setNumericFilterOpen(false);
    setNumericFilterPresentation(null);
    persistedFilters.current = {};
    if (initialAnalyticsFilters) return;
    try {
      optionalSessionStorage.removeItem(REQUEST_EVENT_FILTERS_STORAGE_KEY);
    } catch {
      /* 存储不可用时忽略。 */
    }
  };

  const stableVisibleColumnCount = REQUEST_EVENT_COLUMN_IDS.reduce(
    (count, columnId) => count + (columnId !== 'latency' && columnVisibility[columnId] ? 1 : 0),
    0
  );
  const visibleColumnCount = REQUEST_EVENT_COLUMN_IDS.filter(
    (columnId) =>
      columnVisibility[columnId] &&
      (columnId !== 'latency' || hasLatencyData) &&
      (columnId !== 'ttfb' || hasTTFBData) &&
      (columnId !== 'outputTps' || hasOutputTpsData) &&
      (columnId !== 'averageTps' || hasAverageTpsData)
  ).length;

  const handleToggleColumn = (columnId: RequestEventColumnId) => {
    if (cachePreset) {
      setCachePresetOverrides((prev) => ({
        ...prev,
        [columnId]: !columnVisibility[columnId],
      }));
      return;
    }
    if (workspace) setSavedView('custom');
    setStoredColumnVisibility({
      ...columnVisibility,
      [columnId]: !columnVisibility[columnId],
    });
  };

  const handleRestoreDefaultColumns = () => {
    setCachePreset(false);
    setCachePresetOverrides({});
    if (workspace) setSavedView('regular');
    else setStoredColumnVisibility(DEFAULT_COLUMN_VISIBILITY);
  };

  const [exportingRows, setExportingRows] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'json'>('csv');
  const serializeCsv = (exportRows: RequestEventRow[], first: boolean) => {
    const csvHeader = [
      'timestamp',
      'model',
      'upstream_model',
      'request_identity_type',
      'request_key_hint',
      'request_key_config_index',
      'source',
      'source_raw',
      'auth_index',
      'account_id',
      'service_tier',
      'request_service_tier',
      'outbound_service_tier',
      'response_service_tier',
      'effective_service_tier',
      'response_cyber_program',
      'resolved_service_tier',
      'service_tier_evidence',
        'reasoning_effort',
        'result',
        'request_kind', 'compaction_mode', 'client_transport', 'summary_model',
        'planning_requests', 'inference_requests',
        'upstream_transport',
        'upstream_request_bytes',
        'upstream_request_wire_bytes',
        'upstream_request_encoding',
        ...(hasLatencyData ? ['latency_ms'] : []),
        ...(hasTTFBData ? ['ttfb_ms'] : []),
        'first_content_ms',
        'timing_version',
        'ttft_ms',
        'ttfa_ms',
        'output_timing_version',
        'output_streamed',
        'output_duration_ms',
        ...(hasOutputTpsData ? ['decode_duration_ms', 'output_tps'] : []),
        ...(hasAverageTpsData ? ['average_tps'] : []),
        'visible_average_tps',
        'reasoning_ratio',
        'input_tokens',
      'non_cache_read_input_tokens',
      'output_tokens',
      'tps_output_tokens',
      'non_reasoning_output_tokens',
      'reasoning_tokens',
      'cached_tokens',
      'cache_read_tokens',
      'cache_creation_tokens',
      'total_tokens',
      'estimated_cost_usd',
      'pricing_status',
      'trace_id',
      'failure_status',
      'failure_reason',
      'requested_model',
      'reasoning_effort_state',
      'reasoning_tokens_state',
      'upstream_origin',
      'upstream_endpoint',
    ];

    const csvRows = exportRows.map((row) =>
      [
        row.timestamp,
        row.model,
        row.upstreamModel ?? '',
        row.requestIdentityType,
        row.requestKeyHint,
        row.requestKeyConfigIndex ?? '',
        row.source,
        row.sourceRaw,
        row.authIndex,
        row.accountId ?? '',
        row.serviceTier ?? '',
        row.requestServiceTier ?? '',
        row.outboundServiceTier ?? '',
        row.responseServiceTier ?? '',
        row.effectiveServiceTier ?? '',
        row.responseCyberProgram ?? '',
        row.resolvedServiceTier.tier,
        row.resolvedServiceTier.evidence,
        row.reasoningEffort ?? '',
        row.failed ? 'failed' : 'success',
        row.execution?.request_kind ?? '', row.execution?.compaction_mode ?? '',
        row.execution?.client_transport ?? '', row.execution?.summary_model ?? '',
        row.execution?.planning_requests ?? '', row.execution?.inference_requests ?? '',
        row.upstreamTransport ?? '',
        row.upstreamRequestBytes ?? '',
        row.upstreamRequestWireBytes ?? '',
        row.upstreamRequestEncoding ?? '',
        ...(hasLatencyData ? [row.latencyMs ?? ''] : []),
        ...(hasTTFBData ? [row.ttfbMs ?? ''] : []),
        row.firstContentMs ?? '',
        row.timingVersion ?? '',
        row.ttftMs ?? '',
        row.ttfaMs ?? '',
        row.outputTiming?.version ?? '',
        row.outputTiming ? String(row.outputTiming.streamed) : '',
        row.outputTiming?.duration_ms ?? '',
        ...(hasOutputTpsData ? [row.decodeDurationMs ?? '', row.outputTps ?? ''] : []),
        ...(hasAverageTpsData ? [row.averageTps ?? ''] : []),
        row.visibleAverageTps ?? '',
        row.reasoningRatio ?? '',
        row.inputTokens,
        row.nonCacheReadInputTokens,
        row.outputTokens,
        row.performanceOutputTokens ?? '',
        row.displayedOutputTokens ?? '',
        row.reasoningTokens ?? '',
        row.cacheReadTokens,
        row.cacheReadTokens,
        row.cacheWriteTokens,
        row.totalTokens,
        row.costAmount ?? '',
        row.costStatus,
        row.traceId ?? '',
        row.failureStatus ?? '',
        row.failureReason ?? '',
        row.requestedModel ?? '',
        row.reasoningObservation?.effort ?? 'unknown',
        row.reasoningObservation?.tokens ?? 'unknown',
        row.upstreamTarget?.origin ?? '',
        row.upstreamTarget?.endpoint ?? '',
      ]
        .map((value) => encodeCsv(value))
        .join(',')
    );

    return `${first ? csvHeader.join(',') : ''}\n${csvRows.join('\n')}`;
  };

  const downloadRequestLog = async (traceId: string) => {
    setRequestLogDownloads((current) => new Set(current).add(traceId));
    try {
      const response = await logsApi.downloadRequestLogById(traceId);
      downloadBlob({
        filename: `request-${traceId}.log`,
        blob: new Blob([response.data], { type: 'text/plain' }),
      });
    } catch (error) {
      const status = isRecord(error) && typeof error.status === 'number' ? error.status : undefined;
      useNotificationStore
        .getState()
        .showNotification(
          status === 404
            ? t('usage_stats.request_events_request_log_missing')
            : `${t('notification.download_failed')}${error instanceof Error && error.message ? `: ${error.message}` : ''}`,
          'error'
        );
    } finally {
      setRequestLogDownloads((current) => {
        const next = new Set(current);
        next.delete(traceId);
        return next;
      });
    }
  };

  const serializeJson = (exportRows: RequestEventRow[], first: boolean) => {
    const payload = exportRows.map((row) => ({
      timestamp: row.timestamp,
      model: row.model,
      requested_model: row.requestedModel,
      upstream_model: row.upstreamModel,
      request_identity_type: row.requestIdentityType,
      request_key_hint: row.requestKeyHint,
      request_key_config_index: row.requestKeyConfigIndex,
      source: row.source,
      source_raw: row.sourceRaw,
      auth_index: row.authIndex,
      account_id: row.accountId,
      service_tier: row.serviceTier,
      request_service_tier: row.requestServiceTier,
      outbound_service_tier: row.outboundServiceTier,
      response_service_tier: row.responseServiceTier,
      effective_service_tier: row.effectiveServiceTier,
      response_cyber_program: row.responseCyberProgram,
      resolved_service_tier: row.resolvedServiceTier.tier,
      service_tier_evidence: row.resolvedServiceTier.evidence,
      reasoning_effort: row.reasoningEffort,
      reasoning_observation: row.reasoningObservation,
      failed: row.failed,
      failure_status: row.failureStatus,
      failure_reason: row.failureReason,
      execution: row.execution ?? null,
      upstream_transport: row.upstreamTransport,
      upstream_origin: row.upstreamTarget?.origin,
      upstream_endpoint: row.upstreamTarget?.endpoint,
      upstream_request_bytes: row.upstreamRequestBytes,
      upstream_request_wire_bytes: row.upstreamRequestWireBytes,
      upstream_request_encoding: row.upstreamRequestEncoding,
      ...(hasLatencyData && row.latencyMs !== null ? { latency_ms: row.latencyMs } : {}),
      ...(hasTTFBData && row.ttfbMs !== null ? { ttfb_ms: row.ttfbMs } : {}),
      ...(row.outputTiming ? { output_timing: row.outputTiming } : {}),
      ...(row.tokenBreakdown ? { token_breakdown: row.tokenBreakdown } : {}),
      first_content_ms: row.firstContentMs,
      timing_version: row.timingVersion,
      ttft_ms: row.ttftMs,
      ttfa_ms: row.ttfaMs,
      ...(hasOutputTpsData && row.outputTps !== null
        ? { decode_duration_ms: row.decodeDurationMs, output_tps: row.outputTps }
        : {}),
      ...(hasAverageTpsData && row.averageTps !== null ? { average_tps: row.averageTps } : {}),
      visible_average_tps: row.visibleAverageTps,
      reasoning_ratio: row.reasoningRatio,
      tokens: {
        input_tokens: row.inputTokens,
        non_cache_read_input_tokens: row.nonCacheReadInputTokens,
        output_tokens: row.outputTokens,
        tps_output_tokens: row.performanceOutputTokens,
        non_reasoning_output_tokens: row.displayedOutputTokens,
        reasoning_tokens: row.reasoningTokens ?? 0,
        cached_tokens: row.cacheReadTokens,
        cache_read_tokens: row.cacheReadTokens,
        cache_creation_tokens: row.cacheWriteTokens,
        total_tokens: row.totalTokens,
      },
      estimated_cost_usd: row.costAmount,
      pricing_status: row.costStatus,
      trace_id: row.traceId,
      request_id: row.requestId,
      diagnostics_id: row.diagnosticsId,
      diagnostics_instance_id: row.diagnosticsInstanceId,
      cache_observation: row.cacheObservation,
    }));

    return `${first ? '[\n' : ',\n'}${JSON.stringify(payload, null, 2).slice(2, -2)}`;
  };

  const handleExportRows = async (format: 'csv' | 'json', resume = false) => {
    if (exportingRows || !filteredRows.length) return;
    setExportFormat(format);
    setExportingRows(true);
    try {
      const serialize = format === 'csv' ? serializeCsv : serializeJson;
      let parts: BlobPart[];
      if (querySession) {
        const result = await remote.exportDetails((details, first) => serialize(buildRows(details), first), resume);
        if (result === null) return;
        parts = result;
      } else {
        parts = [];
        for (let offset = 0; offset < filteredRows.length; offset += 200) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (!remote.isCurrentQuery()) return;
          parts.push(new Blob([serialize(filteredRows.slice(offset, offset + 200), offset === 0)]));
        }
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      if (!remote.isCurrentQuery() || (querySession && !remote.isExportCurrent())) return;
      const fileTime = new Date().toISOString().replace(/[:.]/g, '-');
      downloadBlob({
        filename: `usage-events-${fileTime}.${format}`,
        blob: new Blob(format === 'json' ? [...parts, '\n]'] : parts, {
          type: format === 'json' ? 'application/json;charset=utf-8' : 'text/csv;charset=utf-8',
        }),
      });
      remote.finishExport();
    } catch (error) {
      remote.cancelExport();
      useNotificationStore.getState().showNotification(
        `${t('notification.download_failed')}: ${error instanceof Error ? error.message : ''}`, 'error'
      );
    } finally {
      setExportingRows(false);
    }
  };

  const numericFilterEditor = (
    <>
      <div className={styles.requestEventsNumericFilterFields}>
        <div className={styles.requestEventsNumericMetricField}>
          <span
            id={`${numericFilterId}-metric-label`}
            className={styles.requestEventsNumericFieldLabel}
          >
            {t('usage_stats.request_events_numeric_metric')}
          </span>
          <Select
            id={numericMetricSelectId}
            value={draftNumericMetricFilter}
            options={numericMetricOptions}
            onChange={(value) => {
              if (isRequestEventNumericMetricId(value)) {
                setDraftNumericMetricFilter(value);
                window.requestAnimationFrame(() => {
                  document.getElementById(numericMetricSelectId)?.focus();
                });
              }
            }}
            className={styles.requestEventsNumericMetric}
            ariaLabelledBy={`${numericFilterId}-metric-label`}
            fullWidth
          />
        </div>
        <div className={styles.requestEventsNumericBounds}>
          <Input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={draftNumericMinimumFilter}
            onChange={(event) => setDraftNumericMinimumFilter(event.target.value)}
            label={t('usage_stats.request_events_numeric_min')}
            placeholder="0"
            aria-describedby={draftNumericFilterError ? numericFilterErrorId : undefined}
            aria-invalid={draftNumericMinimumInvalid || draftNumericRangeInvalid}
            className={styles.requestEventsNumericInput}
          />
          <Input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={draftNumericMaximumFilter}
            onChange={(event) => setDraftNumericMaximumFilter(event.target.value)}
            label={t('usage_stats.request_events_numeric_max')}
            placeholder="∞"
            aria-describedby={draftNumericFilterError ? numericFilterErrorId : undefined}
            aria-invalid={draftNumericMaximumInvalid || draftNumericRangeInvalid}
            className={styles.requestEventsNumericInput}
          />
        </div>
      </div>
      {numericDraftSummary && (
        <div className={styles.requestEventsNumericPreview} aria-live="polite" data-valid="true">
          <span>{t('usage_stats.request_events_numeric_preview')}</span>
          <strong>{numericDraftSummary}</strong>
        </div>
      )}
      {draftNumericFilterError && (
        <span id={numericFilterErrorId} className={styles.requestEventsNumericError} role="alert">
          {draftNumericFilterError}
        </span>
      )}
    </>
  );

  const numericFilterActions = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={handleClearNumericFilter}
        disabled={
          !hasAppliedNumericFilter &&
          !draftNumericMinimumFilter.trim() &&
          !draftNumericMaximumFilter.trim() &&
          draftNumericMetricFilter === 'totalTokens'
        }
      >
        {t('usage_stats.request_events_numeric_clear')}
      </Button>
      <div className={styles.requestEventsNumericFilterFooterActions}>
        <Button type="button" variant="secondary" size="sm" onClick={closeNumericFilter}>
          {t('common.cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={handleApplyNumericFilter}
          disabled={draftNumericFilterInvalid || !draftNumericFilterHasBounds}
        >
          {t('usage_stats.request_events_numeric_apply')}
        </Button>
      </div>
    </>
  );

  const advancedFilters = [
    {
      value: effectiveAuthIndexFilter,
      options: authIndexOptions,
      label: t('usage_stats.request_events_filter_auth_index'),
      set: setAuthIndexFilterPersisted,
    },
    {
      value: effectiveServiceTierFilter,
      options: serviceTierOptions,
      label: t('usage_stats.request_events_filter_tier'),
      set: setServiceTierFilterPersisted,
    },
    {
      value: effectiveReasoningEffortFilter,
      options: reasoningEffortOptions,
      label: t('usage_stats.request_events_filter_effort'),
      set: setReasoningEffortFilterPersisted,
    },
    {
      value: cacheFilter,
      options: cacheOptions,
      label: t('usage_stats.request_events_filter_cache'),
      set: setCacheFilterPersisted,
    },
  ]
    .filter(({ value }) => value !== ALL_FILTER)
    .map(({ value, label, set, options }) => ({
      label: label + ' · ' + (options.find((option) => option.value === value)?.label ?? value),
      clear: () => set(ALL_FILTER),
    }));
  for (const field of ['read', 'write'] as const) {
    const state = field === 'read' ? cacheReadState : cacheWriteState;
    if (supportsCacheStates && isCacheValueState(state))
      advancedFilters.push({
        label:
          t('cache_analysis.' + field + '_filter') +
          ' · ' +
          t('cache_analysis.' + field + '_' + state),
        clear: () => applyCacheState(field, ALL_FILTER),
      });
  }
  if (numericAppliedSummary)
    advancedFilters.push({ label: numericAppliedSummary, clear: handleClearNumericFilter });
  for (const [key, value] of Object.entries(executionFilter)) {
    const label = key.endsWith('_transport')
      ? transportLabel(String(value), t)
      : key === 'request_kind' || key === 'compaction_mode'
        ? t('execution.' + value)
        : String(value);
    advancedFilters.push({
      label: t('execution.' + key) + ' · ' + label,
      clear: () => {
        const next = { ...executionFilter };
        delete next[key as keyof ExecutionFilter];
        setExecutionFilter(next);
      },
    });
  }
  const performanceSummaryCards = [
    {
      key: 'output-tps',
      hint: outputTpsHint,
      label: t(eventKeys + 'request_events_weighted_output_tps'),
      value: displaySpeed(performanceSummary.outputTps.value),
      samples: performanceSummary.outputTps.sampleCount,
    },
    {
      key: 'average-tps',
      hint: averageTpsHint,
      label: t(eventKeys + 'request_events_weighted_average_tps'),
      value: displaySpeed(performanceSummary.averageTps.value),
      samples: performanceSummary.averageTps.sampleCount,
    },
    {
      key: 'visible-average-tps',
      hint: visibleAverageTpsHint,
      label: t('usage_stats.request_events_visible_average_tps'),
      value: displaySpeed(performanceSummary.visibleAverageTps.value),
      samples: performanceSummary.visibleAverageTps.sampleCount,
    },
    {
      key: 'reasoning-ratio',
      hint: reasoningRatioHint,
      label: t(eventKeys + 'request_events_reasoning_ratio'),
      value: formatReasoningRatioValue(performanceSummary.reasoningRatio.value, i18n.language, workspace ? '—' : '--'),
      samples: performanceSummary.reasoningRatio.sampleCount,
    },
  ];

  const performanceSummaryGrid = (
    <div className={styles.requestEventsPerformanceSummary} data-performance-summary>
      {performanceSummaryCards.map((card) => (
        <div
          key={card.key}
          className={styles.requestEventsPerformanceSummaryCard}
          data-performance-summary-key={card.key}
        >
          <span className={styles.requestEventsPerformanceSummaryLabel}>{card.label}</span>
          {workspace && <span className={styles.metricHint}>{card.hint}</span>}
          <strong className={styles.requestEventsPerformanceSummaryValue}>{card.value}</strong>
          <span className={styles.requestEventsPerformanceSummarySamples}>
            {t('usage_stats.request_events_performance_samples', {
              valid: card.samples,
              total: performanceSummary.totalCount,
            })}
          </span>
        </div>
      ))}
    </div>
  );

  const callerFilter = (
    <div className={styles.requestEventsFilterItem}>
      <span className={styles.requestEventsFilterLabel}>
        {t('usage_stats.request_events_filter_request_key')}
      </span>
      <Select
        value={effectiveRequestKeyFilter}
        options={requestKeyOptions}
        onChange={commitRequestKeyFilter}
        className={styles.requestEventsSelect}
        ariaLabel={t('usage_stats.request_events_filter_request_key')}
        fullWidth={false}
      />
    </div>
  );
  const clearFilters = (
    <Button variant="ghost" size="sm" onClick={handleClearFilters} disabled={!hasActiveFilters}>
      {t('usage_stats.clear_filters')}
    </Button>
  );
  const exportButtons = (
    <>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => void handleExportRows('csv')}
        disabled={filteredRows.length === 0 || exportingRows || loading}
      >
        {t('usage_stats.export_filtered_csv')}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        onClick={() => void handleExportRows('json')}
        disabled={filteredRows.length === 0 || exportingRows || loading}
      >
        {t('usage_stats.export_filtered_json')}
      </Button>
    </>
  );
  const columnSettings = (
    <div
      ref={columnSettingsRef}
      className={styles.requestEventsColumnSettings}
      onBlur={(event) => {
        const nextTarget = event.relatedTarget;
        if (nextTarget instanceof Node && !event.currentTarget.contains(nextTarget)) {
          setColumnSettingsOpen(false);
        }
      }}
    >
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className={styles.requestEventsColumnSettingsTrigger}
        data-column-settings-trigger
        aria-haspopup="dialog"
        aria-expanded={columnSettingsOpen}
        aria-controls={columnSettingsId}
        aria-label={t('usage_stats.request_events_column_settings')}
        onClick={() => setColumnSettingsOpen((open) => !open)}
      >
        <IconSettings size={15} aria-hidden="true" />
        <span className={styles.requestEventsColumnSettingsTriggerLabel}>
          {t('usage_stats.request_events_column_settings')}
        </span>
      </Button>
      {columnSettingsOpen && (
        <div
          ref={columnSettingsPanelRef}
          id={columnSettingsId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={`${columnSettingsId}-title`}
          className={styles.requestEventsColumnSettingsPopover}
        >
          <div id={`${columnSettingsId}-title`} className={styles.requestEventsColumnSettingsTitle}>
            {t('usage_stats.request_events_column_settings')}
          </div>
          <div className={styles.requestEventsColumnSettingsGrid}>
            {columnOptions
              .filter(
                (column) =>
                  (column.id !== 'latency' || hasLatencyData) &&
                  (column.id !== 'ttfb' || hasTTFBData) &&
                  (column.id !== 'outputTps' || hasOutputTpsData) &&
                  (column.id !== 'averageTps' || hasAverageTpsData)
              )
              .map((column) => {
                const checkboxId = `${columnSettingsId}-${column.id}`;
                const checked = columnVisibility[column.id];
                return (
                  <label
                    key={column.id}
                    htmlFor={checkboxId}
                    className={styles.requestEventsColumnToggle}
                  >
                    <input
                      id={checkboxId}
                      type="checkbox"
                      checked={checked}
                      disabled={checked && column.id !== 'latency' && stableVisibleColumnCount === 1}
                      onChange={() => handleToggleColumn(column.id)}
                    />
                    <span>{column.label}</span>
                  </label>
                );
              })}
          </div>
          <div className={styles.requestEventsColumnSettingsFooter}>
            <Button type="button" variant="ghost" size="sm" onClick={handleRestoreDefaultColumns}>
              {t('usage_stats.request_events_restore_default_columns')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
  const executionControls = supportsExecution && !unavailableFilter && (
    <ExecutionFilters
      value={executionFilter}
      onChange={setExecutionFilter}
      supportsRelay={querySession ? supportsRelayQuery : rows.some((row) => row.upstreamTransport === 'websocket_relay')}
    />
  );
  const analysisButtons = (
    <div className={styles.eventAnalysisButtons}>
      {!unavailableFilter &&
        (['performance', 'compression'] as const).map((kind) =>
          kind === 'compression' && !supportsExecution ? null : (
            <Button
              key={kind}
              variant="ghost"
              size="sm"
              aria-expanded={analysis === kind}
              onClick={() => setAnalysis(analysis === kind ? null : kind)}
            >
              {t('usage_stats.analysis_' + kind)} <IconChevronDown size={13} aria-hidden />
            </Button>
          )
        )}
    </div>
  );
  const viewOptions = [
    { value: 'regular', label: t('usage_stats.view_regular') },
    { value: 'performance', label: t('usage_stats.view_performance') },
    { value: 'tokens', label: t('usage_stats.view_tokens') },
    { value: 'cache', label: t('cache_analysis.preset') },
    { value: 'full', label: t('usage_stats.request_events_full_view') },
    { value: 'custom', label: t('usage_stats.view_custom') },
  ] as const;
  return (
    <Card
      title={!workspace && t('usage_stats.request_events_title')}
      extra={!workspace && (
        <div className={styles.requestEventsActions}>
          {clearFilters}
          {exportButtons}
          <Button type="button" variant={cachePreset ? 'primary' : 'secondary'} size="sm"
            data-testid="request-events-cache-preset" aria-pressed={cachePreset}
            title={cachePreset ? t('cache_analysis.restore_columns') : undefined}
            onClick={() => {
              setCachePreset(!cachePreset);
              setCachePresetOverrides({});
            }}>
            {t('cache_analysis.preset')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-pressed={compactView && !cachePreset}
            title={
              compactView
                ? t('usage_stats.request_events_full_view_hint')
                : t('usage_stats.request_events_compact_view_hint')
            }
            onClick={() => applyCompactView(!compactView)}
          >
            {t(
              compactView
                ? 'usage_stats.request_events_full_view'
                : 'usage_stats.request_events_compact_view'
            )}
          </Button>
          {columnSettings}
        </div>
      )}
    >
      <div className={workspace ? styles.eventQuickFilters : styles.requestEventsToolbar}>
        <div className={styles.requestEventsFilterItem}>
          <span className={styles.requestEventsFilterLabel}>
            {t('usage_stats.request_events_filter_model')}
          </span>
          <Select
            value={effectiveModelFilter}
            options={modelOptions}
            onChange={setModelFilterPersisted}
            className={styles.requestEventsSelect}
            ariaLabel={t('usage_stats.request_events_filter_model')}
            fullWidth={false}
          />
        </div>
        <div className={styles.requestEventsFilterItem}>
          <span className={styles.requestEventsFilterLabel}>
            {t('usage_stats.request_events_filter_source')}
          </span>
          <Select
            value={effectiveSourceFilter}
            options={sourceOptions}
            onChange={setSourceFilterPersisted}
            className={styles.requestEventsSelect}
            ariaLabel={t('usage_stats.request_events_filter_source')}
            fullWidth={false}
          />
        </div>
        <div className={styles.requestEventsFilterItem}>
          <span className={styles.requestEventsFilterLabel}>
            {t('usage_stats.request_events_result')}
          </span>
          <Select
            value={resultFilter}
            options={resultOptions}
            onChange={setResultFilterPersisted}
            className={styles.requestEventsSelect}
            ariaLabel={t('usage_stats.request_events_result')}
            fullWidth={false}
          />
        </div>
        {workspace ? callerFilter : (
          <div className={styles.requestEventsFilterItem}>
            <span className={styles.requestEventsFilterLabel}>{t('usage_stats.range_filter')}</span>
            <Select
              value={effectiveTimeRangeFilter}
              options={timeRangeOptions}
              onChange={(value) => {
                if (!isRequestEventTimeRange(value)) return;
                setTimeRangeFilter(value);
                if (value !== 'page' && value !== 'all') {
                  setTimeRangeClockMs(Date.now());
                }
              }}
              className={styles.requestEventsSelect}
              ariaLabel={t('usage_stats.range_filter')}
              fullWidth={false}
            />
          </div>
        )}
        {workspace && (
          <div className={styles.eventFilterActions}>
            <Button size="sm" variant="secondary" aria-expanded={moreFiltersOpen}
              aria-controls={moreFiltersId} data-testid="events-more-filters"
              onClick={() => setMoreFiltersOpen((open) => !open)}>
              {t('usage_stats.more_filters')}{advancedFilters.length > 0 && ' (' + advancedFilters.length + ')'}
              <IconChevronDown size={14} aria-hidden />
            </Button>
            {mobileWorkspace && analysisButtons}
          </div>
        )}
      </div>
      {workspace && hasActiveFilters && (
        <div className={styles.eventDisclosures}>
          {advancedFilters.map(({ label, clear }) => (
            <button type="button" key={label} className={styles.eventFilterTag} onClick={clear}
              aria-label={t('usage_stats.remove_event_filter', { label })}>
              {label} ×
            </button>
          ))}
          {clearFilters}
        </div>
      )}
      <div id={moreFiltersId} className={workspace ? styles.eventAdvanced : undefined} hidden={workspace && !moreFiltersOpen}>
        <div className={styles.requestEventsToolbar}>
          {!workspace && callerFilter}
          <div className={styles.requestEventsFilterItem}>
            <span className={styles.requestEventsFilterLabel}>
              {t('usage_stats.request_events_filter_auth_index')}
            </span>
            <Select
              value={effectiveAuthIndexFilter}
              options={authIndexOptions}
              onChange={setAuthIndexFilterPersisted}
              className={styles.requestEventsSelect}
              ariaLabel={t('usage_stats.request_events_filter_auth_index')}
              fullWidth={false}
            />
          </div>
          <div className={styles.requestEventsFilterItem}>
            <span className={styles.requestEventsFilterLabel}>
              {t('usage_stats.request_events_filter_tier')}
            </span>
            <Select
              value={effectiveServiceTierFilter}
              options={serviceTierOptions}
              onChange={setServiceTierFilterPersisted}
              className={styles.requestEventsSelect}
              ariaLabel={t('usage_stats.request_events_filter_tier')}
              fullWidth={false}
            />
          </div>
          <div className={styles.requestEventsFilterItem}>
            <span className={styles.requestEventsFilterLabel}>
              {t('usage_stats.request_events_filter_effort')}
            </span>
            <Select
              value={effectiveReasoningEffortFilter}
              options={reasoningEffortOptions}
              onChange={setReasoningEffortFilterPersisted}
              className={styles.requestEventsSelect}
              ariaLabel={t('usage_stats.request_events_filter_effort')}
              fullWidth={false}
            />
          </div>
          {(!supportsCacheStates || cacheFilter !== ALL_FILTER) && (
          <div className={styles.requestEventsFilterItem}>
            <span className={styles.requestEventsFilterLabel}>
              {t('usage_stats.request_events_filter_cache')}
            </span>
            <Select
              value={cacheFilter}
              options={cacheOptions}
              onChange={setCacheFilterPersisted}
              className={styles.requestEventsSelect}
              ariaLabel={t('usage_stats.request_events_filter_cache')}
              fullWidth={false}
            />
          </div>
          )}
          {supportsCacheStates && (['read', 'write'] as const).map((field) => (
            <div key={field} className={styles.requestEventsFilterItem}>
              <span className={styles.requestEventsFilterLabel}>{t(`cache_analysis.${field}_filter`)}</span>
              <Select
                value={(field === 'read' ? cacheReadState : cacheWriteState) || ALL_FILTER}
                options={[
                  { value: ALL_FILTER, label: t('usage_stats.filter_all') },
                  ...CACHE_STATES.map((value) => ({ value, label: t(`cache_analysis.${field}_${value}`) })),
                ]}
                onChange={(value) => applyCacheState(field, value)}
                className={styles.requestEventsSelect}
                ariaLabel={t(`cache_analysis.${field}_filter`)}
                fullWidth={false}
              />
            </div>
          ))}
          {!supportsCacheStates && (
            <span className={styles.hint}>{t('cache_analysis.filter_unavailable')}</span>
          )}
          <div
            ref={numericFilterRef}
            className={`${styles.requestEventsFilterItem} ${styles.requestEventsNumericFilterItem}`}
          >
            <span className={styles.requestEventsFilterLabel}>
              {t('usage_stats.request_events_numeric_filter')}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              fullWidth
              data-numeric-filter-trigger
              className={`${styles.requestEventsNumericFilterTrigger} ${
                hasAppliedNumericFilter ? styles.requestEventsNumericFilterTriggerActive : ''
              }`}
              aria-haspopup="dialog"
              aria-expanded={numericFilterOpen}
              aria-controls={useNumericFilterSheet ? undefined : numericFilterId}
              aria-label={
                numericAppliedSummary
                  ? t('usage_stats.request_events_numeric_active_label', {
                      filter: numericAppliedSummary,
                    })
                  : t('usage_stats.request_events_numeric_filter')
              }
              title={numericAppliedSummary || t('usage_stats.request_events_numeric_filter')}
              onClick={() => {
                if (numericFilterOpen) {
                  closeNumericFilter();
                } else {
                  openNumericFilter();
                }
              }}
            >
              <span className={styles.requestEventsNumericFilterTriggerContent}>
                <IconSlidersHorizontal size={15} aria-hidden="true" />
                <span className={styles.requestEventsNumericFilterTriggerText}>
                  {numericAppliedSummary || t(workspace ? 'usage_stats.filter_all' : 'usage_stats.request_events_numeric_filter')}
                </span>
                {workspace && <IconChevronDown size={14} aria-hidden />}
                {hasAppliedNumericFilter && (
                  <span className={styles.requestEventsNumericFilterActiveDot} aria-hidden="true" />
                )}
              </span>
            </Button>
            {numericFilterOpen && numericFilterPresentation === 'popover' && (
              <div
                ref={numericFilterPanelRef}
                id={numericFilterId}
                role="dialog"
                aria-modal="false"
                aria-labelledby={`${numericFilterId}-title`}
                aria-describedby={`${numericFilterId}-description`}
                className={styles.requestEventsNumericFilterPopover}
                style={numericFilterPopoverStyle ?? undefined}
              >
                <div
                  id={`${numericFilterId}-title`}
                  className={styles.requestEventsNumericFilterTitle}
                >
                  {t('usage_stats.request_events_numeric_filter')}
                </div>
                <p
                  id={`${numericFilterId}-description`}
                  className={styles.requestEventsNumericFilterDescription}
                >
                  {t('usage_stats.request_events_numeric_help')}
                </p>
                {numericFilterEditor}
                <div className={styles.requestEventsNumericFilterFooter}>{numericFilterActions}</div>
              </div>
            )}
          </div>
        </div>
        {workspace && executionControls && (
          <>
            <strong>{t('execution.filters')}</strong>
            {executionControls}
          </>
        )}
      </div>

      {useNumericFilterSheet && (
        <Sheet
          open={numericFilterOpen && numericFilterPresentation === 'sheet'}
          onClose={() => {
            setNumericFilterOpen(false);
            setNumericFilterPresentation(null);
          }}
          size="md"
          className={styles.requestEventsNumericFilterSheet}
          title={t('usage_stats.request_events_numeric_filter')}
          description={t('usage_stats.request_events_numeric_help')}
          footer={
            <div className={styles.requestEventsNumericFilterSheetFooter}>
              {numericFilterActions}
            </div>
          }
        >
          {numericFilterEditor}
        </Sheet>
      )}

      {workspace ? (
        <div className={styles.eventTableBar}>
          <div className={styles.eventCounts}>
            <strong>{t('usage_stats.request_events_count', { count: filteredCount })}</strong>
            {referenceNowMs > 0 && <span>{t('usage_stats.query_as_of', { time: new Date(referenceNowMs).toLocaleString(i18n.language) })}</span>}
          </div>
          {!mobileWorkspace && analysisButtons}
          <div className={styles.eventTableTools}>
            <Select
              value={cachePreset ? 'cache' : view}
              options={viewOptions}
              ariaLabel={t('usage_stats.event_view')}
              className={styles.eventViewSelect}
              size="sm"
              onChange={(value) => {
                const next = viewOptions.find((option) => option.value === value);
                if (!next) return;
                setCachePreset(next.value === 'cache');
                setCachePresetOverrides({});
                if (next.value !== 'cache') setSavedView(next.value);
              }}
            />
            {columnSettings}
            <EventActionMenu label={t('usage_stats.export')} testId="events-export"
              disabled={filteredRows.length === 0 || exportingRows || loading}>
              <span>{t('usage_stats.export_filtered_scope', { count: filteredCount })}</span>
              {exportButtons}
            </EventActionMenu>
          </div>
        </div>
      ) : (
        <div className={styles.requestEventsExportStatus}>
          <span>{t('usage_stats.export_filtered_scope', { count: filteredCount })}</span>
          {referenceNowMs > 0 && <span>{t('usage_stats.query_as_of', { time: new Date(referenceNowMs).toLocaleString(i18n.language) })}</span>}
        </div>
      )}
      {remote.exportState.status !== 'idle' && (
        <div className={styles.requestEventsExportStatus} role={remote.exportState.status === 'error' ? 'alert' : 'status'} aria-live="polite">
          <span>{t('usage_stats.export_progress', { loaded: remote.exportState.loaded, total: remote.exportState.total ?? filteredCount })}</span>
          {remote.exportState.retry > 0 && <span>{t('usage_stats.export_retrying', { attempt: remote.exportState.retry })}</span>}
          {remote.exportState.status === 'generating' && <span>{t('usage_stats.export_generating')}</span>}
          {remote.exportState.status === 'complete' && <span>{t('usage_stats.export_success')}</span>}
          {remote.exportState.status === 'cancelled' && <span>{t('usage_stats.export_cancelled')}</span>}
          {remote.exportState.status === 'error' && <span>{t(`usage_stats.export_error_${remote.exportState.failure}`)}</span>}
          {['loading', 'generating'].includes(remote.exportState.status) && (
            <Button size="sm" variant="secondary" onClick={remote.cancelExport}>{t('common.cancel')}</Button>
          )}
          {remote.exportState.canResume && (
            <Button size="sm" variant="secondary" disabled={exportingRows || loading} onClick={() => void handleExportRows(exportFormat, true)}>
              {t('usage_stats.export_resume')}
            </Button>
          )}
        </div>
      )}
      {remote.error && (
        <div className={`${styles.errorBox} ${styles.requestEventsExportStatus}`} role="alert">
          <span>{t('usage_stats.page_load_failed', { page: remote.requestedPage + 1 })} {remote.error}</span>
          <Button size="sm" variant="secondary" onClick={remote.retry}>{t('usage_stats.page_retry')}</Button>
        </div>
      )}
      {remote.loading && remote.data && <div className={styles.hint} role="status">{t('usage_stats.page_loading', { page: remote.requestedPage + 1 })}</div>}
      {!workspace && executionControls && (
        <details className={styles.eventMetrics}>
          <summary>{t('execution.filters')} {Object.keys(executionFilter).length || ''}</summary>
          {executionControls}
        </details>
      )}
      {supportsExecution && !unavailableFilter && (!workspace || analysis === 'compression') && (
        <ExecutionInsights session={querySession} range={queryWindow ?? null} filter={remote.appliedFilter}
          rows={filteredRows} profile={priceProfile} />
      )}
      {workspace && !unavailableFilter && analysis === 'performance' && performanceSummaryGrid}
      {!workspace && !unavailableFilter && (
        <details className={styles.eventMetrics} open>
          <summary>{t('usage_stats.event_metrics')}</summary>
          {performanceSummaryGrid}
          <div className={styles.requestEventsMeta}>
            {hasLatencyData && <span className={styles.requestEventsLimitHint}>{latencyHint}</span>}
            {hasTTFBData && <span className={styles.requestEventsLimitHint}>{ttfbHint}</span>}
            {hasOutputTpsData && (
              <span className={styles.requestEventsLimitHint}>{outputTpsHint}</span>
            )}
          </div>
        </details>
      )}

      {unavailableFilter ? (
        <div className={styles.hint} role="status">
          {t(unavailableRelay ? 'usage_stats.request_events_relay_upgrade' : unavailableDefault ? 'usage_stats.request_events_default_upgrade' : 'usage_stats.request_events_tier_ultrafast_upgrade')}
        </div>
      ) : loading && timeScopedRows.length === 0 ? (
        <div className={styles.hint}>{t('common.loading')}</div>
      ) : remote.error && timeScopedRows.length === 0 ? null : timeScopedRows.length === 0 ? (
        <EmptyState
          title={t('usage_stats.request_events_empty_title')}
          description={t('usage_stats.request_events_empty_desc')}
        />
      ) : filteredRows.length === 0 ? (
        <EmptyState
          title={t('usage_stats.request_events_no_result_title')}
          description={t('usage_stats.request_events_no_result_desc')}
        />
      ) : (
        <>
          <div
            ref={tableScrollRef}
            className={styles.requestEventsTableWrapper}
            role="region"
            tabIndex={0}
            aria-label={t('usage_stats.request_events_table_region')}
            aria-busy={remote.loading}
          >
            <table className={`${styles.table} ${styles.requestEventsTable}`}>
              <thead>
                <tr>
                  {workspace && !columnVisibility.timestamp && <th aria-label={t('usage_stats.request_events_workspace_title')} />}
                  {columnVisibility.timestamp && (
                    <th className={styles.requestEventsTimestamp}>{t('usage_stats.request_events_timestamp')}</th>
                  )}
                  {columnVisibility.model && <th>{t('usage_stats.model_name')}</th>}
                  {mobileWorkspace && columnVisibility.result && <th>{t('usage_stats.request_events_result')}</th>}
                  {columnVisibility.upstreamModel && (
                    <th title={t('usage_stats.request_events_upstream_model_hint')}>
                      {t('usage_stats.request_events_upstream_model_column')}
                    </th>
                  )}
                  {columnVisibility.requestKey && (
                    <th title={requestKeyColumnHint}>
                      {t('usage_stats.request_events_request_key')}
                    </th>
                  )}
                  {columnVisibility.source && <th>{t('usage_stats.request_events_source')}</th>}
                  {columnVisibility.authIndex && (
                    <th>{t('usage_stats.request_events_auth_index')}</th>
                  )}
                  {columnVisibility.tier && <th>{t('usage_stats.request_events_tier')}</th>}
                  {!mobileWorkspace && columnVisibility.result && <th>{t('usage_stats.request_events_result')}</th>}
                  {columnVisibility.requestKind && <th>{t('execution.request_kind')}</th>}
                  {columnVisibility.inbound && <th>{t('execution.client_transport')}</th>}
                  {columnVisibility.transport && (
                    <th title={t('usage_stats.request_events_transport_hint')}>
                      {t('execution.upstream_transport')}
                    </th>
                  )}
                  {columnVisibility.requestSize && (
                    <th className={styles.durationCell} title={t('usage_stats.request_events_request_size_hint')}>
                      {t('usage_stats.request_events_request_size')}
                    </th>
                  )}
                  {columnVisibility.latency && hasLatencyData && (
                    <th className={styles.durationCell} title={latencyHint}>{t('usage_stats.time')}</th>
                  )}
                  {columnVisibility.ttfb && hasTTFBData && (
                    <th className={styles.durationCell} title={ttfbHint}>{t(eventKeys + 'request_events_ttfb')}</th>
                  )}
                  {columnVisibility.firstContent && (
                    <th className={styles.durationCell} title={firstContentHint}>
                      {t('usage_stats.request_events_first_content')}
                    </th>
                  )}
                  {columnVisibility.ttft && (
                    <th className={styles.durationCell} title={ttftHint}>{t('usage_stats.request_events_ttft')}</th>
                  )}
                  {columnVisibility.ttfa && (
                    <th className={styles.durationCell} title={ttfaHint}>{t('usage_stats.request_events_ttfa')}</th>
                  )}
                  {columnVisibility.outputTps && hasOutputTpsData && (
                    <th className={styles.durationCell} title={outputTpsHint}>{t(eventKeys + 'request_events_output_tps')}</th>
                  )}
                  {columnVisibility.averageTps && hasAverageTpsData && (
                    <th className={styles.durationCell} title={averageTpsHint}>{t(eventKeys + 'request_events_average_tps')}</th>
                  )}
                  {columnVisibility.visibleAverageTps && (
                    <th className={styles.durationCell} title={visibleAverageTpsHint}>
                      {t('usage_stats.request_events_visible_average_tps')}
                    </th>
                  )}
                  {columnVisibility.reasoningRatio && (
                    <th className={styles.durationCell} title={reasoningRatioHint}>
                      {t(eventKeys + 'request_events_reasoning_ratio')}
                    </th>
                  )}
                  {columnVisibility.effort && <th>{t('usage_stats.request_events_effort')}</th>}
                  {columnVisibility.totalInputTokens && (
                    <th className={styles.requestEventsTokenHeader}>
                      {t('usage_stats.request_events_total_input_tokens')}
                    </th>
                  )}
                  {columnVisibility.nonCacheReadInputTokens && (
                    <th
                      className={`${styles.requestEventsTokenHeader} ${styles.requestEventsTokenHeaderHint}`}
                      {...getHeaderTooltipProps('non-cache-read-input', nonCacheReadInputHint)}
                    >
                      {t('usage_stats.request_events_non_cache_read_input_tokens')}
                    </th>
                  )}
                  {columnVisibility.totalOutputTokens && (
                    <th className={styles.requestEventsTokenHeader}>
                      {t(eventKeys + 'request_events_total_output_tokens')}
                    </th>
                  )}
                  {columnVisibility.displayedOutputTokens && (
                    <th
                      className={`${styles.requestEventsTokenHeader} ${styles.requestEventsTokenHeaderHint}`}
                      {...getHeaderTooltipProps('displayed-output', displayedOutputHint)}
                    >
                      {t('usage_stats.request_events_explicit_output_tokens')}
                    </th>
                  )}
                  {columnVisibility.reasoningTokens && (
                    <th className={styles.requestEventsTokenHeader}>
                      {t(eventKeys + 'reasoning_tokens')}
                    </th>
                  )}
                  {columnVisibility.cacheReadTokens && (
                    <th
                      className={`${styles.requestEventsTokenHeader} ${styles.requestEventsTokenHeaderHint} ${styles.requestEventsTokenCacheRead}`}
                      {...getHeaderTooltipProps(
                        'cache-read-rate',
                        t(cachePreset || querySession?.cache_observation_version === 1
                          ? 'cache_analysis.rate_hint' : 'usage_stats.request_events_cache_rate_hint')
                      )}
                    >
                      {t(eventKeys + 'cache_read_tokens')}
                    </th>
                  )}
                  {columnVisibility.cacheWriteTokens && (
                    <th className={styles.requestEventsTokenHeader}>
                      {t(eventKeys + 'cache_write_tokens')}
                    </th>
                  )}
                  {columnVisibility.totalTokens && (
                    <th
                      className={`${styles.requestEventsTokenHeader} ${styles.requestEventsTokenTotal}`}
                    >
                      {t(eventKeys + 'total_tokens')}
                    </th>
                  )}
                  {columnVisibility.cost && (
                    <th className={styles.requestEventsCostHeader}>
                      {t(eventKeys + 'request_events_cost_estimate')}
                    </th>
                  )}
                  {columnVisibility.requestLog && (
                    <th title={t('usage_stats.request_events_request_log_hint')}>
                      {t('usage_stats.request_events_request_log')}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {renderedRows.map((row) => {
                  const cacheObservation = readCacheObservation(row.cacheObservation);
                  const cacheTokensLabel = (field: 'read' | 'write', legacy: number) => {
                    const evidence = cacheObservation?.[field];
                    if (evidence?.value !== undefined) return evidence.value.toLocaleString(i18n.language);
                    if (evidence?.state === 'invalid') return t('cache_analysis.invalid_value');
                    if (evidence?.state === 'absent') return t('cache_analysis.absent_value');
                    if (!cachePreset) return legacy.toLocaleString(i18n.language);
                    return legacy > 0 ? t('cache_analysis.historical_value', { value: legacy.toLocaleString(i18n.language) })
                      : t('cache_analysis.unknown_value');
                  };
                  const cacheReadTokensLabel = cacheTokensLabel('read', row.cacheReadTokens);
                  const cacheWriteTokensLabel = cacheTokensLabel('write', row.cacheWriteTokens);
                  const inputTokensLabel = row.inputTokens.toLocaleString();
                  const displayRate = cachePreset && cacheObservation?.read.state !== 'present' ? null : row.cacheRate;
                  const showCacheRateTone =
                    displayRate !== null ||
                    row.cacheRateTone === 'anomaly' ||
                    (!cachePreset && !cacheObservation);
                  const cacheRateToneClassName = showCacheRateTone
                    ? getCacheRateToneClassName(row.cacheRateTone)
                    : styles.requestEventsCacheRateUnavailable;
                  const cacheRateLabel =
                    displayRate === null
                      ? t('common.not_set')
                      : cacheRateFormatter.format(displayRate);
                  const cacheRateToneLabel =
                    row.cacheRateTone === 'anomaly'
                      ? t('usage_stats.request_events_cache_rate_anomaly')
                      : row.cacheRateTone === 'unavailable'
                        ? t('common.not_set')
                        : t(`usage_stats.request_events_cache_rate_${row.cacheRateTone}`);
                  const cacheAnomalyLabel =
                    row.cacheRateTone === 'anomaly'
                      ? t('usage_stats.request_events_cache_rate_anomaly_label', {
                          tokens: cacheReadTokensLabel,
                          input: inputTokensLabel,
                        })
                      : null;
                  const cacheRateCellLabel = t('usage_stats.request_events_cache_rate_cell_label', {
                    tokens: cacheReadTokensLabel,
                    rate: cacheRateLabel,
                    tone: cacheRateToneLabel,
                  });
                  const cacheRateCellDescription = cacheAnomalyLabel
                    ? `${cacheRateCellLabel} ${cacheAnomalyLabel}`
                    : showCacheRateTone
                      ? cacheRateCellLabel
                      : cacheReadTokensLabel;
                  const longContextLabel = t('usage_stats.pricing_long_context');
                  const inputTokensCellLabel = row.longContext
                    ? `${inputTokensLabel} · ${longContextLabel}`
                    : undefined;

                  const resultCell = columnVisibility.result && (
                    <td data-request-result={row.failed ? 'failed' : 'success'}>
                      <span
                        data-failure-status={row.failureStatus ?? undefined}
                        title={
                          row.failureStatus !== null
                            ? t('usage_stats.request_events_failure_status', { status: row.failureStatus })
                            : undefined
                        }
                        aria-label={
                          row.failureStatus !== null
                            ? `${t('stats.failure')} · ${t('usage_stats.request_events_failure_status', { status: row.failureStatus })}`
                            : undefined
                        }
                        className={row.failed ? styles.requestEventsResultFailed : styles.requestEventsResultSuccess}
                      >
                        {row.failed ? (row.failureStatus ?? t('stats.failure')) : t('stats.success')}
                      </span>
                      {row.failureReason && (
                        <span
                          className={styles.requestEventsFailureReason}
                          data-failure-reason={row.failureReason}
                          title={describeFailureReason(row.failureReason, t).title}
                        >
                          {describeFailureReason(row.failureReason, t).label}
                        </span>
                      )}
                      {row.largeConnectFailure && (
                        <span
                          className={styles.requestEventsResultHint}
                          data-request-diagnostic="large-request-connect-failure"
                          title={t('usage_stats.request_events_large_connect_failure_hint')}
                        >
                          {t('usage_stats.request_events_large_connect_failure')}
                        </span>
                      )}
                    </td>
                  );
                  const rowExpanded = expandedRows.has(row.id);
                  return (
                    <Fragment key={row.id}>
                    <tr
                      data-request-row-expanded={rowExpanded}
                      data-failed={row.failed}
                      data-request-execution={row.requestId}
                      className={rowExpanded ? styles.requestEventsRowExpanded : undefined}
                      onClick={() => {
                        // 选中文本时点击视为复制操作，不触发展开。
                        if (window.getSelection()?.toString()) return;
                        toggleExpandedRow(row.id);
                      }}
                    >
                      {workspace && !columnVisibility.timestamp && (
                        <td className={styles.eventExpandCell}>
                          <button type="button" className={styles.requestEventsTimeButton}
                            aria-label={row.timestampLabel} aria-expanded={rowExpanded}
                            onClick={(event) => { event.stopPropagation(); toggleExpandedRow(row.id); }}>
                            <IconChevronDown size={14} aria-hidden />
                          </button>
                        </td>
                      )}
                      {columnVisibility.timestamp && (
                        <td title={row.timestamp} className={styles.requestEventsTimestamp}>
                          <button type="button" className={styles.requestEventsTimeButton}
                            aria-expanded={rowExpanded}
                            onClick={(event) => { event.stopPropagation(); toggleExpandedRow(row.id); }}>
                            {workspace && <IconChevronDown size={14} aria-hidden />}
                            {mobileWorkspace && Number.isFinite(row.timestampMs)
                              ? <span className={styles.eventMobileTime}>
                                  <span>{new Date(row.timestampMs).toLocaleTimeString(i18n.language, { hour12: false })}</span>
                                  <small>{new Date(row.timestampMs).toLocaleDateString(i18n.language)}</small>
                                </span>
                              : row.timestampLabel}
                          </button>
                        </td>
                      )}
                      {columnVisibility.model && (
                        <td className={styles.modelCell}>
                          <span className={styles.requestModel} title={row.model}>{row.model}</span>
                          {row.requestedModel && row.requestedModel !== row.model && (
                            <span className={styles.upstreamModel}>
                              {t('codex_luna_reserve.requested', { model: row.requestedModel })}
                            </span>
                          )}
                          {/* Inline sub-label only when the dedicated column is hidden. */}
                          {!columnVisibility.upstreamModel &&
                            row.upstreamModel &&
                            row.upstreamModel !== row.model && (
                              <span
                                className={styles.upstreamModel}
                                title={t('usage_stats.request_events_upstream_model_hint')}
                                data-upstream-model={row.upstreamModel}
                              >
                                {t('usage_stats.request_events_upstream_model', {
                                  model: row.upstreamModel,
                                })}
                              </span>
                            )}
                        </td>
                      )}
                      {mobileWorkspace && resultCell}
                      {columnVisibility.upstreamModel && (
                        <td
                          className={styles.upstreamModelCell}
                          data-upstream-match={
                            row.upstreamModel
                              ? row.upstreamModel === row.model
                                ? 'match'
                                : 'diff'
                              : 'missing'
                          }
                        >
                          {row.upstreamModel ? (
                            <span
                              className={
                                row.upstreamModel === row.model
                                  ? styles.upstreamModelMatch
                                  : styles.upstreamModelDiff
                              }
                              data-upstream-model={row.upstreamModel}
                            >
                              {row.upstreamModel}
                            </span>
                          ) : (
                            <span className={styles.upstreamModelMissing}>{emptyValue}</span>
                          )}
                        </td>
                      )}
                      {columnVisibility.requestKey && (
                        <td
                          className={styles.requestEventsRequestKey}
                          title={row.requestIdentityLabel}
                          data-request-identity-type={row.requestIdentityType}
                          data-request-key-config-index={row.requestKeyConfigIndex ?? undefined}
                        >
                          {row.requestIdentityLabel}
                        </td>
                      )}
                      {columnVisibility.source && (
                        <td className={styles.requestEventsSourceCell} title={row.source}>
                          <span>{workspace && row.source.length > 24
                            ? row.source.slice(0, 10) + '…' + row.source.slice(-12)
                            : row.source}</span>
                          {row.sourceType && (
                            <span className={styles.credentialType}>{row.sourceType}</span>
                          )}
                        </td>
                      )}
                      {columnVisibility.authIndex && (
                        <td className={styles.requestEventsAuthIndex} title={row.authIndex}>
                          <button type="button" className={styles.cacheRouteLink}
                            aria-label={t('cache_analysis.filter_auth', { value: row.authIndex })}
                            onClick={(event) => { event.stopPropagation(); setAuthIndexFilterPersisted(row.authIndex); }}>
                            {row.authIndex}
                          </button>
                        </td>
                      )}
                      {columnVisibility.tier && (
                        <td>
                          <span
                            className={styles.requestEventsTierFlow}
                            title={row.serviceTierTitle}
                            aria-label={row.serviceTierTitle}
                            role="group"
                            data-service-tier-flow={
                              row.requestDisplayServiceTier &&
                              row.requestDisplayServiceTier !== row.resolvedServiceTier.tier
                                ? 'combined'
                                : 'resolved'
                            }
                          >
                            {row.requestDisplayServiceTier &&
                              row.requestDisplayServiceTier !== row.resolvedServiceTier.tier && (
                                <>
                                  <span
                                    className={`${styles.requestEventsTierBadge} ${
                                      row.requestDisplayServiceTier === 'fast'
                                        ? styles.requestEventsTierFast
                                        : styles.requestEventsTierStd
                                    }`}
                                    aria-hidden="true"
                                  >
                                    {row.requestServiceTierLabel}
                                  </span>
                                  <span
                                    className={styles.requestEventsTierArrow}
                                    aria-hidden="true"
                                  >
                                    →
                                  </span>
                                </>
                              )}
                            <span
                              className={`${styles.requestEventsTierBadge} ${
                                row.responseCyberProgram === 'daybreak_blue'
                                  ? row.resolvedServiceTier.tier !== 'std'
                                    ? styles.requestEventsTierBlueFast
                                    : styles.requestEventsTierBlue
                                  : row.responseCyberProgram === 'standard'
                                    ? row.resolvedServiceTier.tier !== 'std'
                                      ? styles.requestEventsTierFast
                                      : styles.requestEventsTierStd
                                    : row.resolvedServiceTier.tier !== 'std'
                                      ? styles.requestEventsTierFastUnknown
                                      : styles.requestEventsTierStdUnknown
                              }`}
                              data-cyber-program={row.responseCyberProgram ?? 'missing'}
                              aria-hidden="true"
                            >
                              {row.executionLabel}
                            </span>
                          </span>
                        </td>
                      )}
                      {!mobileWorkspace && resultCell}
                      {columnVisibility.requestKind && (
                        <td data-request-kind={row.execution?.request_kind}>
                          {row.execution ? t('execution.' + row.execution.request_kind) : '—'}
                          {row.execution?.compaction_mode && <> · {t('execution.' + row.execution.compaction_mode)}</>}
                        </td>
                      )}
                      {columnVisibility.inbound && <td>{transportLabel(row.execution?.client_transport, t)}</td>}
                      {columnVisibility.transport && (
                        <td data-upstream-transport={row.upstreamTransport ?? undefined}>
                          {row.upstreamTransport ? transportLabel(row.upstreamTransport, t) : emptyValue}
                        </td>
                      )}
                      {columnVisibility.requestSize && (
                        <td
                          className={styles.durationCell}
                          data-upstream-request-bytes={row.upstreamRequestBytes ?? undefined}
                          title={
                            row.upstreamRequestEncoding && row.upstreamRequestWireBytes !== null
                              ? t('usage_stats.request_events_request_size_wire', {
                                  wire: formatFileSize(row.upstreamRequestWireBytes),
                                  encoding: row.upstreamRequestEncoding,
                                })
                              : undefined
                          }
                        >
                          {row.upstreamRequestBytes !== null
                            ? formatFileSize(row.upstreamRequestBytes)
                            : emptyValue}
                        </td>
                      )}
                      {columnVisibility.latency && hasLatencyData && (
                        <td className={styles.durationCell}>{displayDuration(row.latencyMs)}</td>
                      )}
                      {columnVisibility.ttfb && hasTTFBData && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="ttfb"
                          data-ttfb-ms={row.ttfbMs ?? undefined}
                        >
                          {displayDuration(row.ttfbMs)}
                        </td>
                      )}
                      {columnVisibility.firstContent && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="first-content"
                          data-first-content-ms={row.firstContentMs ?? undefined}
                          title={firstContentHint}
                        >
                          {displayDuration(row.firstContentMs)}
                        </td>
                      )}
                      {columnVisibility.ttft && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="ttft"
                          data-ttft-ms={row.ttftMs ?? undefined}
                          title={ttftHint}
                        >
                          {displayDuration(row.ttftMs)}
                        </td>
                      )}
                      {columnVisibility.ttfa && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="ttfa"
                          data-ttfa-ms={row.ttfaMs ?? undefined}
                          title={ttfaHint}
                        >
                          {displayDuration(row.ttfaMs)}
                        </td>
                      )}
                      {columnVisibility.outputTps && hasOutputTpsData && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="output-tps"
                          data-output-tps={row.outputTps ?? undefined}
                          title={
                            row.outputTps === null
                              ? outputTpsHint
                              : `${outputTpsHint} (${row.performanceOutputTokens} tokens / ${displayDuration(row.decodeDurationMs)})`
                          }
                        >
                          {displaySpeed(row.outputTps)}
                        </td>
                      )}
                      {columnVisibility.averageTps && hasAverageTpsData && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="average-tps"
                          data-average-tps={row.averageTps ?? undefined}
                          title={averageTpsHint}
                        >
                          {displaySpeed(row.averageTps)}
                        </td>
                      )}
                      {columnVisibility.visibleAverageTps && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="visible-average-tps"
                          data-visible-average-tps={row.visibleAverageTps ?? undefined}
                          title={visibleAverageTpsHint}
                        >
                          {displaySpeed(row.visibleAverageTps)}
                        </td>
                      )}
                      {columnVisibility.reasoningRatio && (
                        <td
                          className={styles.durationCell}
                          data-request-performance="reasoning-ratio"
                          data-reasoning-ratio={row.reasoningRatio ?? undefined}
                          title={reasoningRatioHint}
                        >
                          {formatReasoningRatioValue(row.reasoningRatio, i18n.language, workspace ? '—' : '--')}
                        </td>
                      )}
                      {columnVisibility.effort && (
                        <td>
                          <span
                            className={getReasoningEffortClassName(row.reasoningEffort)}
                            title={row.reasoningEffort ?? undefined}
                            data-reasoning-effort-tone={getReasoningEffortTone(row.reasoningEffort)}
                          >
                            {row.reasoningEffortLabel}
                          </span>
                        </td>
                      )}
                      {columnVisibility.totalInputTokens && (
                        <td
                          className={`${styles.requestEventsTokenCell} ${
                            row.longContext ? styles.requestEventsLongContext : ''
                          }`}
                          data-context-band={row.longContext ? 'long' : 'short'}
                          title={inputTokensCellLabel}
                          aria-label={inputTokensCellLabel}
                        >
                          <span className={styles.requestEventsTokenValue} data-zero={row.inputTokens === 0}>
                            {row.inputTokens.toLocaleString()}
                          </span>
                        </td>
                      )}
                      {columnVisibility.nonCacheReadInputTokens && (
                        <td className={styles.requestEventsTokenCell}>
                          <span className={styles.requestEventsTokenValue} data-zero={row.nonCacheReadInputTokens === 0}>
                            {row.nonCacheReadInputTokens.toLocaleString()}
                          </span>
                        </td>
                      )}
                      {columnVisibility.totalOutputTokens && (
                        <td className={styles.requestEventsTokenCell}>
                          <span className={styles.requestEventsTokenValue} data-zero={row.outputTokens === 0}>
                            {row.outputTokens.toLocaleString()}
                          </span>
                        </td>
                      )}
                      {columnVisibility.displayedOutputTokens && (
                        <td className={styles.requestEventsTokenCell}>
                          <span className={styles.requestEventsTokenValue} data-zero={row.displayedOutputTokens === 0}>
                            {row.displayedOutputTokens === null ? (workspace ? '—' : '--') : row.displayedOutputTokens.toLocaleString()}
                          </span>
                        </td>
                      )}
                      {columnVisibility.reasoningTokens && (
                        <td className={styles.requestEventsTokenCell}>
                          <span className={styles.requestEventsTokenValue} data-zero={row.reasoningTokens === 0}>
                            {row.reasoningTokensLabel}
                          </span>
                        </td>
                      )}
                      {columnVisibility.cacheReadTokens && (
                        <td
                          className={`${styles.requestEventsTokenCell} ${styles.requestEventsTokenCacheRead} ${cacheRateToneClassName}`}
                          data-cache-rate-tone={row.cacheRateTone}
                          data-cache-token-count={row.cacheReadTokens}
                          title={cacheRateCellDescription}
                          aria-label={cacheRateCellDescription}
                        >
                          <span className={styles.requestEventsTokenValue} data-zero={row.cacheReadTokens === 0}>
                            {cacheReadTokensLabel}
                            {displayRate !== null && <small className={styles.requestEventsCacheRate}> · {cacheRateLabel}</small>}
                            {cacheAnomalyLabel && (
                              <span
                                className={styles.requestEventsCacheAnomalyMarker}
                                title={cacheAnomalyLabel}
                                aria-hidden="true"
                              >
                                !
                              </span>
                            )}
                          </span>
                        </td>
                      )}
                      {columnVisibility.cacheWriteTokens && (
                        <td className={styles.requestEventsTokenCell}>
                          <span className={styles.requestEventsTokenValue} data-zero={row.cacheWriteTokens === 0}>
                            {cacheWriteTokensLabel}
                          </span>
                        </td>
                      )}
                      {columnVisibility.totalTokens && (
                        <td
                          className={`${styles.requestEventsTokenCell} ${styles.requestEventsTokenTotal}`}
                        >
                          <span className={styles.requestEventsTokenValue} data-zero={row.totalTokens === 0}>
                            {row.totalTokens.toLocaleString()}
                          </span>
                        </td>
                      )}
                      {columnVisibility.cost && (
                        <td
                          className={styles.requestEventsCostCell}
                          data-request-cost-status={row.costStatus}
                          data-request-cost-tone={row.costTone}
                          title={
                            row.costStatus === 'priced'
                              ? t('usage_stats.pricing_estimate_notice') + (workspace && row.costAmount !== null ? ' · $' + row.costAmount : '')
                              : row.costStatus === 'unmatched'
                                ? t('usage_stats.pricing_unmatched')
                                : t('usage_stats.pricing_anomaly')
                          }
                        >
                          {row.costAmount === null
                            ? (workspace ? '—' : '--')
                            : workspace ? eventCost(row.costAmount, i18n.language)
                            : formatRequestEventCostUsd(row.costAmount, i18n.language)}
                        </td>
                      )}
                      {columnVisibility.requestLog && (
                        <td data-request-trace-id={row.traceId ?? undefined}>
                          {row.traceId ? (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              loading={requestLogDownloads.has(row.traceId)}
                              disabled={requestLogDownloads.has(row.traceId)}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (row.traceId) void downloadRequestLog(row.traceId);
                              }}
                            >
                              {t('usage_stats.request_events_request_log_download')}
                            </Button>
                          ) : (
                            emptyValue
                          )}
                        </td>
                      )}
                    </tr>
                    {rowExpanded && (
                      <tr className={styles.requestEventsDetailRow}>
                        <td colSpan={visibleColumnCount + (workspace && !columnVisibility.timestamp ? 1 : 0)}>
                          <div className={styles.cacheExecutionSummary} data-testid="request-cache-summary">
                            <strong>{t('cache_analysis.execution_summary', {
                                read: cacheFieldSummary(t, cacheObservation?.read),
                                write: cacheFieldSummary(t, cacheObservation?.write),
                              })}</strong>
                            {onAnalyze && (row.requestId || row.diagnosticsId || row.traceId) && (
                              <Button type="button" variant="secondary" size="sm"
                                data-cache-analysis-trigger={row.id}
                                onClick={() => openCacheAnalysis(row)}>
                                {t('cache_analysis.analyze_request')}
                              </Button>
                            )}
                          </div>
                          <dl className={styles.requestEventsDetailGrid} data-testid="request-event-detail">
                            <div>
                              <dt>{t('usage_stats.request_events_detail_result')}</dt>
                              <dd>
                                <span
                                  className={
                                    row.failed
                                      ? styles.requestEventsResultFailed
                                      : styles.requestEventsResultSuccess
                                  }
                                >
                                  {row.failed
                                    ? row.failureStatus ?? t('stats.failure')
                                    : t('stats.success')}
                                </span>
                                {workspace && <>
                                  <span>{row.timestampLabel}</span>
                                  <span>{row.model}</span>
                                  <span>{t('usage_stats.request_events_source')} · {row.source}</span>
                                  <span>{t('usage_stats.request_events_request_key')} · {row.requestIdentityLabel}</span>
                                </>}
                                {row.failureReason && (
                                  <span className={styles.requestEventsFailureReason}>
                                    {row.failureReason}
                                  </span>
                                )}
                                {row.requestedModel && row.requestedModel !== row.model && (
                                  <span className={styles.upstreamModelDiff}>
                                    {t('codex_luna_reserve.requested', { model: row.requestedModel })}
                                  </span>
                                )}
                                {row.upstreamModel && row.upstreamModel !== row.model && (
                                  <span className={styles.upstreamModelDiff}>
                                    {t('usage_stats.request_events_upstream_model', {
                                      model: row.upstreamModel,
                                    })}
                                  </span>
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt>{t('usage_stats.request_events_detail_timing')}</dt>
                              <dd>
                                {[
                                  ['usage_stats.time', row.latencyMs],
                                  [eventKeys + 'request_events_ttfb', row.ttfbMs],
                                  [
                                    'usage_stats.request_events_ttft',
                                    row.ttftMs,
                                  ],
                                  [
                                    'usage_stats.request_events_ttfa',
                                    row.ttfaMs,
                                  ],
                                ].map(([label, value]) => (
                                  <span key={String(label)} className={styles.requestEventsDetailItem}>
                                    {t(String(label))}:{' '}
                                    {value === null || value === undefined
                                      ? '—'
                                      : displayDuration(Number(value))}
                                  </span>
                                ))}
                              </dd>
                            </div>
                            <div>
                              <dt>{t('usage_stats.request_events_detail_tokens')}</dt>
                              <dd>
                                {[
                                  ['usage_stats.request_events_total_input_tokens', inputTokensLabel],
                                  [eventKeys + 'cache_read_tokens', cacheReadTokensLabel],
                                  [eventKeys + 'cache_write_tokens', cacheWriteTokensLabel],
                                  [eventKeys + 'request_events_total_output_tokens', row.outputTokens.toLocaleString()],
                                  [eventKeys + 'reasoning_tokens', row.reasoningTokensLabel],
                                ].map(([label, value]) => (
                                  <span key={String(label)} className={styles.requestEventsDetailItem}>
                                    {t(label)}: {value}
                                  </span>
                                ))}
                                {workspace && row.costAmount !== null && (
                                  <span>{t(eventKeys + 'request_events_cost_estimate')} · ${row.costAmount.toLocaleString(i18n.language, { maximumSignificantDigits: 9 })}</span>
                                )}
                              </dd>
                            </div>
                            <div>
                              <dt>{t('usage_stats.request_events_detail_diagnostics')}</dt>
                              <dd>
                                <span className={styles.requestEventsDetailItem}>
                                  {t('usage_stats.request_events_detail_auth_index')}:{' '}
                                  {row.authIndex === '-' ? '—' : row.authIndex}
                                </span>
                                {row.accountId && (
                                  <span className={styles.requestEventsDetailItem}>
                                    {t('providersPage.runtimePolicy.accountId')}{' · '}{row.accountId}
                                  </span>
                                )}
                                <span className={styles.requestEventsDetailItem}>
                                  {t('usage_stats.request_events_detail_trace_id')}:{' '}
                                  {row.traceId ?? '—'}
                                </span>
                                {(['request_kind','compaction_mode','client_transport','summary_model','planning_requests','inference_requests'] as const).map((key) => {
                                  const value = row.execution?.[key];
                                  return <span key={key} className={styles.requestEventsDetailItem}>
                                    {t('execution.' + key)} · {value === undefined ? '—' :
                                      key === 'client_transport' ? transportLabel(String(value), t) :
                                      key === 'request_kind' || key === 'compaction_mode' ? t('execution.' + value) : value}
                                  </span>;
                                })}
                                {row.upstreamTransport && (
                                  <span className={styles.requestEventsDetailItem}>
                                    {t('execution.upstream_transport')}:{' '}
                                    {transportLabel(row.upstreamTransport, t)}
                                  </span>
                                )}
                                {row.upstreamTarget && (
                                  <>
                                    <span className={styles.requestEventsDetailItem}>
                                      {t('usage_stats.request_events_upstream_origin')} · {row.upstreamTarget.origin}
                                    </span>
                                    <span className={styles.requestEventsDetailItem}>
                                      {t('usage_stats.request_events_upstream_endpoint')} · {row.upstreamTarget.endpoint}
                                    </span>
                                  </>
                                )}
                              </dd>
                            </div>
                            {!onAnalyze && <div className={styles.requestEventsCacheDiagnostics}>
                              <dt>{t('cache_diagnostics.title')}</dt>
                              <dd>
                                <CacheDiagnosticsDetails instanceId={row.diagnosticsInstanceId} diagnosticId={row.diagnosticsId} requestId={row.requestId} observation={row.cacheObservation} />
                              </dd>
                            </div>}
                          </dl>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && (
            <nav className={styles.requestEventsPagination} aria-label={t('usage_stats.request_events_pagination')}>
              <span>{t('usage_stats.request_events_page_status', {
                start: currentPage * pageSize + 1,
                end: Math.min((currentPage + 1) * pageSize, filteredCount),
                total: filteredCount,
              })}</span>
              <Button variant="secondary" size="sm" disabled={remote.loading || currentPage === 0} onClick={() => changePage(currentPage - 1)}>
                {t('usage_stats.request_events_previous_page')}
              </Button>
              <Button variant="secondary" size="sm" disabled={remote.loading || currentPage + 1 >= pageCount} onClick={() => changePage(currentPage + 1)}>
                {t('usage_stats.request_events_next_page')}
              </Button>
            </nav>
          )}
        </>
      )}
      {activeHeaderTooltip &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id={headerTooltipId}
            role="tooltip"
            className={styles.requestEventsHeaderTooltip}
            style={{
              left: activeHeaderTooltip.left,
              top: activeHeaderTooltip.top,
              width: activeHeaderTooltip.width,
              transform: activeHeaderTooltip.transform,
            }}
          >
            {activeHeaderTooltip.text}
          </div>,
          document.body
        )}
    </Card>
  );
}

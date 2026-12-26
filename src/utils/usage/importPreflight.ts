import { isExecution, type Execution } from './execution';
import { readCacheObservation } from '@/lts/cacheDiagnostics/cacheDiagnostics';
import { normalizeTokenAccounting, tokenAccountingMatches } from './tokenAccounting';
import { normalizeOutputTiming } from './performance';
import { readReasoningObservation } from './reasoningEffort';
export type UsageImportPreflightIssue =
  | 'usage_version_unsupported'
  | 'usage_shape_invalid'
  | 'usage_v1_token_contract_invalid'
  | 'usage_v1_cache_semantics_ambiguous'
  | 'usage_v2_token_contract_invalid'
  | 'usage_v1_timing_semantics_ambiguous'
  | 'usage_v2_timing_semantics_ambiguous'
  | 'usage_v3_token_contract_invalid'
  | 'usage_v3_timing_contract_invalid'
  | 'usage_aggregate_overflow';

export interface UsageImportPreflightResult {
  valid: boolean;
  version: number | null;
  detailCount: number;
  currentDetailCount: number;
  currentUsageAvailable: boolean;
  duplicateCount: number;
  overlapCount: number;
  uncertainIdentityCount: number;
  issues: UsageImportPreflightIssue[];
}

type UnknownRecord = Record<string, unknown>;

interface CanonicalTokenCounts {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
}

interface UsageDetailEntry {
  apiName: string;
  modelName: string;
  detail: UnknownRecord;
  tokens: CanonicalTokenCounts;
  timestampIdentity: string | null;
}

interface CollectedEntries {
  entries: UsageDetailEntry[];
  issue: UsageImportPreflightIssue | null;
}

const REQUIRED_TOKEN_FIELDS = [
  'input_tokens',
  'output_tokens',
  'reasoning_tokens',
  'cached_tokens',
  'total_tokens',
] as const;

const OPTIONAL_TOKEN_FIELDS = ['cache_read_tokens', 'cache_creation_tokens'] as const;

const V1_REQUIRED_TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'total_tokens'] as const;

const V1_OPTIONAL_TOKEN_FIELDS = [
  'reasoning_tokens',
  'cached_tokens',
  ...OPTIONAL_TOKEN_FIELDS,
] as const;

const SNAPSHOT_INTEGER_FIELDS = [
  'total_requests',
  'success_count',
  'failure_count',
  'total_tokens',
] as const;

const AGGREGATE_MAP_FIELDS = [
  'requests_by_day',
  'requests_by_hour',
  'tokens_by_day',
  'tokens_by_hour',
] as const;

const DETAIL_STRING_FIELDS = [
  'source',
  'auth_index',
  'account_id',
  'alias',
  'reasoning_effort',
  'service_tier',
  'request_service_tier',
  'outbound_service_tier',
  'response_service_tier',
  'effective_service_tier',
  'response_cyber_program',
  'failure_reason',
  // Request size fields (Core size_version 1); Core decodes them into strings.
  'trace_id',
  'request_id',
  'diagnostics_id',
  'diagnostics_instance_id',
  'client_request_encoding',
  'upstream_transport',
  'upstream_origin',
  'upstream_endpoint',
  'upstream_request_encoding',
] as const;

const DETAIL_INTEGER_FIELDS = [
  'latency_ms',
  'failure_status',
  // Core decodes these into int64 and clamps negatives, so only the JSON type is checked.
  'client_request_bytes',
  'upstream_request_bytes',
  'upstream_request_wire_bytes',
  'upstream_response_bytes',
] as const;

// Core decodes size_version into uint32; unknown versions are dropped on import, not rejected.
const DETAIL_NON_NEGATIVE_INTEGER_FIELDS = ['size_version'] as const;
const DETAIL_BOOLEAN_FIELDS = ['failed', 'generate'] as const;

const RFC3339_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

const isRecord = (value: unknown): value is UnknownRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOwn = (value: UnknownRecord, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const isSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value);

const isNonNegativeSafeInteger = (value: unknown): value is number =>
  isSafeInteger(value) && value >= 0;

const readNonNegativeSafeInteger = (value: UnknownRecord, key: string): number | null => {
  const candidate = value[key];
  return isNonNegativeSafeInteger(candidate) ? candidate : null;
};

const validateOptionalIntegerFields = (
  value: UnknownRecord,
  keys: readonly string[],
  options: { nonNegative?: boolean } = {}
): boolean =>
  keys.every((key) => {
    if (!hasOwn(value, key)) return true;
    return options.nonNegative ? isNonNegativeSafeInteger(value[key]) : isSafeInteger(value[key]);
  });

const validateOptionalFields = (
  value: UnknownRecord,
  keys: readonly string[],
  predicate: (candidate: unknown) => boolean
): boolean => keys.every((key) => !hasOwn(value, key) || predicate(value[key]));

const validateAggregateMap = (value: unknown): boolean =>
  isRecord(value) && Object.values(value).every(isSafeInteger);

const daysInMonth = (year: number, month: number): number => {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
};

const canonicalizeRFC3339Timestamp = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const match = RFC3339_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  const offsetHour = match[10] ? Number(match[10]) : 0;
  const offsetMinute = match[11] ? Number(match[11]) : 0;
  if (offsetHour > 23 || offsetMinute > 59) return null;

  const utc = new Date(0);
  utc.setUTCFullYear(year, month - 1, day);
  utc.setUTCHours(hour, minute, second, 0);
  if (match[8] !== 'Z') {
    const offset = (offsetHour * 60 + offsetMinute) * 60_000;
    utc.setTime(utc.getTime() + (match[9] === '+' ? -offset : offset));
  }
  if (!Number.isFinite(utc.getTime())) return null;

  const fractionalDigits = (match[7] ?? '').slice(1, 10).replace(/0+$/, '');
  const fraction = fractionalDigits ? `.${fractionalDigits}` : '';
  return `${utc.toISOString().slice(0, 19)}${fraction}Z`;
};

const validateSnapshotMetadata = (snapshot: UnknownRecord): boolean => {
  if (!validateOptionalIntegerFields(snapshot, SNAPSHOT_INTEGER_FIELDS, { nonNegative: true })) {
    return false;
  }
  return AGGREGATE_MAP_FIELDS.every(
    (key) => !hasOwn(snapshot, key) || validateAggregateMap(snapshot[key])
  );
};

const validateDetailMetadata = (detail: UnknownRecord): boolean =>
  validateOptionalFields(detail, DETAIL_STRING_FIELDS, (value) => typeof value === 'string') &&
  validateOptionalIntegerFields(detail, DETAIL_INTEGER_FIELDS) &&
  validateOptionalIntegerFields(detail, DETAIL_NON_NEGATIVE_INTEGER_FIELDS, { nonNegative: true }) &&
  validateOptionalFields(detail, DETAIL_BOOLEAN_FIELDS, (value) => typeof value === 'boolean');

// 归档里的这些标准字段只含小写 ASCII 字母和下划线。使用 Unicode 简单大小写折叠
// 对齐 Core 的 strings.EqualFold，只拒绝同名别写，不限制未知扩展。
const hasCacheFieldAlias = (value: unknown, fields: RegExp): boolean =>
  isRecord(value) && Object.keys(value).some((key) => /[^a-z_]/u.test(key) && fields.test(key));

const hasCacheObservationAlias = (detail: UnknownRecord): boolean => {
  if (hasCacheFieldAlias(detail, /^cache_observation$/iu)) return true;
  const observation = detail.cache_observation;
  if (!isRecord(observation)) return false;
  const fieldNames = /^(?:state|value|source)$/iu;
  return (
    hasCacheFieldAlias(observation, /^(?:version|read|write)$/iu) ||
    hasCacheFieldAlias(observation.read, fieldNames) ||
    hasCacheFieldAlias(observation.write, fieldNames)
  );
};

// Imports must survive a v3 round trip. Live snapshots may contain newer
// observations that this version can ignore when comparing record identities.
const executionFields = {
  request_kind: true,
  client_transport: true,
  compaction_mode: true,
  summary_model: true,
  planning_requests: true,
  inference_requests: true,
} satisfies Record<keyof Execution, true>;

const validImportedExecution = (detail: UnknownRecord, version: 1 | 2 | 3): boolean => {
  if (Object.keys(detail).some((key) => key !== 'execution' && key.toLowerCase() === 'execution')) {
    return false;
  }
  if (!hasOwn(detail, 'execution')) return true;
  const value = detail.execution;
  return (
    version === 3 &&
    isExecution(value) &&
    Object.keys(value).every((key) => hasOwn(executionFields, key))
  );
};

const validateTimingMetadata = (
  detail: UnknownRecord,
  version: 1 | 2 | 3
): UsageImportPreflightIssue | null => {
  if (hasOwn(detail, 'token_breakdown')) {
    const issue = version === 1 ? 'usage_v1_token_contract_invalid' : version === 2 ? 'usage_v2_token_contract_invalid' : 'usage_v3_token_contract_invalid';
    const b = normalizeTokenAccounting(detail.token_breakdown);
    if (version !== 3 || !b || !tokenAccountingMatches(b, detail.tokens)) return issue;
  }
  if (hasOwn(detail, 'output_timing')) {
    if (version !== 3) return version === 1 ? 'usage_v1_timing_semantics_ambiguous' : 'usage_v2_timing_semantics_ambiguous';
    const value = normalizeOutputTiming(detail.output_timing);
    if (!value) return 'usage_v3_timing_contract_invalid';
    if (value.duration_ms !== undefined) {
      const latency = readNonNegativeSafeInteger(detail, 'latency_ms');
      const first = readNonNegativeSafeInteger(detail, 'ttfb_ms');
      if (latency === null || first === null || first > latency || value.duration_ms > latency - first) return 'usage_v3_timing_contract_invalid';
    }
  }
  const hasTimingVersion = hasOwn(detail, 'timing_version');
  const hasTTFB = hasOwn(detail, 'ttfb_ms');
  const hasTTFT = hasOwn(detail, 'ttft_ms');
  const hasTTFA = hasOwn(detail, 'ttfa_ms');

  if (hasOwn(detail, 'latency_ms') && !isNonNegativeSafeInteger(detail.latency_ms)) {
    return version === 3 ? 'usage_v3_timing_contract_invalid' : 'usage_shape_invalid';
  }

  if (version === 1 || version === 2) {
    if (hasTimingVersion || hasTTFT || hasTTFA) {
      return version === 1
        ? 'usage_v1_timing_semantics_ambiguous'
        : 'usage_v2_timing_semantics_ambiguous';
    }
    if (!hasTTFB) return null;
    const ttfb = readNonNegativeSafeInteger(detail, 'ttfb_ms');
    const latency = readNonNegativeSafeInteger(detail, 'latency_ms');
    return ttfb !== null && latency !== null && ttfb <= latency ? null : 'usage_shape_invalid';
  }

  if (hasTimingVersion) {
    const timingVersion = readNonNegativeSafeInteger(detail, 'timing_version');
    if (timingVersion !== 1) return 'usage_v3_timing_contract_invalid';
  }
  if (
    (hasTTFB && readNonNegativeSafeInteger(detail, 'ttfb_ms') === null) ||
    (hasTTFT && readNonNegativeSafeInteger(detail, 'ttft_ms') === null) ||
    (hasTTFA && readNonNegativeSafeInteger(detail, 'ttfa_ms') === null)
  ) {
    return 'usage_v3_timing_contract_invalid';
  }
  if (!hasTTFB && (hasTTFT || hasTTFA)) return 'usage_v3_timing_contract_invalid';

  if (hasTTFB || hasTTFT || hasTTFA) {
    const latency = readNonNegativeSafeInteger(detail, 'latency_ms');
    const ttfb = readNonNegativeSafeInteger(detail, 'ttfb_ms');
    const ttft = readNonNegativeSafeInteger(detail, 'ttft_ms');
    const ttfa = readNonNegativeSafeInteger(detail, 'ttfa_ms');
    if (
      latency === null ||
      ttfb === null ||
      ttfb > latency ||
      (ttft !== null && (ttft < ttfb || ttft > latency)) ||
      (ttfa !== null && (ttfa < ttfb || ttfa > latency)) ||
      ((hasTTFT || hasTTFA) && !hasTimingVersion)
    ) {
      return 'usage_v3_timing_contract_invalid';
    }
  }
  return null;
};

const validLegacyTokenStats = (tokens: CanonicalTokenCounts): boolean => {
  const values = Object.values(tokens);
  if (!values.every(isNonNegativeSafeInteger)) return false;
  return tokens.totalTokens !== 0 || values.every((value) => value === 0);
};

const validCanonicalTokenStats = (tokens: CanonicalTokenCounts): boolean => {
  if (!validLegacyTokenStats(tokens) || tokens.cachedTokens !== tokens.cacheReadTokens) {
    return false;
  }
  const cacheInputTokens = tokens.cacheReadTokens + tokens.cacheCreationTokens;
  const minimumTotalTokens = tokens.inputTokens + tokens.outputTokens;
  return (
    Number.isSafeInteger(cacheInputTokens) &&
    cacheInputTokens <= tokens.inputTokens &&
    Number.isSafeInteger(minimumTotalTokens) &&
    minimumTotalTokens <= tokens.totalTokens
  );
};

const readTokenCounts = (
  value: UnknownRecord,
  version: 1 | 2 | 3
): { tokens: CanonicalTokenCounts | null; issue: UsageImportPreflightIssue | null } => {
  const invalidCode: UsageImportPreflightIssue =
    version === 1
      ? 'usage_v1_token_contract_invalid'
      : version === 2
        ? 'usage_v2_token_contract_invalid'
        : 'usage_v3_token_contract_invalid';

  const requiredFields = version === 1 ? V1_REQUIRED_TOKEN_FIELDS : REQUIRED_TOKEN_FIELDS;
  const optionalFields = version === 1 ? V1_OPTIONAL_TOKEN_FIELDS : OPTIONAL_TOKEN_FIELDS;

  for (const key of requiredFields) {
    if (!hasOwn(value, key) || !isNonNegativeSafeInteger(value[key])) {
      return { tokens: null, issue: invalidCode };
    }
  }
  for (const key of optionalFields) {
    if (hasOwn(value, key) && !isNonNegativeSafeInteger(value[key])) {
      return { tokens: null, issue: invalidCode };
    }
  }

  const tokens: CanonicalTokenCounts = {
    inputTokens: readNonNegativeSafeInteger(value, 'input_tokens') ?? 0,
    outputTokens: readNonNegativeSafeInteger(value, 'output_tokens') ?? 0,
    reasoningTokens: readNonNegativeSafeInteger(value, 'reasoning_tokens') ?? 0,
    cachedTokens: readNonNegativeSafeInteger(value, 'cached_tokens') ?? 0,
    cacheReadTokens: readNonNegativeSafeInteger(value, 'cache_read_tokens') ?? 0,
    cacheCreationTokens: readNonNegativeSafeInteger(value, 'cache_creation_tokens') ?? 0,
    totalTokens: readNonNegativeSafeInteger(value, 'total_tokens') ?? 0,
  };

  if (!validLegacyTokenStats(tokens)) return { tokens: null, issue: invalidCode };

  if (version !== 1) {
    if (hasOwn(value, 'uncached_input_tokens') || !validCanonicalTokenStats(tokens)) {
      return { tokens: null, issue: invalidCode };
    }
    return { tokens, issue: null };
  }

  if (!hasOwn(value, 'uncached_input_tokens')) {
    if (
      tokens.cachedTokens !== 0 ||
      tokens.cacheReadTokens !== 0 ||
      tokens.cacheCreationTokens !== 0
    ) {
      return { tokens: null, issue: 'usage_v1_cache_semantics_ambiguous' };
    }
    return validCanonicalTokenStats(tokens)
      ? { tokens, issue: null }
      : { tokens: null, issue: invalidCode };
  }

  const uncachedInputTokens = value.uncached_input_tokens;
  if (!isNonNegativeSafeInteger(uncachedInputTokens) || uncachedInputTokens > tokens.inputTokens) {
    return { tokens: null, issue: invalidCode };
  }

  const legacyCacheCreationAlias =
    tokens.cacheCreationTokens > 0 &&
    tokens.cacheReadTokens === 0 &&
    tokens.cachedTokens === tokens.cacheCreationTokens;
  const cacheReadTokens =
    tokens.cacheReadTokens === 0 && tokens.cachedTokens > 0 && !legacyCacheCreationAlias
      ? tokens.cachedTokens
      : tokens.cacheReadTokens;
  const canonicalInputTokens = uncachedInputTokens + cacheReadTokens + tokens.cacheCreationTokens;
  if (!Number.isSafeInteger(canonicalInputTokens)) {
    return { tokens: null, issue: invalidCode };
  }

  const migrated: CanonicalTokenCounts = {
    ...tokens,
    inputTokens: canonicalInputTokens,
    cachedTokens: legacyCacheCreationAlias ? 0 : cacheReadTokens,
    cacheReadTokens,
  };
  return validCanonicalTokenStats(migrated)
    ? { tokens: migrated, issue: null }
    : { tokens: null, issue: invalidCode };
};

const readCurrentTokenCounts = (value: UnknownRecord): CanonicalTokenCounts | null => {
  if (hasOwn(value, 'uncached_input_tokens')) {
    return readTokenCounts(value, 1).tokens;
  }
  const canonical = readTokenCounts(value, 2).tokens;
  if (canonical) return canonical;

  // Keep older partial live snapshots usable for best-effort overlap warnings.
  // Imported payloads never use this fallback; their v1/v2/v3 contracts stay strict.
  for (const key of [...REQUIRED_TOKEN_FIELDS, ...OPTIONAL_TOKEN_FIELDS]) {
    if (hasOwn(value, key) && !isNonNegativeSafeInteger(value[key])) return null;
  }
  return {
    inputTokens: readNonNegativeSafeInteger(value, 'input_tokens') ?? 0,
    outputTokens: readNonNegativeSafeInteger(value, 'output_tokens') ?? 0,
    reasoningTokens: readNonNegativeSafeInteger(value, 'reasoning_tokens') ?? 0,
    cachedTokens: readNonNegativeSafeInteger(value, 'cached_tokens') ?? 0,
    cacheReadTokens: readNonNegativeSafeInteger(value, 'cache_read_tokens') ?? 0,
    cacheCreationTokens: readNonNegativeSafeInteger(value, 'cache_creation_tokens') ?? 0,
    totalTokens: readNonNegativeSafeInteger(value, 'total_tokens') ?? 0,
  };
};

const collectUsageDetailEntries = (
  snapshot: UnknownRecord,
  version: 1 | 2 | 3,
  strictImportedTokens = true
): CollectedEntries => {
  if (!validateSnapshotMetadata(snapshot) || !isRecord(snapshot.apis)) {
    return { entries: [], issue: 'usage_shape_invalid' };
  }

  const entries: UsageDetailEntry[] = [];
  for (const [rawApiName, apiValue] of Object.entries(snapshot.apis)) {
    const apiName = rawApiName.trim();
    if (!apiName || !isRecord(apiValue) || !isRecord(apiValue.models)) {
      return { entries: [], issue: 'usage_shape_invalid' };
    }
    if (
      !validateOptionalIntegerFields(apiValue, ['total_requests', 'total_tokens'], {
        nonNegative: true,
      })
    ) {
      return { entries: [], issue: 'usage_shape_invalid' };
    }

    for (const [rawModelName, modelValue] of Object.entries(apiValue.models)) {
      const modelName = rawModelName.trim() || 'unknown';
      if (!isRecord(modelValue) || !Array.isArray(modelValue.details)) {
        return { entries: [], issue: 'usage_shape_invalid' };
      }
      if (
        !validateOptionalIntegerFields(modelValue, ['total_requests', 'total_tokens'], {
          nonNegative: true,
        })
      ) {
        return { entries: [], issue: 'usage_shape_invalid' };
      }

      for (const detailValue of modelValue.details) {
        if (!isRecord(detailValue) || !validateDetailMetadata(detailValue)) {
          return { entries: [], issue: 'usage_shape_invalid' };
        }

        if (strictImportedTokens && hasCacheFieldAlias(detailValue, /^(?:reasoning_observation|upstream_origin|upstream_endpoint|upstream_transport)$/iu)) {
          return { entries: [], issue: 'usage_shape_invalid' };
        }
        if (strictImportedTokens && hasOwn(detailValue, 'reasoning_observation')) {
          const o = detailValue.reasoning_observation;
          if (version !== 3 || !isRecord(o) ||
              Object.keys(o).some((key) => !['version', 'effort', 'tokens'].includes(key)) ||
              ['effort', 'tokens'].some((key) => hasOwn(o, key) && (typeof o[key] !== 'string' || !o[key]))) {
            return { entries: [], issue: 'usage_shape_invalid' };
          }
          if (!readReasoningObservation(o, detailValue.reasoning_effort,
              isRecord(detailValue.tokens) ? detailValue.tokens.reasoning_tokens : undefined)) {
            return { entries: [], issue: 'usage_v3_token_contract_invalid' };
          }
        }
        if (strictImportedTokens && hasCacheObservationAlias(detailValue)) {
          return { entries: [], issue: 'usage_shape_invalid' };
        }
        if (
          (strictImportedTokens || version === 3) &&
          detailValue.cache_observation != null &&
          !readCacheObservation(detailValue.cache_observation)
        ) {
          return { entries: [], issue: `usage_v${version}_token_contract_invalid` };
        }

        if (strictImportedTokens && !validImportedExecution(detailValue, version)) {
          return { entries: [], issue: 'usage_shape_invalid' };
        }
        const timingIssue = validateTimingMetadata(detailValue, version);
        if (timingIssue) return { entries: [], issue: timingIssue };

        let timestampIdentity: string | null = null;
        if (hasOwn(detailValue, 'timestamp') && detailValue.timestamp !== null) {
          const canonicalTimestamp = canonicalizeRFC3339Timestamp(detailValue.timestamp);
          if (!canonicalTimestamp) return { entries: [], issue: 'usage_shape_invalid' };
          if (canonicalTimestamp !== '0001-01-01T00:00:00Z') {
            timestampIdentity = canonicalTimestamp;
          }
        }

        if (!hasOwn(detailValue, 'tokens') || detailValue.tokens === null) {
          return {
            entries: [],
            issue: strictImportedTokens
              ? version === 1
                ? 'usage_v1_token_contract_invalid'
                : version === 2
                  ? 'usage_v2_token_contract_invalid'
                  : 'usage_v3_token_contract_invalid'
              : 'usage_shape_invalid',
          };
        }
        if (!isRecord(detailValue.tokens)) {
          return { entries: [], issue: 'usage_shape_invalid' };
        }
        const tokenResult = strictImportedTokens
          ? readTokenCounts(detailValue.tokens, version)
          : {
              tokens: readCurrentTokenCounts(detailValue.tokens),
              issue: 'usage_shape_invalid' as const,
            };
        if (!tokenResult.tokens)
          return { entries: [], issue: tokenResult.issue ?? 'usage_shape_invalid' };

        entries.push({
          apiName,
          modelName,
          detail: detailValue,
          tokens: tokenResult.tokens,
          timestampIdentity,
        });
      }
    }
  }

  return { entries, issue: null };
};

const buildCanonicalDetailIdentity = (entry: UsageDetailEntry): string => {
  const { detail, tokens } = entry;
  return JSON.stringify([
    entry.apiName,
    entry.modelName,
    entry.timestampIdentity,
    typeof detail.source === 'string' ? detail.source : '',
    typeof detail.auth_index === 'string' ? detail.auth_index : '',
    detail.failed === true,
    typeof detail.failure_reason === 'string' ? detail.failure_reason : '',
    isSafeInteger(detail.failure_status) ? detail.failure_status : 0,
    tokens.inputTokens,
    tokens.outputTokens,
    tokens.reasoningTokens,
    tokens.cachedTokens,
    tokens.cacheReadTokens,
    tokens.cacheCreationTokens,
    tokens.totalTokens,
  ]);
};

const resolveCurrentSnapshot = (value: unknown): UnknownRecord | null => {
  if (!isRecord(value)) return null;
  if (isRecord(value.usage)) return value.usage;
  return value;
};

// The caller owns this parsed backup. Discard the draft-only diagnostic field
// before building a download or sending the import to Core.
export function discardDraftCacheRoutes(payload: unknown) {
  if (!isRecord(payload) || payload.version !== 3 || !isRecord(payload.usage) ||
      !isRecord(payload.usage.apis)) return;
  for (const api of Object.values(payload.usage.apis)) {
    if (!isRecord(api) || !isRecord(api.models)) continue;
    for (const model of Object.values(api.models)) {
      if (!isRecord(model) || !Array.isArray(model.details)) continue;
      for (const row of model.details) {
        if (isRecord(row)) delete row.cache_route;
      }
    }
  }
}

const invalidResult = (
  issue: UsageImportPreflightIssue,
  version: number | null,
  detailCount = 0
): UsageImportPreflightResult => ({
  valid: false,
  version,
  detailCount,
  currentDetailCount: 0,
  currentUsageAvailable: false,
  duplicateCount: 0,
  overlapCount: 0,
  uncertainIdentityCount: 0,
  issues: [issue],
});

export function analyzeUsageImport(
  payload: unknown,
  currentUsage: unknown = null
): UsageImportPreflightResult {
  if (!isRecord(payload)) return invalidResult('usage_shape_invalid', null);

  const rawVersion = payload.version;
  if (!isSafeInteger(rawVersion)) {
    return invalidResult(
      rawVersion === undefined ? 'usage_version_unsupported' : 'usage_shape_invalid',
      null
    );
  }
  if (rawVersion !== 1 && rawVersion !== 2 && rawVersion !== 3) {
    return invalidResult('usage_version_unsupported', rawVersion);
  }
  const version: 1 | 2 | 3 = rawVersion;

  if (!isRecord(payload.usage)) return invalidResult('usage_shape_invalid', version);
  const imported = collectUsageDetailEntries(payload.usage, version);
  if (imported.issue) return invalidResult(imported.issue, version, imported.entries.length);

  const currentSnapshot = resolveCurrentSnapshot(currentUsage);
  const current = currentSnapshot
    ? collectUsageDetailEntries(currentSnapshot, 3, false)
    : { entries: [], issue: 'usage_shape_invalid' as UsageImportPreflightIssue };
  const currentUsageAvailable = Boolean(currentSnapshot && !current.issue);
  const currentEntries = currentUsageAvailable ? current.entries : [];

  const importedIdentityCounts = new Map<string, number>();
  imported.entries.forEach((entry) => {
    if (entry.timestampIdentity === null) return;
    const identity = buildCanonicalDetailIdentity(entry);
    importedIdentityCounts.set(identity, (importedIdentityCounts.get(identity) ?? 0) + 1);
  });

  let duplicateCount = 0;
  importedIdentityCounts.forEach((count) => {
    if (count > 1) duplicateCount += count - 1;
  });

  const currentIdentities = new Set(
    currentEntries
      .filter((entry) => entry.timestampIdentity !== null)
      .map(buildCanonicalDetailIdentity)
  );
  let overlapCount = 0;
  importedIdentityCounts.forEach((_count, identity) => {
    if (currentIdentities.has(identity)) overlapCount += 1;
  });

  return {
    valid: true,
    version,
    detailCount: imported.entries.length,
    currentDetailCount: currentEntries.length,
    currentUsageAvailable,
    duplicateCount,
    overlapCount,
    uncertainIdentityCount: imported.entries.filter((entry) => entry.timestampIdentity === null)
      .length,
    issues: [],
  };
}

import { CORE_FIELD_IDS } from '@/types/coreConfigFields';
import { readCoreFields, validateCoreFields, writeCoreFields } from '@/utils/coreConfigValues';
import { literalDraftFromMap, serializeLiteralDraft } from '@/components/providers/sensitiveReplacementDraft';
import {
  projectConfigForVisual,
  applyVisualProjection,
  UnsafeConfigNumberError,
} from '@/utils/v8VisualProjection';
import { readConfigBoolean } from '@/utils/configBoolean';
import {
  readCodexCacheAffinity,
  isCodexCacheAffinityStrategy,
} from '@/lts/codexPolicy/cacheAffinity';
import {
  readZcodeContextUsage,
  isZcodeContextUsageMode,
} from '@/lts/codexPolicy/zcodeContextUsage';
import {
  isCodexOutboundAcceptEncoding,
  isCodexOutboundRequestCompression,
  isCodexOutboundTransport,
  readCodexOutbound,
} from '@/lts/codexPolicy/outbound';
import { FLOW_FIELDS, flowControlValidation, readFlowControlValues } from '@/lts/flowControl/model';
import { writeFlowControlValues } from '@/lts/flowControl/yaml';
import { useCallback, useMemo, useReducer } from 'react';
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';
import type { Node, Pair, Scalar, YAMLMap, YAMLSeq } from 'yaml';
import type {
  CodexAbnormalReasoningRetryAction,
  CodexAbnormalReasoningRetryClientUsageAggregation,
  CodexAbnormalReasoningRetryDeliveryPolicy,
  CodexAbnormalReasoningRetryExhaustedBehavior,
  CodexAbnormalReasoningRetryFallbackPolicy,
  CodexAbnormalReasoningRetryHedgedRetryMode,
  DisableImageGenerationMode,
  PayloadFilterRule,
  PayloadReplaceRule,
  PayloadHeaderEntry,
  PayloadParamEntry,
  PayloadParamValueType,
  PayloadRule,
  PluginStoreAuthApplyTo,
  PluginStoreAuthRule,
  PluginStoreAuthType,
  RoutingStrategy,
  VisualConfigValues,
  VisualConfigValidationErrors,
  PayloadParamValidationErrorCode,
} from '@/types/visualConfig';
import { DEFAULT_VISUAL_VALUES, isPayloadReplaceRole } from '@/types/visualConfig';
import { useAuthStore } from '@/stores/useAuthStore';
import {
  parseReasoningEffortRules,
  syncReasoningEffortRules,
  validReasoningEffortRules,
} from '@/components/config/reasoningEffort';

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

const SENSITIVE_REPLACEMENT_FIELDS = [
  ['antigravitySensitiveWordsReplace', 'antigravity', 'sensitive-words-replace'],
  ['devinSensitiveWordsReplace', 'devin', 'sensitive-words-replace'],
  ['antigravitySensitivePatternsReplace', 'antigravity', 'sensitive-patterns-replace'],
  ['devinSensitivePatternsReplace', 'devin', 'sensitive-patterns-replace'],
] as const;

type SensitivePatternReplacement =
  VisualConfigValues['antigravitySensitivePatternsReplace'][number];

function parseSensitiveWordsReplace(raw: unknown) {
  return literalDraftFromMap(Object.fromEntries(
    Object.entries(asRecord(raw) ?? {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  ));
}

function parseSensitivePatternsReplace(raw: unknown): SensitivePatternReplacement[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, sourceIndex) => {
    const rule = asRecord(item);
    // RE2 validation belongs to the backend; never trim regexes or replacement text.
    return typeof rule?.pattern === 'string' && typeof rule.replacement === 'string'
      ? [{ pattern: rule.pattern, replacement: rule.replacement, sourceIndex }]
      : [];
  });
}

function withoutEditorIds(value: unknown): string {
  return JSON.stringify(value, (key, item) => key === 'id' || key === 'fresh' ? undefined : item);
}

function extractApiKeyValue(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }

  const record = asRecord(raw);
  if (!record) return null;

  const candidates = [record['api-key'], record.apiKey, record.key, record.Key];
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed) return trimmed;
    }
  }

  return null;
}

function parseApiKeysText(raw: unknown): string {
  if (!Array.isArray(raw)) return '';

  const keys: string[] = [];
  for (const item of raw) {
    const key = extractApiKeyValue(item);
    if (key) keys.push(key);
  }
  return keys.join('\n');
}

function resolveApiKeysText(parsed: Record<string, unknown>): string {
  if (Object.prototype.hasOwnProperty.call(parsed, 'api-keys')) {
    return parseApiKeysText(parsed['api-keys']);
  }

  const auth = asRecord(parsed.auth);
  const providers = asRecord(auth?.providers);
  const configApiKeyProvider = asRecord(providers?.['config-api-key']);
  if (!configApiKeyProvider) return '';

  if (Object.prototype.hasOwnProperty.call(configApiKeyProvider, 'api-key-entries')) {
    return parseApiKeysText(configApiKeyProvider['api-key-entries']);
  }

  return parseApiKeysText(configApiKeyProvider['api-keys']);
}

type YamlDocument = ReturnType<typeof parseDocument>;
type YamlPath = string[];

function docHas(doc: YamlDocument, path: YamlPath): boolean {
  return doc.hasIn(path);
}

function ensureMapInDoc(doc: YamlDocument, path: YamlPath): void {
  const existing = doc.getIn(path, true);
  if (isMap(existing)) return;
  // Use a YAML node here; plain objects are not treated as collections by subsequent `setIn`.
  doc.setIn(path, doc.createNode({}));
}

function deleteIfMapEmpty(doc: YamlDocument, path: YamlPath): void {
  const value = doc.getIn(path, true);
  if (!isMap(value)) return;
  if (value.items.length === 0) doc.deleteIn(path);
}

function setBooleanInDoc(doc: YamlDocument, path: YamlPath, value: boolean): void {
  doc.setIn(path, value);
}

function setStringInDoc(doc: YamlDocument, path: YamlPath, value: unknown): void {
  const safe = typeof value === 'string' ? value : '';
  const trimmed = safe.trim();
  if (trimmed !== '') {
    doc.setIn(path, safe);
    return;
  }
  // Preserve existing empty-string keys to avoid dropping template blocks/comments.
  // Only keep the key when it already exists in the YAML.
  if (docHas(doc, path)) {
    doc.setIn(path, '');
  }
}

function setStringListInDoc(doc: YamlDocument, path: YamlPath, values: string[]): void {
  const nextValues = values.map((value) => value.trim()).filter(Boolean);
  if (nextValues.length > 0) {
    doc.setIn(path, nextValues);
    return;
  }
  if (docHas(doc, path)) doc.deleteIn(path);
}

function setIntListFromStringsInDoc(doc: YamlDocument, path: YamlPath, values: string[]): void {
  const nextValues = values
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => Number(value))
    .filter((value) => Number.isSafeInteger(value) && value >= 0);
  if (nextValues.length > 0) {
    doc.setIn(path, nextValues);
    return;
  }
  if (docHas(doc, path)) doc.deleteIn(path);
}

function setIntFromStringInDoc(doc: YamlDocument, path: YamlPath, value: unknown): void {
  const safe = typeof value === 'string' ? value : '';
  const trimmed = safe.trim();
  if (trimmed === '') {
    if (docHas(doc, path)) doc.deleteIn(path);
    return;
  }

  if (!getSafeIntegerError(trimmed)) doc.setIn(path, Number(trimmed));
}

function setDisableImageGenerationInDoc(
  doc: YamlDocument,
  path: YamlPath,
  value: DisableImageGenerationMode
): void {
  if (value === 'chat' || value === 'passthrough') {
    doc.setIn(path, value);
    return;
  }

  if (value === 'true') {
    doc.setIn(path, true);
    return;
  }

  if (docHas(doc, path)) doc.setIn(path, false);
}

function parseCodexAbnormalReasoningRetryExhaustedBehavior(
  value: unknown
): CodexAbnormalReasoningRetryExhaustedBehavior {
  if (typeof value !== 'string') return 'error';
  const normalized = value.trim().toLowerCase();
  return normalized === 'pass-through' || normalized === 'passthrough' ? 'pass-through' : 'error';
}

function parseCodexAbnormalReasoningRetryAction(
  value: unknown,
  enabled: unknown
): CodexAbnormalReasoningRetryAction {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase().replace(/_/g, '-');
    if (normalized === 'retry') return 'retry';
    if (normalized === 'observe-only' || normalized === 'observe') return 'observe-only';
    if (normalized === 'disabled' || normalized === 'disable' || normalized === 'off') {
      return 'disabled';
    }
  }
  return readConfigBoolean(enabled) ? 'retry' : 'disabled';
}

function parseCodexAbnormalReasoningRetryClientUsageAggregation(
  value: unknown
): CodexAbnormalReasoningRetryClientUsageAggregation {
  if (typeof value !== 'string') return 'delivered-only';
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  if (normalized === 'sum') return 'sum';
  if (normalized === 'sum-with-delivered-total') return 'sum-with-delivered-total';
  return 'delivered-only';
}

function parseCodexAbnormalReasoningRetryDeliveryPolicy(
  value: unknown
): CodexAbnormalReasoningRetryDeliveryPolicy {
  if (typeof value !== 'string') return 'best-non-special';
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  if (normalized === 'first-non-special') return 'first-non-special';
  if (normalized === 'max-output') return 'max-output';
  if (normalized === 'latest') return 'latest';
  return 'best-non-special';
}

function parseCodexAbnormalReasoningRetryFallbackPolicy(
  value: unknown
): CodexAbnormalReasoningRetryFallbackPolicy {
  if (typeof value !== 'string') return 'best-special';
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  if (normalized === 'max-output-special') return 'max-output-special';
  if (normalized === 'latest-special') return 'latest-special';
  return 'best-special';
}

function parseCodexAbnormalReasoningRetryHedgedRetryMode(
  value: unknown
): CodexAbnormalReasoningRetryHedgedRetryMode {
  if (typeof value !== 'string') return 'quality';
  const normalized = value.trim().toLowerCase();
  return normalized === 'speed' ? 'speed' : 'quality';
}

const PAYLOAD_DIRTY_FIELDS = [
  'payloadDefaultRules',
  'payloadDefaultRawRules',
  'payloadOverrideRules',
  'payloadOverrideRawRules',
  'payloadFilterRules',
  'payloadReplaceRules',
] as const;

type PayloadDirtyField = (typeof PAYLOAD_DIRTY_FIELDS)[number];
const PAYLOAD_SECTIONS: Record<PayloadDirtyField, string> = {
  payloadDefaultRules: 'default',
  payloadDefaultRawRules: 'default-raw',
  payloadOverrideRules: 'override',
  payloadOverrideRawRules: 'override-raw',
  payloadFilterRules: 'filter',
  payloadReplaceRules: 'replace',
};

export class VisualConfigApplyError extends Error {
  constructor(
    readonly code: 'visual_payload_conflict' | 'visual_apply_failed' | 'visual.validation.unsafe_integer_use_source'
  ) {
    super(code);
    this.name = 'VisualConfigApplyError';
  }
}

// 不比较源码 offset/缩进，但保留节点顺序、未知字段、注释和 anchor 身份。
function payloadNodeIdentity(node: unknown): unknown {
  if (!isNode(node)) return node;
  const metadata = [node.comment, node.commentBefore, node.anchor, node.tag];
  if (isAlias(node)) return ['alias', metadata, node.source];
  if (isMap(node)) {
    return [
      'map',
      metadata,
      node.items.map((pair) => [payloadNodeIdentity(pair.key), payloadNodeIdentity(pair.value)]),
    ];
  }
  if (isSeq(node)) return ['seq', metadata, node.items.map(payloadNodeIdentity)];
  return ['scalar', metadata, node.value];
}

function snapshotPayloadSections(
  doc: YamlDocument,
  payload: Record<string, unknown> | null
): Record<PayloadDirtyField, string> {
  return Object.fromEntries(
    PAYLOAD_DIRTY_FIELDS.map((field) => {
      const section = PAYLOAD_SECTIONS[field];
      // resolved value 也参与比较，捕获定义在该子树之外的 anchor 被修改的情况。
      return [
        field,
        JSON.stringify([
          payloadNodeIdentity(doc.getIn(['payload', section], true)),
          payload?.[section],
        ]),
      ];
    })
  ) as Record<PayloadDirtyField, string>;
}

const CODEX_QUOTA_FIELDS = [
  ['codexRateLimitContinuityEnabled', 'rate-limit-continuity', 'enabled'],
  ['codexLunaReserveEnabled', 'luna-reserve', 'enabled'],
  ['codexLunaReserveAutoFallback', 'luna-reserve', 'auto-fallback'],
] as const;

// codex.outbound visual fields: [field, YAML key under codex.outbound, accepted-value check].
const CODEX_OUTBOUND_FIELDS: ReadonlyArray<
  readonly [
    (
      | 'codexOutboundTransport'
      | 'codexOutboundWebsocketThresholdBytes'
      | 'codexOutboundRequestCompression'
      | 'codexOutboundAcceptEncoding'
    ),
    string,
    (value: string) => boolean,
  ]
> = [
  ['codexOutboundTransport', 'transport', isCodexOutboundTransport],
  ['codexOutboundWebsocketThresholdBytes', 'websocket-threshold-bytes', () => true],
  ['codexOutboundRequestCompression', 'request-compression', isCodexOutboundRequestCompression],
  ['codexOutboundAcceptEncoding', 'accept-encoding', isCodexOutboundAcceptEncoding],
];

const CODEX_ABNORMAL_REASONING_RETRY_DIRTY_FIELDS = [
  'codexAbnormalReasoningRetryAction',
  'codexAbnormalReasoningRetryEnabled',
  'codexAbnormalReasoningRetryModelContains',
  'codexAbnormalReasoningRetryReasoningEfforts',
  'codexAbnormalReasoningRetryReasoningTokens',
  'codexAbnormalReasoningRetryAuthKinds',
  'codexAbnormalReasoningRetryAuthIds',
  'codexAbnormalReasoningRetryStreamBuffer',
  'codexAbnormalReasoningRetryStreamBufferMaxBytes',
  'codexAbnormalReasoningRetryMaxRetries',
  'codexAbnormalReasoningRetryExhaustedBehavior',
  'codexAbnormalReasoningRetryClientUsageAggregation',
  'codexAbnormalReasoningRetryDeliveryPolicy',
  'codexAbnormalReasoningRetryFallbackPolicy',
  'codexAbnormalReasoningRetryHedgedRetryEnabled',
  'codexAbnormalReasoningRetryHedgedRetryMode',
  'codexAbnormalReasoningRetryHedgeDelayMs',
  'codexAbnormalReasoningRetryRequireDistinctAuth',
] as const;

function hasPayloadDirtyFields(dirtyFields: Set<string>): boolean {
  return PAYLOAD_DIRTY_FIELDS.some((field) => dirtyFields.has(field));
}

function hasCodexAbnormalReasoningRetryDirtyFields(dirtyFields: Set<string>): boolean {
  return CODEX_ABNORMAL_REASONING_RETRY_DIRTY_FIELDS.some((field) => dirtyFields.has(field));
}

function getNonNegativeIntegerError(value: string): 'non_negative_integer' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (getIntegerError(trimmed)) return 'non_negative_integer';
  return Number(trimmed) >= 0 ? undefined : 'non_negative_integer';
}

function getIntegerError(value: string): 'integer' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return /^-?\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed)) ? undefined : 'integer';
}

function getNonNegativeIntegerListError(values: string[]): 'non_negative_integer' | undefined {
  return values.some((value) => getNonNegativeIntegerError(value))
    ? 'non_negative_integer'
    : undefined;
}

function getPortError(value: string): 'port_range' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return 'port_range';
  const parsed = Number(trimmed);
  return parsed >= 1 && parsed <= 65535 ? undefined : 'port_range';
}

function getRedisRetentionError(value: string): 'integer_range_1_3600' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^\d+$/.test(trimmed)) return 'integer_range_1_3600';
  const parsed = Number(trimmed);
  return parsed >= 1 && parsed <= 3600 ? undefined : 'integer_range_1_3600';
}

export function getSafeIntegerError(
  value: string
): 'integer' | 'unsafe_integer_use_source' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!/^[+-]?\d+$/.test(trimmed)) return 'integer';
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? undefined : 'unsafe_integer_use_source';
}

function getCatalogSourceError(value: string): 'invalid_catalog_source' | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'http:' || url.protocol === 'https:') return undefined;
    } catch {
      return 'invalid_catalog_source';
    }
  }
  if (trimmed.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(trimmed)) return undefined;
  return 'invalid_catalog_source';
}

export function getVisualConfigValidationErrors(
  values: VisualConfigValues,
  changedFields?: ReadonlySet<string>
): VisualConfigValidationErrors {
  const dirtyFields = changedFields ?? new Set<string>();
  return {
    ...validateCoreFields(values, dirtyFields),
    ...flowControlValidation(values, dirtyFields),
    antigravitySensitiveWordsReplace:
      dirtyFields.has('antigravitySensitiveWordsReplace') &&
      serializeLiteralDraft(values.antigravitySensitiveWordsReplace) === null
        ? 'sensitive_replacements_invalid'
        : undefined,
    devinSensitiveWordsReplace:
      dirtyFields.has('devinSensitiveWordsReplace') &&
      serializeLiteralDraft(values.devinSensitiveWordsReplace) === null
        ? 'sensitive_replacements_invalid'
        : undefined,
    antigravitySensitivePatternsReplace:
      dirtyFields.has('antigravitySensitivePatternsReplace') &&
      values.antigravitySensitivePatternsReplace.some((rule) => !rule.pattern.trim())
        ? 'sensitive_replacements_invalid'
        : undefined,
    devinSensitivePatternsReplace:
      dirtyFields.has('devinSensitivePatternsReplace') &&
      values.devinSensitivePatternsReplace.some((rule) => !rule.pattern.trim())
        ? 'sensitive_replacements_invalid'
        : undefined,
    reasoningEffortRules:
      dirtyFields.has('reasoningEffortRules') && !validReasoningEffortRules(values.reasoningEffortRules)
        ? 'reasoning_effort_rules'
        : undefined,
    port: getPortError(values.port),
    maxRequestBodyBytes:
      !changedFields || changedFields.has('maxRequestBodyBytes')
        ? getSafeIntegerError(values.maxRequestBodyBytes)
        : undefined,
    tlsHandshakeTimeoutSeconds: getIntegerError(values.tlsHandshakeTimeoutSeconds),
    modelsCatalog: getCatalogSourceError(values.modelsCatalog),
    modelsCodexCatalog: getCatalogSourceError(values.modelsCodexCatalog),
    modelsDevinCatalog: getCatalogSourceError(values.modelsDevinCatalog),
    errorLogsMaxFiles: getNonNegativeIntegerError(values.errorLogsMaxFiles),
    logsMaxTotalSizeMb: getNonNegativeIntegerError(values.logsMaxTotalSizeMb),
    redisUsageQueueRetentionSeconds: getRedisRetentionError(values.redisUsageQueueRetentionSeconds),
    requestRetry: getNonNegativeIntegerError(values.requestRetry),
    maxRetryCredentials: getIntegerError(values.maxRetryCredentials),
    maxRetryInterval: getIntegerError(values.maxRetryInterval),
    transientErrorCooldownSeconds: getIntegerError(values.transientErrorCooldownSeconds),
    authAutoRefreshWorkers: getIntegerError(values.authAutoRefreshWorkers),
    codexAbnormalReasoningRetryMaxRetries: getNonNegativeIntegerError(
      values.codexAbnormalReasoningRetryMaxRetries
    ),
    codexAbnormalReasoningRetryStreamBufferMaxBytes: getNonNegativeIntegerError(
      values.codexAbnormalReasoningRetryStreamBufferMaxBytes
    ),
    codexOutboundWebsocketThresholdBytes: getNonNegativeIntegerError(
      values.codexOutboundWebsocketThresholdBytes
    ),
    codexAbnormalReasoningRetryHedgeDelayMs: getNonNegativeIntegerError(
      values.codexAbnormalReasoningRetryHedgeDelayMs
    ),
    codexAbnormalReasoningRetryReasoningTokens: getNonNegativeIntegerListError(
      values.codexAbnormalReasoningRetryReasoningTokens
    ),
    'streaming.keepaliveSeconds': getIntegerError(values.streaming.keepaliveSeconds),
    'streaming.bootstrapRetries': getIntegerError(values.streaming.bootstrapRetries),
    'streaming.nonstreamKeepaliveInterval': getIntegerError(
      values.streaming.nonstreamKeepaliveInterval
    ),
  };
}

export function getPayloadParamValidationError(
  param: PayloadParamEntry
): PayloadParamValidationErrorCode | undefined {
  const trimmedValue = param.value.trim();

  switch (param.valueType) {
    case 'number': {
      if (!trimmedValue) return 'payload_invalid_number';
      const parsed = Number(trimmedValue);
      return Number.isFinite(parsed) ? undefined : 'payload_invalid_number';
    }
    case 'boolean': {
      const normalized = trimmedValue.toLowerCase();
      return normalized === 'true' || normalized === 'false'
        ? undefined
        : 'payload_invalid_boolean';
    }
    case 'json': {
      if (!trimmedValue) return 'payload_invalid_json';
      try {
        JSON.parse(param.value);
        return undefined;
      } catch {
        return 'payload_invalid_json';
      }
    }
    default:
      return undefined;
  }
}

function isValidPayloadExecutionPath(value: string): boolean {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('//')) return false;
  if (value.length > 1 && value.endsWith('/')) return false;
  if (/[*?#%\\\s]/.test(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  const segments = value.slice(1).split('/');
  return !segments.some((segment) => segment === '.' || segment === '..');
}

export function getPayloadRequestPathsValidationError(
  requestPaths: string[] | undefined
): 'payload_invalid_request_paths' | undefined {
  if (requestPaths === undefined) return undefined;
  const normalized = requestPaths.map((item) => item.trim()).filter(Boolean);
  if (normalized.length === 0) return 'payload_invalid_request_paths';
  return normalized.every(isValidPayloadExecutionPath)
    ? undefined
    : 'payload_invalid_request_paths';
}

function hasPayloadParamValidationErrors(rules: PayloadRule[]): boolean {
  return rules.some(
    (rule) =>
      rule.params.some((param) => Boolean(getPayloadParamValidationError(param))) ||
      rule.models.some(
        (model) =>
          Boolean(getPayloadRequestPathsValidationError(model.requestPaths)) ||
          (model.match ?? []).some((param) => Boolean(getPayloadParamValidationError(param))) ||
          (model.notMatch ?? []).some((param) => Boolean(getPayloadParamValidationError(param)))
      )
  );
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function arePayloadModelEntriesEqual(
  left: PayloadRule['models'],
  right: PayloadRule['models']
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.protocol !== b.protocol ||
      a.scope !== b.scope ||
      a.authKind !== b.authKind ||
      JSON.stringify(a.requestPaths) !== JSON.stringify(b.requestPaths) ||
      a.fromProtocol !== b.fromProtocol
    ) {
      return false;
    }
    if (!arePayloadHeaderEntriesEqual(a.headers, b.headers)) return false;
    if (!arePayloadParamEntriesEqual(a.match ?? [], b.match ?? [])) return false;
    if (!arePayloadParamEntriesEqual(a.notMatch ?? [], b.notMatch ?? [])) return false;
    if (!areStringArraysEqual(a.exist, b.exist)) return false;
    if (!areStringArraysEqual(a.notExist, b.notExist)) return false;
  }
  return true;
}

function arePayloadParamEntriesEqual(
  left: PayloadRule['params'],
  right: PayloadRule['params']
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (a.id !== b.id || a.path !== b.path || a.valueType !== b.valueType || a.value !== b.value) {
      return false;
    }
  }
  return true;
}

function arePayloadHeaderEntriesEqual(
  left: PayloadHeaderEntry[] | undefined,
  right: PayloadHeaderEntry[] | undefined
): boolean {
  const leftEntries = left ?? [];
  const rightEntries = right ?? [];
  if (leftEntries === rightEntries) return true;
  if (leftEntries.length !== rightEntries.length) return false;
  for (let i = 0; i < leftEntries.length; i += 1) {
    const a = leftEntries[i];
    const b = rightEntries[i];
    if (!a || !b) return false;
    if (a.id !== b.id || a.name !== b.name || a.value !== b.value) return false;
  }
  return true;
}

function areStringArraysEqual(left: string[] | undefined, right: string[] | undefined): boolean {
  const leftItems = left ?? [];
  const rightItems = right ?? [];
  if (leftItems === rightItems) return true;
  if (leftItems.length !== rightItems.length) return false;
  for (let i = 0; i < leftItems.length; i += 1) {
    if (leftItems[i] !== rightItems[i]) return false;
  }
  return true;
}

function arePluginStoreAuthRulesEqual(
  left: PluginStoreAuthRule[] | undefined,
  right: PluginStoreAuthRule[] | undefined
): boolean {
  const leftItems = left ?? [];
  const rightItems = right ?? [];
  if (leftItems === rightItems) return true;
  if (leftItems.length !== rightItems.length) return false;
  for (let i = 0; i < leftItems.length; i += 1) {
    const a = leftItems[i];
    const b = rightItems[i];
    if (!a || !b) return false;
    if (
      a.id !== b.id ||
      a.match !== b.match ||
      a.type !== b.type ||
      a.tokenEnv !== b.tokenEnv ||
      a.usernameEnv !== b.usernameEnv ||
      a.passwordEnv !== b.passwordEnv ||
      a.headerName !== b.headerName ||
      a.headerValueEnv !== b.headerValueEnv ||
      a.allowInsecure !== b.allowInsecure ||
      !areStringArraysEqual(a.applyTo, b.applyTo)
    ) {
      return false;
    }
  }
  return true;
}

function arePayloadRulesEqual(left: PayloadRule[], right: PayloadRule[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (a.id !== b.id) return false;
    if (!arePayloadModelEntriesEqual(a.models, b.models)) return false;
    if (!arePayloadParamEntriesEqual(a.params, b.params)) return false;
  }
  return true;
}

function arePayloadFilterRulesEqual(
  left: PayloadFilterRule[],
  right: PayloadFilterRule[]
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) return false;
    if (a.id !== b.id) return false;
    if (!arePayloadModelEntriesEqual(a.models, b.models)) return false;
    if (a.params.length !== b.params.length) return false;
    for (let j = 0; j < a.params.length; j += 1) {
      if (a.params[j] !== b.params[j]) return false;
    }
  }
  return true;
}

function parsePayloadParamValue(raw: unknown): { valueType: PayloadParamValueType; value: string } {
  if (typeof raw === 'number') {
    return { valueType: 'number', value: String(raw) };
  }

  if (typeof raw === 'boolean') {
    return { valueType: 'boolean', value: String(raw) };
  }

  if (raw === null || typeof raw === 'object') {
    try {
      const json = JSON.stringify(raw, null, 2);
      return { valueType: 'json', value: json ?? 'null' };
    } catch {
      return { valueType: 'json', value: String(raw) };
    }
  }

  return { valueType: 'string', value: String(raw ?? '') };
}

function parseRawPayloadParamValue(raw: unknown): string {
  if (typeof raw === 'string') return raw;

  try {
    const json = JSON.stringify(raw, null, 2);
    return json ?? '';
  } catch {
    return String(raw ?? '');
  }
}

function parsePayloadProtocol(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return raw.trim() ? raw : undefined;
}

export function parseRoutingStrategy(raw: unknown): RoutingStrategy {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (['weighted-round-robin', 'weightedroundrobin', 'wrr'].includes(normalized)) {
    return 'weighted-round-robin';
  }
  if (['fill-first', 'fillfirst', 'ff'].includes(normalized)) return 'fill-first';
  return 'round-robin';
}

function parsePayloadModelScope(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return raw.trim() ? raw : undefined;
}

function parseDisableImageGenerationMode(raw: unknown): DisableImageGenerationMode {
  if (raw === true) return 'true';
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true') return 'true';
    if (normalized === 'chat') return 'chat';
    if (normalized === 'passthrough') return 'passthrough';
  }
  return 'false';
}

function parsePayloadHeaders(raw: unknown, idPrefix: string): PayloadHeaderEntry[] {
  const record = asRecord(raw);
  if (!record) return [];

  return Object.entries(record).map(([name, value], index) => ({
    id: `${idPrefix}-header-${index}`,
    name,
    value: String(value ?? ''),
  }));
}

function parsePayloadConditions(raw: unknown, idPrefix: string): PayloadParamEntry[] {
  if (!Array.isArray(raw)) return [];

  const entries: PayloadParamEntry[] = [];
  raw.forEach((item, itemIndex) => {
    const record = asRecord(item);
    if (!record) {
      if (typeof item === 'string') {
        entries.push({
          id: `${idPrefix}-condition-${itemIndex}-0`,
          path: item,
          valueType: 'string',
          value: '',
        });
      }
      return;
    }

    Object.entries(record).forEach(([path, value], valueIndex) => {
      const parsedValue = parsePayloadParamValue(value);
      entries.push({
        id: `${idPrefix}-condition-${itemIndex}-${valueIndex}`,
        path,
        valueType: parsedValue.valueType,
        value: parsedValue.value,
      });
    });
  });

  return entries;
}

function parseStringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.map((item) => String(item ?? '').trim()).filter(Boolean) : [];
}

function parseStringListWithDefault(raw: unknown, fallback: string[]): string[] {
  return Array.isArray(raw) ? parseStringList(raw) : [...fallback];
}

function parseReasoningTokensWithDefault(raw: unknown, fallback: string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  return raw.map((item) => String(item ?? '').trim()).filter(Boolean);
}

function parsePluginStoreSources(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];

  const sources: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) sources.push(trimmed);
      continue;
    }

    const record = asRecord(item);
    const url = record?.url ?? record?.source_url;
    if (typeof url === 'string') {
      const trimmed = url.trim();
      if (trimmed) sources.push(trimmed);
    }
  }
  return sources;
}

const PLUGIN_STORE_AUTH_TYPES: PluginStoreAuthType[] = [
  'none',
  'bearer',
  'basic',
  'header',
  'github-token',
];
const PLUGIN_STORE_AUTH_APPLY_TO: PluginStoreAuthApplyTo[] = ['registry', 'metadata', 'artifact'];

function parsePluginStoreAuthType(raw: unknown): PluginStoreAuthType {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase();
  return PLUGIN_STORE_AUTH_TYPES.includes(value as PluginStoreAuthType)
    ? (value as PluginStoreAuthType)
    : 'none';
}

function parsePluginStoreAuthApplyTo(raw: unknown): PluginStoreAuthApplyTo[] {
  return parseStringList(raw)
    .map((item) => item.toLowerCase())
    .filter((item): item is PluginStoreAuthApplyTo =>
      PLUGIN_STORE_AUTH_APPLY_TO.includes(item as PluginStoreAuthApplyTo)
    );
}

function parsePluginStoreAuthRules(raw: unknown): PluginStoreAuthRule[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, index): PluginStoreAuthRule | null => {
      const record = asRecord(item);
      if (!record) return null;
      const match = typeof record.match === 'string' ? record.match : '';
      const rule: PluginStoreAuthRule = {
        id: `plugin-store-auth-${index}`,
        match,
        applyTo: parsePluginStoreAuthApplyTo(record['apply-to'] ?? record.apply_to),
        type: parsePluginStoreAuthType(record.type),
        tokenEnv: typeof record['token-env'] === 'string' ? record['token-env'] : '',
        usernameEnv: typeof record['username-env'] === 'string' ? record['username-env'] : '',
        passwordEnv: typeof record['password-env'] === 'string' ? record['password-env'] : '',
        headerName: typeof record['header-name'] === 'string' ? record['header-name'] : '',
        headerValueEnv:
          typeof record['header-value-env'] === 'string' ? record['header-value-env'] : '',
        allowInsecure: readConfigBoolean(record['allow-insecure'] ?? record.allow_insecure),
      };
      return rule.match.trim() ||
        rule.type !== 'none' ||
        rule.applyTo.length > 0 ||
        rule.tokenEnv.trim() ||
        rule.usernameEnv.trim() ||
        rule.passwordEnv.trim() ||
        rule.headerName.trim() ||
        rule.headerValueEnv.trim() ||
        rule.allowInsecure
        ? rule
        : null;
    })
    .filter((rule): rule is PluginStoreAuthRule => Boolean(rule));
}

function deleteLegacyApiKeysProvider(doc: YamlDocument): void {
  if (docHas(doc, ['auth', 'providers', 'config-api-key', 'api-key-entries'])) {
    doc.deleteIn(['auth', 'providers', 'config-api-key', 'api-key-entries']);
  }
  if (docHas(doc, ['auth', 'providers', 'config-api-key', 'api-keys'])) {
    doc.deleteIn(['auth', 'providers', 'config-api-key', 'api-keys']);
  }
  deleteIfMapEmpty(doc, ['auth', 'providers', 'config-api-key']);
  deleteIfMapEmpty(doc, ['auth', 'providers']);
  deleteIfMapEmpty(doc, ['auth']);
}

function parsePayloadModelEntries(raw: unknown, idPrefix: string): PayloadRule['models'] {
  if (!Array.isArray(raw)) return [];

  return raw.map((model, modelIndex) => {
    const modelRecord = asRecord(model);
    const nameRaw =
      typeof model === 'string' ? model : (modelRecord?.name ?? modelRecord?.id ?? '');
    const name = typeof nameRaw === 'string' ? nameRaw : String(nameRaw ?? '');
    const modelId = `${idPrefix}-${modelIndex}`;

    return {
      id: modelId,
      name,
      protocol: parsePayloadProtocol(modelRecord?.protocol),
      scope: parsePayloadModelScope(modelRecord?.scope),
      authKind: parsePayloadProtocol(modelRecord?.['auth-kind']),
      requestPaths: Array.isArray(modelRecord?.['request-paths']) ? parseStringList(modelRecord['request-paths']) : undefined,
      fromProtocol: parsePayloadProtocol(modelRecord?.['from-protocol']),
      headers: parsePayloadHeaders(modelRecord?.headers, modelId),
      match: parsePayloadConditions(modelRecord?.match, `${modelId}-match`),
      notMatch: parsePayloadConditions(modelRecord?.['not-match'], `${modelId}-not-match`),
      exist: parseStringList(modelRecord?.exist),
      notExist: parseStringList(modelRecord?.['not-exist']),
    };
  });
}

/** Returns translation leaf codes. Literal operands are deliberately never trimmed. */
export function getPayloadReplaceValidationError(rule: PayloadReplaceRule): string | undefined {
  const { role, all, paths } = rule.target;
  const positions = rule.target.positions.trim();
  if (paths !== undefined) {
    if (role || all || positions || !paths.length || paths.some((path) => !path.trim())) {
      return 'payload_replace_invalid_paths';
    }
  } else {
    if (!isPayloadReplaceRole(role)) return 'payload_replace_invalid_target';
    if (
      all
        ? Boolean(positions)
        : positions
            .split(',')
            .some(
              (position) =>
                !/^\d+$/.test(position.trim()) ||
                !Number.isSafeInteger(Number(position)) ||
                Number(position) < 1
            )
    )
      return 'payload_replace_invalid_positions';
  }
  if (
    !rule.models.length ||
    rule.models.some(
      (model) =>
        !model.name.trim() ||
        Boolean(getPayloadRequestPathsValidationError(model.requestPaths)) ||
        [...(model.match ?? []), ...(model.notMatch ?? [])].some(
          (entry) => !entry.path.trim() || Boolean(getPayloadParamValidationError(entry))
        )
    )
  )
    return 'payload_replace_invalid_models';
  if (
    rule.invalid ||
    !rule.replacements.length ||
    rule.replacements.some((entry) => !entry.regex && !entry.from)
  ) {
    return 'payload_replace_invalid_replacements';
  }
  return undefined;
}

export function hasDirtyPayloadValidationErrors(
  values: Pick<
    VisualConfigValues,
    | 'payloadReplaceRules'
    | 'payloadDefaultRules'
    | 'payloadDefaultRawRules'
    | 'payloadOverrideRules'
    | 'payloadOverrideRawRules'
    | 'payloadFilterRules'
  >,
  dirtyFields: ReadonlySet<string>
): boolean {
  return (
    (dirtyFields.has('payloadReplaceRules') &&
      values.payloadReplaceRules.some((rule) =>
        Boolean(getPayloadReplaceValidationError(rule))
      )) ||
    (dirtyFields.has('payloadDefaultRules') &&
      hasPayloadParamValidationErrors(values.payloadDefaultRules)) ||
    (dirtyFields.has('payloadDefaultRawRules') &&
      hasPayloadParamValidationErrors(values.payloadDefaultRawRules)) ||
    (dirtyFields.has('payloadOverrideRules') &&
      hasPayloadParamValidationErrors(values.payloadOverrideRules)) ||
    (dirtyFields.has('payloadOverrideRawRules') &&
      hasPayloadParamValidationErrors(values.payloadOverrideRawRules)) ||
    (dirtyFields.has('payloadFilterRules') &&
      values.payloadFilterRules.some((rule) =>
        rule.models.some((model) => Boolean(getPayloadRequestPathsValidationError(model.requestPaths)))
      ))
  );
}

// JS object keys and numbers lose YAML source types (e.g. true and 1.0).
// Match PayloadReplacement.UnmarshalYAML and PayloadReplaceTarget.UnmarshalYAML
// before accepting the normalized values below.
function parsePayloadReplaceRules(raw: unknown, document: YamlDocument): PayloadReplaceRule[] {
  const resolve = (node: unknown): unknown => (isAlias(node) ? node.resolve(document) : node);
  const get = (node: unknown, key: string): unknown => {
    const map = resolve(node);
    return isMap(map) ? resolve(map.get(key, true)) : undefined;
  };
  const rules = get(get(document.contents, 'payload'), 'replace');
  const isStringOperand = (node: unknown) => {
    const scalar = resolve(node);
    return (
      isScalar(scalar) &&
      typeof scalar.value === 'string' &&
      (!scalar.tag || scalar.tag === 'tag:yaml.org,2002:str')
    );
  };
  const isIntegerPosition = (node: unknown) => {
    const scalar = resolve(node);
    if (!isScalar(scalar)) return false;
    if (scalar.tag) return scalar.tag === 'tag:yaml.org,2002:int';
    // Implicit tags are not retained on Scalar.tag. Consult the same schema
    // used by the parser rather than inferring !!int from Number.isInteger.
    return document.schema.tags.some(
      (tag) =>
        tag.tag === 'tag:yaml.org,2002:int' && 'test' in tag && tag.test?.test(scalar.source ?? '')
    );
  };
  if (raw === undefined) return [];
  return (Array.isArray(raw) ? raw : [raw]).map((item, index) => {
    const record = asRecord(item);
    const target = asRecord(record?.target);
    let invalid = !Array.isArray(raw) || !record || !target;
    if (target?.all != null && typeof target.all !== 'boolean') invalid = true;
    if (
      target?.positions != null &&
      (!Array.isArray(target.positions) ||
        target.positions.some((value) => typeof value !== 'number' || !Number.isSafeInteger(value)))
    )
      invalid = true;
    const models = record?.models;
    if (
      !Array.isArray(models) ||
      models.some((value) => {
        const model = asRecord(value);
        if (!model || typeof model.name !== 'string') return true;
        for (const key of ['protocol', 'from-protocol', 'scope', 'auth-kind']) {
          if (model[key] != null && typeof model[key] !== 'string') return true;
        }
        for (const key of ['match', 'not-match']) {
          if (
            model[key] != null &&
            (!Array.isArray(model[key]) || model[key].some((condition) => !asRecord(condition)))
          )
            return true;
        }
        for (const key of ['exist', 'not-exist', 'request-paths']) {
          if (
            model[key] != null &&
            (!Array.isArray(model[key]) || model[key].some((path) => typeof path !== 'string'))
          )
            return true;
        }
        return (
          model.headers != null &&
          (!asRecord(model.headers) ||
            Object.values(asRecord(model.headers)!).some((value) => typeof value !== 'string'))
        );
      })
    )
      invalid = true;
    const ruleNode = isSeq(rules) ? resolve(rules.items[index]) : undefined;
    const replacementNodes = get(ruleNode, 'replacements');
    if (
      !isSeq(replacementNodes) ||
      replacementNodes.items.some((node) => {
        const entry = resolve(node);
        if (
          !isMap(entry) ||
          entry.items.some(({ key, value }) => !isStringOperand(key) || !isStringOperand(value))
        )
          return true;
        return (
          entry.items.length !== 1 &&
          !(
            entry.items.length === 2 &&
            mapPair(entry, 'pattern', document) &&
            mapPair(entry, 'replacement', document)
          )
        );
      })
    )
      invalid = true;
    const positionsNode = get(get(ruleNode, 'target'), 'positions');
    if (
      positionsNode != null &&
      !(isScalar(positionsNode) && positionsNode.value == null) &&
      (!isSeq(positionsNode) || positionsNode.items.some((node) => !isIntegerPosition(node)))
    ) {
      invalid = true;
    }
    const pathsNode = get(get(ruleNode, 'target'), 'paths');
    const rawPaths = target?.paths;
    const paths = Array.isArray(rawPaths)
      ? rawPaths.map((path) => (typeof path === 'string' ? path : ''))
      : rawPaths == null
        ? undefined
        : [];
    if (
      paths !== undefined &&
      (!isSeq(pathsNode) ||
        pathsNode.items.some((node) => !isStringOperand(node)) ||
        (target?.role != null && typeof target.role !== 'string') ||
        Boolean(target?.role) ||
        target?.all === true ||
        (Array.isArray(target?.positions) && target.positions.length > 0))
    )
      invalid = true;
    const replacements = record?.replacements;
    if (!Array.isArray(replacements)) invalid = true;
    return {
      id: `payload-replace-rule-${index}`,
      models: parsePayloadModelEntries(models, `replace-model-${index}`),
      target: {
        role: typeof target?.role === 'string' ? target.role : '',
        all: target?.all === true,
        positions: Array.isArray(target?.positions)
          ? target.positions.map(String).join(', ')
          : target?.positions == null
            ? ''
            : String(target.positions),
        ...(paths !== undefined && { paths }),
      },
      replacements: (Array.isArray(replacements) ? replacements : []).map((entry, entryIndex) => {
        const id = `replace-${index}-${entryIndex}`;
        const replacement = asRecord(entry);
        const pairs = Object.entries(replacement ?? {});
        if (
          pairs.length === 2 &&
          typeof replacement?.pattern === 'string' &&
          typeof replacement.replacement === 'string'
        ) {
          return { id, from: replacement.pattern, to: replacement.replacement, regex: true };
        }
        if (pairs.length !== 1 || typeof pairs[0]?.[1] !== 'string') invalid = true;
        return {
          id,
          from: pairs[0]?.[0] ?? '',
          to: typeof pairs[0]?.[1] === 'string' ? pairs[0][1] : '',
        };
      }),
      // Evaluated after mapping replacements, which can also flag malformed operands.
      invalid: invalid || undefined,
    };
  });
}

function parsePayloadRules(rules: unknown): PayloadRule[] {
  if (!Array.isArray(rules)) return [];

  return rules.map((rule, index) => {
    const record = asRecord(rule) ?? {};

    const models = parsePayloadModelEntries(record.models, `model-${index}`);

    const paramsRecord = asRecord(record.params);
    const params = paramsRecord
      ? Object.entries(paramsRecord).map(([path, value], pIndex) => {
          const parsedValue = parsePayloadParamValue(value);
          return {
            id: `param-${index}-${pIndex}`,
            path,
            valueType: parsedValue.valueType,
            value: parsedValue.value,
          };
        })
      : [];

    return { id: `payload-rule-${index}`, models, params };
  });
}

function parsePayloadFilterRules(rules: unknown): PayloadFilterRule[] {
  if (!Array.isArray(rules)) return [];

  return rules.map((rule, index) => {
    const record = asRecord(rule) ?? {};

    const models = parsePayloadModelEntries(record.models, `filter-model-${index}`);

    const paramsRaw = record.params;
    const params = Array.isArray(paramsRaw) ? paramsRaw.map(String) : [];

    return { id: `payload-filter-rule-${index}`, models, params };
  });
}

function parseRawPayloadRules(rules: unknown): PayloadRule[] {
  if (!Array.isArray(rules)) return [];

  return rules.map((rule, index) => {
    const record = asRecord(rule) ?? {};

    const models = parsePayloadModelEntries(record.models, `raw-model-${index}`);

    const paramsRecord = asRecord(record.params);
    const params = paramsRecord
      ? Object.entries(paramsRecord).map(([path, value], pIndex) => ({
          id: `raw-param-${index}-${pIndex}`,
          path,
          valueType: 'json' as const,
          value: parseRawPayloadParamValue(value),
        }))
      : [];

    return { id: `payload-raw-rule-${index}`, models, params };
  });
}

function serializePayloadParamEntryValue(param: PayloadParamEntry): unknown {
  if (param.valueType === 'number') {
    const num = Number(param.value);
    return Number.isFinite(num) ? num : param.value;
  }
  if (param.valueType === 'boolean') {
    return param.value === 'true';
  }
  if (param.valueType === 'json') {
    try {
      return JSON.parse(param.value);
    } catch {
      return param.value;
    }
  }
  return param.value;
}

function serializeStringListForYaml(items?: string[]): string[] {
  return (items ?? []).map((item) => item.trim()).filter(Boolean);
}

function serializePluginStoreAuthForYaml(
  rules: PluginStoreAuthRule[]
): Array<Record<string, unknown>> {
  return rules
    .map((rule) => {
      const match = rule.match.trim();
      if (!match) return null;
      const item: Record<string, unknown> = {
        match,
        type: rule.type,
      };
      const applyTo = serializeStringListForYaml(rule.applyTo);
      if (applyTo.length > 0) item['apply-to'] = applyTo;
      if (rule.tokenEnv.trim()) item['token-env'] = rule.tokenEnv.trim();
      if (rule.usernameEnv.trim()) item['username-env'] = rule.usernameEnv.trim();
      if (rule.passwordEnv.trim()) item['password-env'] = rule.passwordEnv.trim();
      if (rule.headerName.trim()) item['header-name'] = rule.headerName.trim();
      if (rule.headerValueEnv.trim()) item['header-value-env'] = rule.headerValueEnv.trim();
      if (rule.allowInsecure) item['allow-insecure'] = true;
      return item;
    })
    .filter((rule): rule is Record<string, unknown> => Boolean(rule));
}

function mapPair(map: YAMLMap, key: string, doc?: YamlDocument): Pair | undefined {
  return map.items.find((pair) => {
    const pairKey = doc && isAlias(pair.key) ? pair.key.resolve(doc) : pair.key;
    return pairKey !== undefined && String(isScalar(pairKey) ? pairKey.value : pairKey) === key;
  });
}

function preserveNodeComments(previous: Node | null | undefined, next: Node): Node {
  if (!previous) return next;
  next.comment = previous.comment;
  next.commentBefore = previous.commentBefore;
  next.spaceBefore = previous.spaceBefore;
  if (!isAlias(next)) next.anchor = previous.anchor;
  return next;
}

function setScalarValue(scalar: Scalar, value: unknown): void {
  if (scalar.tag && (typeof value !== 'string' || scalar.tag !== 'tag:yaml.org,2002:str')) {
    delete scalar.tag;
  }
  scalar.value = value;
}

function replacementTextChanged(node: unknown, previous: string | undefined, next: string): boolean {
  return previous !== next || (isScalar(node) && typeof node.value !== 'string');
}

// A regex field disappears when the entry becomes a literal pair. Keep its
// leading comments with the operand that survives the conversion.
function replacementFieldOperand(pair: Pair): unknown {
  const node = pair.value;
  if (isNode(node) && isNode(pair.key)) {
    const comments = [pair.key.commentBefore, pair.key.comment, node.commentBefore].filter(Boolean);
    if (comments.length) node.commentBefore = comments.join('\n');
    if (pair.key.spaceBefore) node.spaceBefore = true;
  }
  return node;
}

function setPairKey(doc: YamlDocument, pair: Pair, key: string): void {
  if (isScalar(pair.key)) {
    setScalarValue(pair.key, key);
    return;
  }
  const previous = pair.key && typeof pair.key === 'object' ? (pair.key as Node) : undefined;
  pair.key = preserveNodeComments(previous, doc.createNode(key));
}

function updatePairValue(doc: YamlDocument, pair: Pair, value: unknown): void {
  if (isScalar(pair.value) && (value === null || typeof value !== 'object')) {
    setScalarValue(pair.value, value);
    return;
  }
  const previous = pair.value && typeof pair.value === 'object' ? (pair.value as Node) : undefined;
  pair.value = preserveNodeComments(previous, doc.createNode(value));
}

function setMapValue(doc: YamlDocument, map: YAMLMap, key: string, value: unknown): void {
  const pair = mapPair(map, key, doc);
  if (pair) {
    updatePairValue(doc, pair, value);
  } else {
    map.items.push(doc.createPair(key, value));
  }
}

function deleteMapValue(map: YAMLMap, key: string, doc?: YamlDocument): void {
  const pair = mapPair(map, key, doc);
  if (pair) map.items.splice(map.items.indexOf(pair), 1);
}

function ensureMapValue(doc: YamlDocument, map: YAMLMap, key: string): YAMLMap {
  const pair = mapPair(map, key, doc);
  if (isAlias(pair?.value)) throw new VisualConfigApplyError('visual_apply_failed');
  if (pair && isMap(pair.value)) return pair.value;
  const next = doc.createNode({});
  if (!isMap(next)) throw new Error('Expected YAML map');
  if (pair) {
    pair.value = preserveNodeComments(
      pair.value && typeof pair.value === 'object' ? (pair.value as Node) : undefined,
      next
    );
  } else {
    map.items.push(doc.createPair(key, next));
  }
  return next;
}

function ensureSeqValue(doc: YamlDocument, map: YAMLMap, key: string): YAMLSeq {
  const pair = mapPair(map, key, doc);
  if (isAlias(pair?.value)) throw new VisualConfigApplyError('visual_apply_failed');
  if (pair && isSeq(pair.value)) return pair.value;
  const next = doc.createNode([]);
  if (!isSeq(next)) throw new Error('Expected YAML sequence');
  if (pair) {
    pair.value = preserveNodeComments(
      pair.value && typeof pair.value === 'object' ? (pair.value as Node) : undefined,
      next
    );
  } else {
    map.items.push(doc.createPair(key, next));
  }
  return next;
}

function replaceSequenceItems(seq: YAMLSeq, items: Node[]): void {
  const originalItems = [...seq.items] as Node[];
  const comments = new Map<Node, string | null | undefined>();
  originalItems.forEach((item, index) => {
    const comment =
      index === 0
        ? [seq.commentBefore, item.commentBefore].filter(Boolean).join('\n') || undefined
        : item.commentBefore;
    comments.set(item, comment);
  });

  items.forEach((item) => {
    item.commentBefore = comments.get(item);
  });
  seq.items = items;
  seq.commentBefore = items.length > 0 ? items[0].commentBefore : undefined;
  if (items[0]) items[0].commentBefore = undefined;
}

function syncStringSequence(
  doc: YamlDocument,
  map: YAMLMap,
  key: string,
  baseline: string[] | undefined,
  desired: string[] | undefined,
  normalize = (value: string) => value.trim()
): void {
  const values = (desired ?? []).map(normalize).filter(Boolean);
  if (values.length === 0) {
    deleteMapValue(map, key, doc);
    return;
  }

  const seq = ensureSeqValue(doc, map, key);
  const available = (baseline ?? []).map((value, index) => ({ value: normalize(value), index }));
  const used = new Set<number>();
  const items = values.map((value) => {
    const match = available.find((item) => item.value === value && !used.has(item.index));
    const existing = match ? seq.items[match.index] : undefined;
    if (match) used.add(match.index);
    if (isScalar(existing)) {
      existing.value = value;
      return existing;
    }
    if (isAlias(existing)) return existing;
    return doc.createNode(value);
  });
  replaceSequenceItems(seq, items);
}

function replaceMapItems(map: YAMLMap, items: Pair[]): void {
  const originalItems = [...map.items];
  const comments = new Map<Pair, string | null | undefined>();
  originalItems.forEach((pair, index) => {
    const key = pair.key && typeof pair.key === 'object' ? (pair.key as Node) : undefined;
    comments.set(pair, index === 0 ? map.commentBefore : key?.commentBefore);
  });

  items.forEach((pair) => {
    const key = pair.key && typeof pair.key === 'object' ? (pair.key as Node) : undefined;
    if (key) key.commentBefore = comments.get(pair);
  });
  map.items = items;
  const firstKey = items[0]?.key;
  const firstKeyNode = firstKey && typeof firstKey === 'object' ? (firstKey as Node) : undefined;
  map.commentBefore = firstKeyNode?.commentBefore;
  if (firstKeyNode) firstKeyNode.commentBefore = undefined;
}

function syncEntryMap<T extends { id: string }>(
  doc: YamlDocument,
  map: YAMLMap,
  baseline: T[],
  desired: T[],
  getKey: (entry: T) => string,
  getValue: (entry: T) => unknown
): void {
  const pairsById = new Map<string, Pair>();
  baseline.forEach((entry) => {
    const pair = mapPair(map, getKey(entry));
    if (pair) pairsById.set(entry.id, pair);
  });

  const managedKeys = new Set(baseline.map((entry) => getKey(entry)));
  const entries = desired.filter((entry) => getKey(entry).trim());
  const desiredKeys = new Set(entries.map((entry) => getKey(entry).trim()));
  const items = entries.map((entry) => {
    const key = getKey(entry).trim();
    const pair = pairsById.get(entry.id) ?? doc.createPair(key, getValue(entry));
    const prior = baseline.find((candidate) => candidate.id === entry.id);
    if (isScalar(pair.key)) pair.key.value = key;
    else pair.key = doc.createNode(key);
    // 未修改的对象/alias 保留原节点；不能因编辑同级参数而重建它们。
    if (!prior || JSON.stringify(getValue(prior)) !== JSON.stringify(getValue(entry))) {
      updatePairValue(doc, pair, getValue(entry));
    }
    return pair;
  });
  const unmanagedItems = map.items.filter((pair) => {
    const key = String(isScalar(pair.key) ? pair.key.value : pair.key);
    return !managedKeys.has(key) && !desiredKeys.has(key);
  });
  replaceMapItems(map, [...items, ...unmanagedItems]);
}

function syncConditionSequence(
  doc: YamlDocument,
  modelMap: YAMLMap,
  key: string,
  baseline: PayloadParamEntry[] | undefined,
  desired: PayloadParamEntry[] | undefined
): void {
  // Unedited conditions retain their original grouping and nested value comments.
  if (JSON.stringify(baseline ?? []) === JSON.stringify(desired ?? [])) return;

  const entries = (desired ?? []).filter((entry) => entry.path.trim());
  if (entries.length === 0) {
    deleteMapValue(modelMap, key, doc);
    return;
  }
  const seq = ensureSeqValue(doc, modelMap, key);
  if (seq.items.some(isAlias)) throw new VisualConfigApplyError('visual_apply_failed');
  const flattened: YAMLMap[] = [];
  seq.items.forEach((node, itemIndex) => {
    if (isMap(node)) {
      // Match parsePayloadConditions' Object.entries order, including numeric keys.
      // Every map field is a condition, not an unknown extension field. The backend
      // ANDs all fields across all maps, so singleton maps preserve its semantics.
      Object.keys(node.toJSON()).forEach((path) => {
        const pair = mapPair(node, path, doc);
        if (!pair) return;
        const item = doc.createNode({}) as YAMLMap;
        item.flow = node.flow;
        item.items = [pair];
        if (pair === node.items[0]) {
          item.commentBefore = itemIndex === 0 ? seq.commentBefore : node.commentBefore;
          item.spaceBefore = node.spaceBefore;
        }
        if (pair === node.items[node.items.length - 1]) item.comment = node.comment;
        flattened.push(item);
      });
    } else if (isScalar(node) && typeof node.value === 'string') {
      // Keep the parser's compatibility with scalar entries without shifting IDs.
      const item = doc.createNode({ [node.value]: '' }) as YAMLMap;
      preserveNodeComments(node, item);
      if (itemIndex === 0) item.commentBefore = seq.commentBefore;
      flattened.push(item);
    }
  });
  const nodesById = new Map((baseline ?? []).map((entry, index) => [entry.id, flattened[index]]));
  const priorById = new Map((baseline ?? []).map((entry) => [entry.id, entry]));
  const items = entries.map((entry) => {
    const item = nodesById.get(entry.id) ?? (doc.createNode({}) as YAMLMap);
    const prior = priorById.get(entry.id);
    const pair = item.items[0];
    if (pair) {
      if (isScalar(pair.key)) pair.key.value = entry.path.trim();
      else pair.key = doc.createNode(entry.path.trim());
      if (prior?.value !== entry.value || prior?.valueType !== entry.valueType) {
        updatePairValue(doc, pair, serializePayloadParamEntryValue(entry));
      }
    } else {
      item.items.push(doc.createPair(entry.path.trim(), serializePayloadParamEntryValue(entry)));
    }
    return item;
  });
  // These are new singleton wrappers; replaceSequenceItems would discard their
  // comments because they are not members of the original sequence.
  seq.items = items;
  seq.commentBefore = items[0]?.commentBefore;
  if (items[0]) items[0].commentBefore = undefined;
}

function syncPayloadModels(
  doc: YamlDocument,
  ruleMap: YAMLMap,
  baseline: PayloadRule['models'],
  desired: PayloadRule['models']
): void {
  const models = desired.filter((model) => model.name.trim());
  const seq = ensureSeqValue(doc, ruleMap, 'models');
  const nodesById = new Map(baseline.map((model, index) => [model.id, seq.items[index]]));
  const items = models.map((model) => {
    const existing = nodesById.get(model.id);
    if (isAlias(existing)) throw new VisualConfigApplyError('visual_apply_failed');
    const modelMap = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);
    const prior = baseline.find((candidate) => candidate.id === model.id);
    setMapValue(doc, modelMap, 'name', model.name.trim());
    if (model.protocol) setMapValue(doc, modelMap, 'protocol', model.protocol);
    else deleteMapValue(modelMap, 'protocol', doc);
    if (model.scope?.trim()) setMapValue(doc, modelMap, 'scope', model.scope.trim());
    else deleteMapValue(modelMap, 'scope', doc);
    if (model.authKind !== prior?.authKind) {
      if (model.authKind) setMapValue(doc, modelMap, 'auth-kind', model.authKind);
      else deleteMapValue(modelMap, 'auth-kind', doc);
    }
    if (JSON.stringify(model.requestPaths) !== JSON.stringify(prior?.requestPaths)) {
      if (model.requestPaths === undefined) {
        deleteMapValue(modelMap, 'request-paths', doc);
      } else {
        if (getPayloadRequestPathsValidationError(model.requestPaths)) {
          throw new VisualConfigApplyError('visual_apply_failed');
        }
        syncStringSequence(doc, modelMap, 'request-paths', prior?.requestPaths, model.requestPaths);
      }
    }
    if (model.fromProtocol) setMapValue(doc, modelMap, 'from-protocol', model.fromProtocol);
    else deleteMapValue(modelMap, 'from-protocol', doc);

    const headers = model.headers?.filter((header) => header.name.trim()) ?? [];
    if (headers.length) {
      const headersMap = ensureMapValue(doc, modelMap, 'headers');
      syncEntryMap(
        doc,
        headersMap,
        prior?.headers ?? [],
        headers,
        (header) => header.name,
        (header) => header.value
      );
    } else deleteMapValue(modelMap, 'headers', doc);

    syncConditionSequence(doc, modelMap, 'match', prior?.match, model.match);
    syncConditionSequence(doc, modelMap, 'not-match', prior?.notMatch, model.notMatch);
    syncStringSequence(doc, modelMap, 'exist', prior?.exist, model.exist);
    syncStringSequence(doc, modelMap, 'not-exist', prior?.notExist, model.notExist);
    return modelMap;
  });
  replaceSequenceItems(seq, items);
}

function syncPayloadRuleSequence(
  doc: YamlDocument,
  section: string,
  baseline: PayloadRule[],
  desired: PayloadRule[],
  rawValues: boolean
): void {
  const payload = doc.getIn(['payload'], true);
  if (!isMap(payload)) throw new Error('Expected payload map');
  const rules = desired.filter((rule) => rule.models.some((model) => model.name.trim()));
  if (rules.length === 0) {
    deleteMapValue(payload, section);
    return;
  }

  const seq = ensureSeqValue(doc, payload, section);
  const nodesById = new Map(baseline.map((rule, index) => [rule.id, seq.items[index]]));
  const items = rules.map((rule) => {
    const existing = nodesById.get(rule.id);
    if (isAlias(existing)) throw new VisualConfigApplyError('visual_apply_failed');
    const ruleMap = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);
    const prior = baseline.find((candidate) => candidate.id === rule.id);
    syncPayloadModels(doc, ruleMap, prior?.models ?? [], rule.models);
    const params = ensureMapValue(doc, ruleMap, 'params');
    syncEntryMap(
      doc,
      params,
      prior?.params ?? [],
      rule.params,
      (param) => param.path,
      (param) => (rawValues ? param.value : serializePayloadParamEntryValue(param))
    );
    return ruleMap;
  });
  replaceSequenceItems(seq, items);
}

function syncPayloadReplaceSequence(
  doc: YamlDocument,
  baseline: PayloadReplaceRule[],
  desired: PayloadReplaceRule[]
): void {
  const payload = doc.getIn(['payload'], true);
  if (!isMap(payload)) throw new Error('Expected payload map');
  if (!desired.length) {
    deleteMapValue(payload, 'replace', doc);
    return;
  }
  const seq = ensureSeqValue(doc, payload, 'replace');
  const nodes = new Map(baseline.map((rule, index) => [rule.id, seq.items[index]]));
  replaceSequenceItems(
    seq,
    desired.map((rule) => {
      const existing = nodes.get(rule.id);
      if (isAlias(existing)) throw new VisualConfigApplyError('visual_apply_failed');
      const node = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);
      const prior = baseline.find((entry) => entry.id === rule.id);
      syncPayloadModels(doc, node, prior?.models ?? [], rule.models);
      const target = ensureMapValue(doc, node, 'target');
      const { paths, role, all, positions } = rule.target;
      if (paths !== undefined) {
        for (const key of ['role', 'all', 'positions']) deleteMapValue(target, key, doc);
        if (
          !mapPair(target, 'paths', doc) ||
          JSON.stringify(prior?.target.paths) !== JSON.stringify(paths)
        ) {
          syncStringSequence(doc, target, 'paths', prior?.target.paths, paths, (path) => path);
        }
      } else {
        deleteMapValue(target, 'paths', doc);
        if (!prior || prior.target.paths !== undefined || prior.target.role !== role) {
          setMapValue(doc, target, 'role', role);
        }
        if (!prior || prior.target.paths !== undefined || prior.target.all !== all) {
          setMapValue(doc, target, 'all', all);
        }
        if (all) deleteMapValue(target, 'positions', doc);
        else if (prior?.target.positions !== positions || !mapPair(target, 'positions', doc)) {
          setMapValue(doc, target, 'positions', positions.split(',').map(Number));
        }
      }
      const replacements = ensureSeqValue(doc, node, 'replacements');
      const priorEntries = new Map((prior?.replacements ?? []).map((entry) => [entry.id, entry]));
      const entryNodes = new Map(
        (prior?.replacements ?? []).map((entry, index) => [entry.id, replacements.items[index]])
      );
      replaceSequenceItems(
        replacements,
        rule.replacements.map((entry) => {
          const priorEntry = priorEntries.get(entry.id);
          const existing = entryNodes.get(entry.id);
          if (isAlias(existing)) throw new VisualConfigApplyError('visual_apply_failed');
          const map = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);
          const pattern = mapPair(map, 'pattern', doc);
          const replacement = mapPair(map, 'replacement', doc);
          const literal: Pair = map.items[0] ?? doc.createPair(entry.from, entry.to);
          // Move the operands between literal and regex forms. Their anchors,
          // aliases and scalar styles belong to the text, not the field names.
          if (entry.regex) {
            let from = pattern;
            let to = replacement;
            if (!from || !to) {
              from = doc.createPair('pattern', null);
              to = doc.createPair('replacement', null);
              from.value = literal.key;
              to.value = literal.value;
              map.items = [from, to];
            } else {
              map.items = map.items.filter((pair) => pair === from || pair === to);
            }
            if (replacementTextChanged(from.value, priorEntry?.from, entry.from)) {
              updatePairValue(doc, from, entry.from);
            }
            if (replacementTextChanged(to.value, priorEntry?.to, entry.to)) {
              updatePairValue(doc, to, entry.to);
            }
          } else {
            if (pattern && replacement) {
              const sourceNode = replacementFieldOperand(pattern);
              const destinationNode = replacementFieldOperand(replacement);
              literal.key = sourceNode;
              literal.value = destinationNode;
            }
            if (replacementTextChanged(literal.key, priorEntry?.from, entry.from)) {
              setPairKey(doc, literal, entry.from);
            }
            if (replacementTextChanged(literal.value, priorEntry?.to, entry.to)) {
              updatePairValue(doc, literal, entry.to);
            }
            map.items = [literal];
          }
          return map;
        })
      );
      return node;
    })
  );
}

function syncPayloadFilterSequence(
  doc: YamlDocument,
  baseline: PayloadFilterRule[],
  desired: PayloadFilterRule[]
): void {
  const payload = doc.getIn(['payload'], true);
  if (!isMap(payload)) throw new Error('Expected payload map');
  const rules = desired.filter((rule) => rule.models.some((model) => model.name.trim()));
  if (rules.length === 0) {
    deleteMapValue(payload, 'filter');
    return;
  }

  const seq = ensureSeqValue(doc, payload, 'filter');
  const nodesById = new Map(baseline.map((rule, index) => [rule.id, seq.items[index]]));
  const items = rules.map((rule) => {
    const existing = nodesById.get(rule.id);
    if (isAlias(existing)) throw new VisualConfigApplyError('visual_apply_failed');
    const ruleMap = isMap(existing) ? existing : (doc.createNode({}) as YAMLMap);
    const prior = baseline.find((candidate) => candidate.id === rule.id);
    syncPayloadModels(doc, ruleMap, prior?.models ?? [], rule.models);
    syncStringSequence(doc, ruleMap, 'params', prior?.params, rule.params);
    return ruleMap;
  });
  replaceSequenceItems(seq, items);
}

type VisualConfigState = {
  visualValues: VisualConfigValues;
  baselineValues: VisualConfigValues;
  payloadBaseline: Record<PayloadDirtyField, string>;
  dirtyFields: Set<string>;
  visualParseError: string | null;
};

type VisualConfigAction =
  | {
      type: 'load_success';
      values: VisualConfigValues;
      payloadBaseline: Record<PayloadDirtyField, string>;
    }
  | {
      type: 'load_error';
      error: string;
    }
  | {
      type: 'set_values';
      values: Partial<VisualConfigValues>;
    };

function createInitialVisualConfigState(): VisualConfigState {
  const initialValues = deepClone(DEFAULT_VISUAL_VALUES);
  return {
    visualValues: initialValues,
    baselineValues: deepClone(initialValues),
    payloadBaseline: snapshotPayloadSections(parseDocument(''), null),
    dirtyFields: new Set(),
    visualParseError: null,
  };
}

function mergeVisualConfigValues(
  currentValues: VisualConfigValues,
  patch: Partial<VisualConfigValues>
): VisualConfigValues {
  const nextValues: VisualConfigValues = { ...currentValues, ...patch } as VisualConfigValues;
  if (patch.streaming) {
    nextValues.streaming = { ...currentValues.streaming, ...patch.streaming };
  }
  return nextValues;
}

function getNextDirtyFields(
  currentDirtyFields: Set<string>,
  patch: Partial<VisualConfigValues>,
  nextValues: VisualConfigValues,
  baselineValues: VisualConfigValues
): Set<string> {
  const nextDirtyFields = new Set(currentDirtyFields);
  const updateDirty = (key: string, isEqual: boolean) => {
    if (isEqual) {
      nextDirtyFields.delete(key);
    } else {
      nextDirtyFields.add(key);
    }
  };
  const updateScalarDirty = (key: keyof VisualConfigValues) => {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      updateDirty(key, nextValues[key] === baselineValues[key]);
    }
  };

  (
    [
      ...CORE_FIELD_IDS,
      'rmDisableAutoUpdatePanel',
      'errorLogsMaxFiles',
      'usageStatisticsEnabled',
      'redisUsageQueueRetentionSeconds',
      'pluginsEnabled',
      'passthroughHeaders',
      'disableCooling',
      'codexVideo',
      'disableImageGeneration',
      'gptImage2BaseModel',
      'authAutoRefreshWorkers',
      'antigravitySignatureCacheEnabled',
      'antigravitySignatureBypassStrict',
      'claudeCloakCacheTtl',
      'claudeHeaderUserAgent',
      'claudeHeaderPackageVersion',
      'claudeHeaderRuntimeVersion',
      'claudeHeaderOs',
      'claudeHeaderArch',
      'claudeHeaderTimeout',
      'claudeHeaderStabilizeDeviceProfile',
      ...FLOW_FIELDS,
      'codexHeaderUserAgent',
      'codexHeaderBetaFeatures',
      'codexOptimizeMultiAgentV2',
      ...CODEX_QUOTA_FIELDS.map(([field]) => field),
      'codexIdentityConfuse',
      'codexZcodeContextUsage',
      'codexCacheAffinityStrategy',
      'codexOutboundTransport',
      'codexOutboundWebsocketThresholdBytes',
      'codexOutboundRequestCompression',
      'codexOutboundAcceptEncoding',
      'codexAbnormalReasoningRetryAction',
      'codexAbnormalReasoningRetryEnabled',
      'codexAbnormalReasoningRetryStreamBuffer',
      'codexAbnormalReasoningRetryStreamBufferMaxBytes',
      'codexAbnormalReasoningRetryMaxRetries',
      'codexAbnormalReasoningRetryExhaustedBehavior',
      'codexAbnormalReasoningRetryClientUsageAggregation',
      'codexAbnormalReasoningRetryDeliveryPolicy',
      'codexAbnormalReasoningRetryFallbackPolicy',
      'codexAbnormalReasoningRetryHedgedRetryEnabled',
      'codexAbnormalReasoningRetryHedgedRetryMode',
      'codexAbnormalReasoningRetryHedgeDelayMs',
      'codexAbnormalReasoningRetryRequireDistinctAuth',
      'host',
      'port',
      'maxRequestBodyBytes',
      'tlsEnable',
      'tlsCert',
      'tlsKey',
      'rmAllowRemote',
      'rmSecretKey',
      'githubToken',
      'rmDisableControlPanel',
      'rmPanelRepo',
      'authDir',
      'apiKeysText',
      'googleUltraClientId',
      'googleUltraClientSecret',
      'googleUltraClientVersion',
      'debug',
      'commercialMode',
      'loggingToFile',
      'logsMaxTotalSizeMb',
      'proxyUrl',
      'tlsHandshakeTimeoutSeconds',
      'forceModelPrefix',
      'requestRetry',
      'maxRetryCredentials',
      'maxRetryInterval',
      'transientErrorCooldownSeconds',
      'wsAuth',
      'quotaSwitchProject',
      'quotaSwitchPreviewModel',
      'quotaAntigravityCredits',
      'routingStrategy',
      'autoModelEnabled',
      'autoModelCandidates',
      'routingSessionAffinity',
      'routingSessionAffinityTTL',
      'routingSessionAffinitySubagents',
      'routingSessionAffinityRebindOn',
      'modelsCatalog',
      'modelsCodexCatalog',
      'modelsDevinCatalog',
    ] as Array<keyof VisualConfigValues>
  ).forEach(updateScalarDirty);

  if (patch.codexCompaction) {
    const { profile, prompt, prefix } = baselineValues.codexCompaction;
    const next = nextValues.codexCompaction;
    updateDirty('codexCompaction', profile === next.profile && prompt === next.prompt && prefix === next.prefix);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'routingSessionAffinityRebindOnModels')) {
    updateDirty(
      'routingSessionAffinityRebindOnModels',
      areStringArraysEqual(
        nextValues.routingSessionAffinityRebindOnModels,
        baselineValues.routingSessionAffinityRebindOnModels
      )
    );
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'pluginStoreSources')) {
    updateDirty(
      'pluginStoreSources',
      areStringArraysEqual(nextValues.pluginStoreSources, baselineValues.pluginStoreSources)
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'pluginStoreAuth')) {
    updateDirty(
      'pluginStoreAuth',
      arePluginStoreAuthRulesEqual(nextValues.pluginStoreAuth, baselineValues.pluginStoreAuth)
    );
  }

  for (const [field] of SENSITIVE_REPLACEMENT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch, field))
      updateDirty(field, withoutEditorIds(nextValues[field]) === withoutEditorIds(baselineValues[field]));
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadReplaceRules')) {
    updateDirty('payloadReplaceRules', withoutEditorIds(nextValues.payloadReplaceRules) === withoutEditorIds(baselineValues.payloadReplaceRules));
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'antigravitySensitiveWords')) {
    updateDirty(
      'antigravitySensitiveWords',
      areStringArraysEqual(
        nextValues.antigravitySensitiveWords,
        baselineValues.antigravitySensitiveWords
      )
    );
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'devinSensitiveWords')) {
    updateDirty(
      'devinSensitiveWords',
      areStringArraysEqual(
        nextValues.devinSensitiveWords,
        baselineValues.devinSensitiveWords
      )
    );
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'codexAbnormalReasoningRetryModelContains')) {
    updateDirty(
      'codexAbnormalReasoningRetryModelContains',
      areStringArraysEqual(
        nextValues.codexAbnormalReasoningRetryModelContains,
        baselineValues.codexAbnormalReasoningRetryModelContains
      )
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'codexAbnormalReasoningRetryReasoningEfforts')) {
    updateDirty(
      'codexAbnormalReasoningRetryReasoningEfforts',
      areStringArraysEqual(
        nextValues.codexAbnormalReasoningRetryReasoningEfforts,
        baselineValues.codexAbnormalReasoningRetryReasoningEfforts
      )
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'codexAbnormalReasoningRetryReasoningTokens')) {
    updateDirty(
      'codexAbnormalReasoningRetryReasoningTokens',
      areStringArraysEqual(
        nextValues.codexAbnormalReasoningRetryReasoningTokens,
        baselineValues.codexAbnormalReasoningRetryReasoningTokens
      )
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'codexAbnormalReasoningRetryAuthKinds')) {
    updateDirty(
      'codexAbnormalReasoningRetryAuthKinds',
      areStringArraysEqual(
        nextValues.codexAbnormalReasoningRetryAuthKinds,
        baselineValues.codexAbnormalReasoningRetryAuthKinds
      )
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'codexAbnormalReasoningRetryAuthIds')) {
    updateDirty(
      'codexAbnormalReasoningRetryAuthIds',
      areStringArraysEqual(
        nextValues.codexAbnormalReasoningRetryAuthIds,
        baselineValues.codexAbnormalReasoningRetryAuthIds
      )
    );
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'reasoningEffortRules')) {
    updateDirty(
      'reasoningEffortRules',
      JSON.stringify(nextValues.reasoningEffortRules) === JSON.stringify(baselineValues.reasoningEffortRules)
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadDefaultRules')) {
    updateDirty(
      'payloadDefaultRules',
      arePayloadRulesEqual(nextValues.payloadDefaultRules, baselineValues.payloadDefaultRules)
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadDefaultRawRules')) {
    updateDirty(
      'payloadDefaultRawRules',
      arePayloadRulesEqual(nextValues.payloadDefaultRawRules, baselineValues.payloadDefaultRawRules)
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadOverrideRules')) {
    updateDirty(
      'payloadOverrideRules',
      arePayloadRulesEqual(nextValues.payloadOverrideRules, baselineValues.payloadOverrideRules)
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadOverrideRawRules')) {
    updateDirty(
      'payloadOverrideRawRules',
      arePayloadRulesEqual(
        nextValues.payloadOverrideRawRules,
        baselineValues.payloadOverrideRawRules
      )
    );
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'payloadFilterRules')) {
    updateDirty(
      'payloadFilterRules',
      arePayloadFilterRulesEqual(nextValues.payloadFilterRules, baselineValues.payloadFilterRules)
    );
  }
  if (patch.streaming) {
    const streamingPatch = patch.streaming;
    if (Object.prototype.hasOwnProperty.call(streamingPatch, 'keepaliveSeconds')) {
      updateDirty(
        'streaming.keepaliveSeconds',
        nextValues.streaming.keepaliveSeconds === baselineValues.streaming.keepaliveSeconds
      );
    }
    if (Object.prototype.hasOwnProperty.call(streamingPatch, 'sendKeepaliveBeforeFt')) {
      updateDirty(
        'streaming.sendKeepaliveBeforeFt',
        nextValues.streaming.sendKeepaliveBeforeFt === baselineValues.streaming.sendKeepaliveBeforeFt
      );
    }
    if (Object.prototype.hasOwnProperty.call(streamingPatch, 'bootstrapRetries')) {
      updateDirty(
        'streaming.bootstrapRetries',
        nextValues.streaming.bootstrapRetries === baselineValues.streaming.bootstrapRetries
      );
    }
    if (Object.prototype.hasOwnProperty.call(streamingPatch, 'nonstreamKeepaliveInterval')) {
      updateDirty(
        'streaming.nonstreamKeepaliveInterval',
        nextValues.streaming.nonstreamKeepaliveInterval ===
          baselineValues.streaming.nonstreamKeepaliveInterval
      );
    }
  }

  return nextDirtyFields;
}

function visualConfigReducer(
  state: VisualConfigState,
  action: VisualConfigAction
): VisualConfigState {
  switch (action.type) {
    case 'load_success':
      return {
        visualValues: action.values,
        baselineValues: deepClone(action.values),
        payloadBaseline: action.payloadBaseline,
        dirtyFields: new Set(),
        visualParseError: null,
      };
    case 'load_error':
      return {
        ...state,
        visualParseError: action.error,
      };
    case 'set_values': {
      const nextValues = mergeVisualConfigValues(state.visualValues, action.values);
      const nextDirtyFields = getNextDirtyFields(
        state.dirtyFields,
        action.values,
        nextValues,
        state.baselineValues
      );

      return {
        ...state,
        visualValues: nextValues,
        dirtyFields: nextDirtyFields,
      };
    }
    default:
      return state;
  }
}

export function useVisualConfig() {
  const [state, dispatch] = useReducer(
    visualConfigReducer,
    undefined,
    createInitialVisualConfigState
  );
  const { visualValues, baselineValues, payloadBaseline, visualParseError, dirtyFields } = state;
  const visualDirty = dirtyFields.size > 0;
  const visualValidationErrors = useMemo(
    () => getVisualConfigValidationErrors(visualValues, dirtyFields),
    [visualValues, dirtyFields]
  );
  const {
    payloadReplaceRules,
    payloadDefaultRules,
    payloadDefaultRawRules,
    payloadOverrideRules,
    payloadOverrideRawRules,
    payloadFilterRules,
  } = visualValues;
  const visualHasPayloadValidationErrors = useMemo(
    () =>
      hasDirtyPayloadValidationErrors(
        {
          payloadReplaceRules,
          payloadDefaultRules,
          payloadDefaultRawRules,
          payloadOverrideRules,
          payloadOverrideRawRules,
          payloadFilterRules,
        },
        dirtyFields
      ),
    [
      dirtyFields,
      payloadReplaceRules,
      payloadDefaultRules,
      payloadDefaultRawRules,
      payloadOverrideRules,
      payloadOverrideRawRules,
      payloadFilterRules,
    ]
  );

  const loadVisualValuesFromYaml = useCallback((yamlContent: string) => {
    try {
      const document = projectConfigForVisual(yamlContent);
      if (document.errors.length > 0) {
        throw new Error(document.errors[0]?.message ?? 'Invalid YAML');
      }

      const parsedRaw: unknown = document.toJS();
      const parsed = asRecord(parsedRaw) ?? {};
      const tls = asRecord(parsed.tls);
      const remoteManagement = asRecord(parsed['remote-management']);
      const quotaExceeded = asRecord(parsed['quota-exceeded']);
      const routing = asRecord(parsed.routing);
      const autoModel = asRecord(routing?.['auto-model']);
      const payload = asRecord(parsed.payload);
      const streaming = asRecord(parsed.streaming);
      const models = asRecord(parsed.models);
      const maxBodyScalar = document.get('max-request-body-bytes', true);
      const rawMaxRequestBodyBytes =
        isScalar(maxBodyScalar) &&
        typeof maxBodyScalar.value === 'number' &&
        !Number.isSafeInteger(maxBodyScalar.value) &&
        maxBodyScalar.source
          ? maxBodyScalar.source
          : parsed['max-request-body-bytes'];
      const plugins = asRecord(parsed.plugins);
      const antigravity = asRecord(parsed.antigravity);
      const devin = asRecord(parsed.devin);
      const googleUltra = asRecord(parsed['google-ultra']);
      const codex = asRecord(parsed.codex);
      const compact = asRecord(codex?.compaction);
      const compactText = (key: string) => {
        const text = compact?.[key];
        if (text != null && typeof text !== 'string') throw new Error('client.codex.compaction.' + key);
        return text ?? '';
      };
      const codexAbnormalReasoningRetry = asRecord(codex?.['abnormal-reasoning-retry']);
      const codexAbnormalReasoningHedgedRetry = asRecord(
        codexAbnormalReasoningRetry?.['hedged-retry']
      );
      const cloakCacheTtl = asRecord(asRecord(parsed.claude)?.cloak)?.['cache-ttl'];
      const claudeHeaderDefaults = asRecord(parsed['claude-header-defaults']);
      const codexHeaderDefaults = asRecord(parsed['codex-header-defaults']);
      const codexAbnormalReasoningRetryAction = parseCodexAbnormalReasoningRetryAction(
        codexAbnormalReasoningRetry?.action,
        codexAbnormalReasoningRetry?.enabled
      );

      const newValues: VisualConfigValues = {
        ...readCoreFields(document),
        host: typeof parsed.host === 'string' ? parsed.host : '',
        port: String(parsed.port ?? ''),
        maxRequestBodyBytes: String(rawMaxRequestBodyBytes ?? ''),

        tlsEnable: readConfigBoolean(tls?.enable),
        tlsCert: typeof tls?.cert === 'string' ? tls.cert : '',
        tlsKey: typeof tls?.key === 'string' ? tls.key : '',

        githubToken: typeof parsed['github-token'] === 'string' ? parsed['github-token'] : '',
        rmAllowRemote: readConfigBoolean(remoteManagement?.['allow-remote']),
        rmSecretKey:
          typeof remoteManagement?.['secret-key'] === 'string'
            ? remoteManagement['secret-key']
            : '',
        rmDisableControlPanel: readConfigBoolean(remoteManagement?.['disable-control-panel']),
        rmDisableAutoUpdatePanel: readConfigBoolean(
          remoteManagement?.['disable-auto-update-panel']
        ),
        rmPanelRepo:
          typeof remoteManagement?.['panel-github-repository'] === 'string'
            ? remoteManagement['panel-github-repository']
            : typeof remoteManagement?.['panel-repo'] === 'string'
              ? remoteManagement['panel-repo']
              : '',

        authDir: typeof parsed['auth-dir'] === 'string' ? parsed['auth-dir'] : '',
        apiKeysText: resolveApiKeysText(parsed),
        googleUltraClientId:
          typeof googleUltra?.['client-id'] === 'string' ? googleUltra['client-id'] : '',
        googleUltraClientSecret:
          typeof googleUltra?.['client-secret'] === 'string' ? googleUltra['client-secret'] : '',
        googleUltraClientVersion:
          googleUltra?.['client-version'] != null &&
          typeof googleUltra['client-version'] !== 'object'
            ? String(googleUltra['client-version'])
            : '',
        pluginsEnabled: readConfigBoolean(plugins?.enabled),
        pluginStoreSources: parsePluginStoreSources(plugins?.['store-sources']),
        pluginStoreAuth: parsePluginStoreAuthRules(plugins?.['store-auth']),

        debug: readConfigBoolean(parsed.debug),
        commercialMode: readConfigBoolean(parsed['commercial-mode']),
        loggingToFile: readConfigBoolean(parsed['logging-to-file']),
        logsMaxTotalSizeMb: String(parsed['logs-max-total-size-mb'] ?? ''),
        errorLogsMaxFiles: String(parsed['error-logs-max-files'] ?? ''),
        usageStatisticsEnabled: readConfigBoolean(parsed['usage-statistics-enabled']),
        redisUsageQueueRetentionSeconds: String(
          parsed['redis-usage-queue-retention-seconds'] ?? ''
        ),

        proxyUrl: typeof parsed['proxy-url'] === 'string' ? parsed['proxy-url'] : '',
        tlsHandshakeTimeoutSeconds: String(parsed['tls-handshake-timeout-seconds'] ?? ''),
        forceModelPrefix: readConfigBoolean(parsed['force-model-prefix']),
        passthroughHeaders: readConfigBoolean(parsed['passthrough-headers']),
        requestRetry: String(parsed['request-retry'] ?? ''),
        maxRetryCredentials: String(parsed['max-retry-credentials'] ?? ''),
        maxRetryInterval: String(parsed['max-retry-interval'] ?? ''),
        transientErrorCooldownSeconds: String(parsed['transient-error-cooldown-seconds'] ?? ''),
        disableCooling: readConfigBoolean(parsed['disable-cooling']),
        disableImageGeneration: parseDisableImageGenerationMode(parsed['disable-image-generation']),
        codexVideo: readConfigBoolean(parsed['codex-video']),
        gptImage2BaseModel:
          typeof parsed['gpt-image-2-base-model'] === 'string'
            ? parsed['gpt-image-2-base-model']
            : '',
        authAutoRefreshWorkers: String(parsed['auth-auto-refresh-workers'] ?? ''),
        wsAuth: readConfigBoolean(parsed['ws-auth'], true),
        antigravitySignatureCacheEnabled: readConfigBoolean(
          parsed['antigravity-signature-cache-enabled'],
          true
        ),
        antigravitySignatureBypassStrict: readConfigBoolean(
          parsed['antigravity-signature-bypass-strict']
        ),
    antigravitySensitiveWordsReplace: parseSensitiveWordsReplace(
      antigravity?.['sensitive-words-replace']
    ),
    antigravitySensitivePatternsReplace: parseSensitivePatternsReplace(
      antigravity?.['sensitive-patterns-replace']
    ),
    devinSensitiveWordsReplace: parseSensitiveWordsReplace(devin?.['sensitive-words-replace']),
    devinSensitivePatternsReplace: parseSensitivePatternsReplace(
      devin?.['sensitive-patterns-replace']
    ),
        antigravitySensitiveWords: parseStringList(antigravity?.['sensitive-words']),
        devinSensitiveWords: parseStringList(asRecord(parsed.devin)?.['sensitive-words']),

        claudeCloakCacheTtl: cloakCacheTtl === '5m' || cloakCacheTtl === '1h' ? cloakCacheTtl : '',
        claudeHeaderUserAgent:
          typeof claudeHeaderDefaults?.['user-agent'] === 'string'
            ? claudeHeaderDefaults['user-agent']
            : '',
        claudeHeaderPackageVersion:
          typeof claudeHeaderDefaults?.['package-version'] === 'string'
            ? claudeHeaderDefaults['package-version']
            : '',
        claudeHeaderRuntimeVersion:
          typeof claudeHeaderDefaults?.['runtime-version'] === 'string'
            ? claudeHeaderDefaults['runtime-version']
            : '',
        claudeHeaderOs: typeof claudeHeaderDefaults?.os === 'string' ? claudeHeaderDefaults.os : '',
        claudeHeaderArch:
          typeof claudeHeaderDefaults?.arch === 'string' ? claudeHeaderDefaults.arch : '',
        claudeHeaderTimeout:
          typeof claudeHeaderDefaults?.timeout === 'string' ? claudeHeaderDefaults.timeout : '',
        claudeHeaderStabilizeDeviceProfile: readConfigBoolean(
          claudeHeaderDefaults?.['stabilize-device-profile']
        ),
        ...readFlowControlValues(parsed),
        codexHeaderUserAgent:
          typeof codexHeaderDefaults?.['user-agent'] === 'string'
            ? codexHeaderDefaults['user-agent']
            : '',
        codexHeaderBetaFeatures:
          typeof codexHeaderDefaults?.['beta-features'] === 'string'
            ? codexHeaderDefaults['beta-features']
            : '',
        codexCompaction: {
          profile: compactText('prompt-profile') || 'codex',
          prompt: compactText('summary-prompt'),
          prefix: compactText('summary-prefix'),
        },
        codexOptimizeMultiAgentV2: readConfigBoolean(codex?.['optimize-multi-agent-v2']),
        codexRateLimitContinuityEnabled: readConfigBoolean(
          asRecord(codex?.['rate-limit-continuity'])?.['enabled']
        ),
        codexLunaReserveEnabled: readConfigBoolean(
          asRecord(codex?.['luna-reserve'])?.['enabled']
        ),
        codexLunaReserveAutoFallback: readConfigBoolean(
          asRecord(codex?.['luna-reserve'])?.['auto-fallback']
        ),
        codexIdentityConfuse: readConfigBoolean(codex?.['identity-confuse']),
        codexZcodeContextUsage: readZcodeContextUsage(codex?.['zcode-context-usage']),
        codexCacheAffinityStrategy: readCodexCacheAffinity(codex?.['cache-affinity']),
        ...(() => {
          const outbound = readCodexOutbound(codex?.outbound);
          return {
            codexOutboundTransport: outbound.transport,
            codexOutboundWebsocketThresholdBytes: outbound.websocketThresholdBytes,
            codexOutboundRequestCompression: outbound.requestCompression,
            codexOutboundAcceptEncoding: outbound.acceptEncoding,
          };
        })(),
        codexAbnormalReasoningRetryAction,
        codexAbnormalReasoningRetryEnabled: codexAbnormalReasoningRetryAction !== 'disabled',
        codexAbnormalReasoningRetryModelContains: parseStringListWithDefault(
          codexAbnormalReasoningRetry?.['model-contains'],
          DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryModelContains
        ),
        codexAbnormalReasoningRetryReasoningEfforts: parseStringList(
          codexAbnormalReasoningRetry?.['reasoning-efforts']
        ),
        codexAbnormalReasoningRetryReasoningTokens: parseReasoningTokensWithDefault(
          codexAbnormalReasoningRetry?.['reasoning-tokens'],
          DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryReasoningTokens
        ),
        codexAbnormalReasoningRetryAuthKinds: parseStringListWithDefault(
          codexAbnormalReasoningRetry?.['auth-kinds'],
          DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryAuthKinds
        ),
        codexAbnormalReasoningRetryAuthIds: parseStringList(
          codexAbnormalReasoningRetry?.['auth-ids']
        ),
        codexAbnormalReasoningRetryStreamBuffer: readConfigBoolean(
          codexAbnormalReasoningRetry?.['stream-buffer'],
          DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryStreamBuffer
        ),
        codexAbnormalReasoningRetryStreamBufferMaxBytes: String(
          codexAbnormalReasoningRetry?.['stream-buffer-max-bytes'] ??
            DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryStreamBufferMaxBytes
        ),
        codexAbnormalReasoningRetryMaxRetries: String(
          codexAbnormalReasoningRetry?.['max-retries'] ??
            DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryMaxRetries
        ),
        codexAbnormalReasoningRetryExhaustedBehavior:
          parseCodexAbnormalReasoningRetryExhaustedBehavior(
            codexAbnormalReasoningRetry?.['exhausted-behavior']
          ),
        codexAbnormalReasoningRetryClientUsageAggregation:
          parseCodexAbnormalReasoningRetryClientUsageAggregation(
            codexAbnormalReasoningRetry?.['client-usage-aggregation']
          ),
        codexAbnormalReasoningRetryDeliveryPolicy: parseCodexAbnormalReasoningRetryDeliveryPolicy(
          codexAbnormalReasoningRetry?.['delivery-policy']
        ),
        codexAbnormalReasoningRetryFallbackPolicy: parseCodexAbnormalReasoningRetryFallbackPolicy(
          codexAbnormalReasoningRetry?.['fallback-policy']
        ),
        codexAbnormalReasoningRetryHedgedRetryEnabled: readConfigBoolean(
          codexAbnormalReasoningHedgedRetry?.enabled
        ),
        codexAbnormalReasoningRetryHedgedRetryMode: parseCodexAbnormalReasoningRetryHedgedRetryMode(
          codexAbnormalReasoningHedgedRetry?.mode
        ),
        codexAbnormalReasoningRetryHedgeDelayMs: String(
          codexAbnormalReasoningHedgedRetry?.['hedge-delay-ms'] ??
            DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryHedgeDelayMs
        ),
        codexAbnormalReasoningRetryRequireDistinctAuth: readConfigBoolean(
          codexAbnormalReasoningHedgedRetry?.['require-distinct-auth'],
          DEFAULT_VISUAL_VALUES.codexAbnormalReasoningRetryRequireDistinctAuth
        ),

        quotaSwitchProject: readConfigBoolean(quotaExceeded?.['switch-project']),
        quotaSwitchPreviewModel: readConfigBoolean(quotaExceeded?.['switch-preview-model']),
        quotaAntigravityCredits: readConfigBoolean(quotaExceeded?.['antigravity-credits'] ?? false),

        routingStrategy: parseRoutingStrategy(routing?.strategy),
        autoModelEnabled: readConfigBoolean(autoModel?.enabled),
        autoModelCandidates: parseStringList(autoModel?.candidates).join('\n'),
        routingSessionAffinity: readConfigBoolean(
          routing?.['session-affinity'] ?? routing?.sessionAffinity ?? routing?.['sessionAffinity']
        ),
        routingSessionAffinityTTL:
          typeof routing?.['session-affinity-ttl'] === 'string'
            ? routing['session-affinity-ttl']
            : typeof routing?.sessionAffinityTTL === 'string'
              ? routing.sessionAffinityTTL
              : typeof routing?.['sessionAffinityTTL'] === 'string'
                ? routing['sessionAffinityTTL']
                : '',
        routingSessionAffinitySubagents: readConfigBoolean(
          routing?.['session-affinity-subagents'],
          DEFAULT_VISUAL_VALUES.routingSessionAffinitySubagents
        ),
        routingSessionAffinityRebindOn:
          typeof routing?.['session-affinity-rebind-on'] === 'string'
            ? routing['session-affinity-rebind-on']
            : '',
        routingSessionAffinityRebindOnModels: parseStringList(
          routing?.['session-affinity-rebind-on-models']
        ),
        modelsCatalog: typeof models?.catalog === 'string' ? models.catalog : '',
        modelsCodexCatalog:
          typeof models?.['codex-catalog'] === 'string' ? models['codex-catalog'] : '',
        modelsDevinCatalog:
          typeof models?.['devin-catalog'] === 'string' ? models['devin-catalog'] : '',

        payloadDefaultRules: parsePayloadRules(payload?.default),
        reasoningEffortRules: parseReasoningEffortRules(parsed['reasoning-effort']),
        payloadDefaultRawRules: parseRawPayloadRules(payload?.['default-raw']),
        payloadOverrideRules: parsePayloadRules(payload?.override),
        payloadOverrideRawRules: parseRawPayloadRules(payload?.['override-raw']),
        payloadFilterRules: parsePayloadFilterRules(payload?.filter),
        payloadReplaceRules: parsePayloadReplaceRules(payload?.replace, document),

        streaming: {
          keepaliveSeconds: String(streaming?.['keepalive-seconds'] ?? ''),
          sendKeepaliveBeforeFt: readConfigBoolean(streaming?.['send-keepalive-before-ft']),
          bootstrapRetries: String(streaming?.['bootstrap-retries'] ?? ''),
          nonstreamKeepaliveInterval: String(parsed['nonstream-keepalive-interval'] ?? ''),
        },
      };

      dispatch({
        type: 'load_success',
        values: newValues,
        payloadBaseline: snapshotPayloadSections(document, payload),
      });
      return { ok: true as const };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Invalid YAML';
      dispatch({ type: 'load_error', error: message });
      return { ok: false as const, error: message };
    }
  }, []);

  const applyVisualChangesToYaml = useCallback(
    (currentYaml: string): string => {
      if (
        (dirtyFields.has('maxRequestBodyBytes') && getSafeIntegerError(visualValues.maxRequestBodyBytes)) ||
        hasDirtyPayloadValidationErrors(visualValues, dirtyFields) ||
        SENSITIVE_REPLACEMENT_FIELDS.some(
          ([field]) =>
            dirtyFields.has(field) && getVisualConfigValidationErrors(visualValues, dirtyFields)[field]
        )
      )
        throw new VisualConfigApplyError('visual_apply_failed');
      try {
        const doc = projectConfigForVisual(currentYaml);
        const before = doc.clone();
        if (doc.errors.length > 0) throw new VisualConfigApplyError('visual_apply_failed');
        if (hasPayloadDirtyFields(dirtyFields)) {
          if (isAlias(doc.getIn(['payload'], true)))
            throw new VisualConfigApplyError('visual_apply_failed');
          const currentPayload = asRecord(asRecord(doc.toJS())?.payload);
          const currentSnapshots = snapshotPayloadSections(doc, currentPayload);
          for (const field of PAYLOAD_DIRTY_FIELDS) {
            if (dirtyFields.has(field) && currentSnapshots[field] !== payloadBaseline[field]) {
              throw new VisualConfigApplyError('visual_payload_conflict');
            }
          }
        }
        if (!isMap(doc.contents)) {
          doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
        }
        const values = visualValues;
        const shouldWritePluginStoreAuth = dirtyFields.has('pluginStoreAuth');

        if (dirtyFields.has('host')) setStringInDoc(doc, ['host'], values.host);
        if (dirtyFields.has('port')) setIntFromStringInDoc(doc, ['port'], values.port);
        if (dirtyFields.has('maxRequestBodyBytes')) {
          setIntFromStringInDoc(doc, ['max-request-body-bytes'], values.maxRequestBodyBytes);
        }

        const tlsDirty =
          dirtyFields.has('tlsEnable') || dirtyFields.has('tlsCert') || dirtyFields.has('tlsKey');
        if (tlsDirty) {
          ensureMapInDoc(doc, ['tls']);
          if (dirtyFields.has('tlsEnable')) {
            setBooleanInDoc(doc, ['tls', 'enable'], values.tlsEnable);
          }
          if (dirtyFields.has('tlsCert')) setStringInDoc(doc, ['tls', 'cert'], values.tlsCert);
          if (dirtyFields.has('tlsKey')) setStringInDoc(doc, ['tls', 'key'], values.tlsKey);
          deleteIfMapEmpty(doc, ['tls']);
        }

        if (dirtyFields.has('githubToken')) setStringInDoc(doc, ['github-token'], values.githubToken);

        const remoteManagementDirty =
          dirtyFields.has('rmAllowRemote') ||
          dirtyFields.has('rmSecretKey') ||
          dirtyFields.has('rmDisableControlPanel') ||
          dirtyFields.has('rmDisableAutoUpdatePanel') ||
          dirtyFields.has('rmPanelRepo');
        if (remoteManagementDirty) {
          ensureMapInDoc(doc, ['remote-management']);
          if (dirtyFields.has('rmAllowRemote')) {
            setBooleanInDoc(doc, ['remote-management', 'allow-remote'], values.rmAllowRemote);
          }
          if (dirtyFields.has('rmSecretKey')) {
            setStringInDoc(doc, ['remote-management', 'secret-key'], values.rmSecretKey);
          }
          if (dirtyFields.has('rmDisableControlPanel')) {
            setBooleanInDoc(
              doc,
              ['remote-management', 'disable-control-panel'],
              values.rmDisableControlPanel
            );
          }
          if (dirtyFields.has('rmDisableAutoUpdatePanel')) {
            setBooleanInDoc(
              doc,
              ['remote-management', 'disable-auto-update-panel'],
              values.rmDisableAutoUpdatePanel
            );
          }
          if (dirtyFields.has('rmPanelRepo')) {
            setStringInDoc(
              doc,
              ['remote-management', 'panel-github-repository'],
              values.rmPanelRepo
            );
          }
          if (dirtyFields.has('rmPanelRepo') && docHas(doc, ['remote-management', 'panel-repo'])) {
            doc.deleteIn(['remote-management', 'panel-repo']);
          }
          deleteIfMapEmpty(doc, ['remote-management']);
        }

        if (dirtyFields.has('authDir')) setStringInDoc(doc, ['auth-dir'], values.authDir);
        const googleUltraDirty =
          dirtyFields.has('googleUltraClientId') ||
          dirtyFields.has('googleUltraClientSecret') ||
          dirtyFields.has('googleUltraClientVersion');
        if (googleUltraDirty) {
          ensureMapInDoc(doc, ['google-ultra']);
          if (dirtyFields.has('googleUltraClientId')) {
            setStringInDoc(doc, ['google-ultra', 'client-id'], values.googleUltraClientId);
          }
          if (dirtyFields.has('googleUltraClientSecret')) {
            setStringInDoc(doc, ['google-ultra', 'client-secret'], values.googleUltraClientSecret);
          }
          if (dirtyFields.has('googleUltraClientVersion')) {
            setStringInDoc(doc, ['google-ultra', 'client-version'], values.googleUltraClientVersion);
          }
          deleteIfMapEmpty(doc, ['google-ultra']);
        }
        if (dirtyFields.has('apiKeysText')) {
          const apiKeys = values.apiKeysText
            .split('\n')
            .map((key) => key.trim())
            .filter(Boolean);
          if (apiKeys.length > 0) {
            doc.setIn(['api-keys'], apiKeys);
          } else if (docHas(doc, ['api-keys'])) {
            doc.deleteIn(['api-keys']);
          }
          deleteLegacyApiKeysProvider(doc);
        }

        const pluginsDirty =
          dirtyFields.has('pluginsEnabled') ||
          dirtyFields.has('pluginStoreSources') ||
          shouldWritePluginStoreAuth;
        if (pluginsDirty) {
          ensureMapInDoc(doc, ['plugins']);
          if (dirtyFields.has('pluginsEnabled')) {
            setBooleanInDoc(doc, ['plugins', 'enabled'], values.pluginsEnabled);
          }
          if (dirtyFields.has('pluginStoreSources')) {
            setStringListInDoc(doc, ['plugins', 'store-sources'], values.pluginStoreSources);
          }
          if (shouldWritePluginStoreAuth) {
            const storeAuth = serializePluginStoreAuthForYaml(values.pluginStoreAuth);
            if (storeAuth.length > 0) {
              doc.setIn(['plugins', 'store-auth'], storeAuth);
            } else if (docHas(doc, ['plugins', 'store-auth'])) {
              doc.deleteIn(['plugins', 'store-auth']);
            }
          }
          deleteIfMapEmpty(doc, ['plugins']);
        }

        if (dirtyFields.has('debug')) setBooleanInDoc(doc, ['debug'], values.debug);
        if (dirtyFields.has('commercialMode')) {
          setBooleanInDoc(doc, ['commercial-mode'], values.commercialMode);
        }
        if (dirtyFields.has('loggingToFile')) {
          setBooleanInDoc(doc, ['logging-to-file'], values.loggingToFile);
        }
        if (dirtyFields.has('logsMaxTotalSizeMb')) {
          setIntFromStringInDoc(doc, ['logs-max-total-size-mb'], values.logsMaxTotalSizeMb);
        }
        if (dirtyFields.has('errorLogsMaxFiles')) {
          setIntFromStringInDoc(doc, ['error-logs-max-files'], values.errorLogsMaxFiles);
        }
        if (dirtyFields.has('usageStatisticsEnabled')) {
          setBooleanInDoc(doc, ['usage-statistics-enabled'], values.usageStatisticsEnabled);
        }
        if (dirtyFields.has('redisUsageQueueRetentionSeconds')) {
          setIntFromStringInDoc(
            doc,
            ['redis-usage-queue-retention-seconds'],
            values.redisUsageQueueRetentionSeconds
          );
        }

        if (dirtyFields.has('proxyUrl')) setStringInDoc(doc, ['proxy-url'], values.proxyUrl);
        if (dirtyFields.has('tlsHandshakeTimeoutSeconds')) {
          setIntFromStringInDoc(
            doc,
            ['tls-handshake-timeout-seconds'],
            values.tlsHandshakeTimeoutSeconds
          );
        }
        if (dirtyFields.has('forceModelPrefix')) {
          setBooleanInDoc(doc, ['force-model-prefix'], values.forceModelPrefix);
        }
        if (dirtyFields.has('passthroughHeaders')) {
          setBooleanInDoc(doc, ['passthrough-headers'], values.passthroughHeaders);
        }
        if (dirtyFields.has('requestRetry')) {
          setIntFromStringInDoc(doc, ['request-retry'], values.requestRetry);
        }
        if (dirtyFields.has('maxRetryCredentials')) {
          setIntFromStringInDoc(doc, ['max-retry-credentials'], values.maxRetryCredentials);
        }
        if (dirtyFields.has('maxRetryInterval')) {
          setIntFromStringInDoc(doc, ['max-retry-interval'], values.maxRetryInterval);
        }
        if (dirtyFields.has('transientErrorCooldownSeconds')) {
          setIntFromStringInDoc(
            doc,
            ['transient-error-cooldown-seconds'],
            values.transientErrorCooldownSeconds
          );
        }
        if (dirtyFields.has('disableCooling')) {
          setBooleanInDoc(doc, ['disable-cooling'], values.disableCooling);
        }
        if (dirtyFields.has('disableImageGeneration')) {
          setDisableImageGenerationInDoc(
            doc,
            ['disable-image-generation'],
            values.disableImageGeneration
          );
        }
        if (dirtyFields.has('codexVideo')) {
          setBooleanInDoc(doc, ['codex-video'], values.codexVideo);
        }
        if (dirtyFields.has('gptImage2BaseModel')) {
          setStringInDoc(doc, ['gpt-image-2-base-model'], values.gptImage2BaseModel);
        }
        if (dirtyFields.has('authAutoRefreshWorkers')) {
          setIntFromStringInDoc(doc, ['auth-auto-refresh-workers'], values.authAutoRefreshWorkers);
        }
        if (dirtyFields.has('wsAuth')) setBooleanInDoc(doc, ['ws-auth'], values.wsAuth);
        if (dirtyFields.has('antigravitySignatureCacheEnabled')) {
          if (
            docHas(doc, ['antigravity-signature-cache-enabled']) ||
            !values.antigravitySignatureCacheEnabled
          ) {
            doc.setIn(
              ['antigravity-signature-cache-enabled'],
              values.antigravitySignatureCacheEnabled
            );
          }
        }
        if (dirtyFields.has('antigravitySignatureBypassStrict')) {
          setBooleanInDoc(
            doc,
            ['antigravity-signature-bypass-strict'],
            values.antigravitySignatureBypassStrict
          );
        }
        for (const [field, provider, key] of SENSITIVE_REPLACEMENT_FIELDS) {
          if (!dirtyFields.has(field)) continue;
          const path = [provider];
          const literal = key === 'sensitive-words-replace';
          const desired = literal
            ? serializeLiteralDraft(values[field as 'antigravitySensitiveWordsReplace' | 'devinSensitiveWordsReplace'])
            : values[field as 'antigravitySensitivePatternsReplace' | 'devinSensitivePatternsReplace'];
          if (desired === null) throw new VisualConfigApplyError('visual_apply_failed');
          if (Object.keys(desired).length === 0) {
            doc.deleteIn([...path, key]);
            deleteIfMapEmpty(doc, path);
            continue;
          }
          ensureMapInDoc(doc, path);
          const providerMap = doc.getIn(path, true);
          if (!isMap(providerMap)) throw new VisualConfigApplyError('visual_apply_failed');
          if (Array.isArray(desired)) {
            const seq = ensureSeqValue(doc, providerMap, key);
            const originalNodes = [...seq.items];
            const items = desired.map((rule) => {
              const existing = rule.sourceIndex === undefined ? undefined : originalNodes[rule.sourceIndex];
              const node = existing ?? doc.createNode({ pattern: rule.pattern, replacement: rule.replacement });
              if (!isMap(node)) throw new VisualConfigApplyError('visual_apply_failed');
              setMapValue(doc, node, 'pattern', rule.pattern);
              setMapValue(doc, node, 'replacement', rule.replacement);
              return node;
            });
            replaceSequenceItems(seq, items);
          } else {
            const map = ensureMapValue(doc, providerMap, key);
            map.items = map.items.filter((pair) => Object.prototype.hasOwnProperty.call(desired, String(isScalar(pair.key) ? pair.key.value : pair.key)));
            for (const [word, replacement] of Object.entries(desired)) setMapValue(doc, map, word, replacement);
          }
        }
        if (dirtyFields.has('antigravitySensitiveWords')) {
          ensureMapInDoc(doc, ['antigravity']);
          setStringListInDoc(
            doc,
            ['antigravity', 'sensitive-words'],
            values.antigravitySensitiveWords
          );
          deleteIfMapEmpty(doc, ['antigravity']);
        }

        if (dirtyFields.has('devinSensitiveWords')) {
          ensureMapInDoc(doc, ['devin']);
          setStringListInDoc(
            doc,
            ['devin', 'sensitive-words'],
            values.devinSensitiveWords
          );
          deleteIfMapEmpty(doc, ['devin']);
        }

        if (dirtyFields.has('claudeCloakCacheTtl')) {
          const path = ['claude', 'cloak', 'cache-ttl'];
          if (values.claudeCloakCacheTtl) doc.setIn(path, values.claudeCloakCacheTtl);
          else doc.deleteIn(path);
        }

        const claudeHeadersDirty =
          dirtyFields.has('claudeHeaderUserAgent') ||
          dirtyFields.has('claudeHeaderPackageVersion') ||
          dirtyFields.has('claudeHeaderRuntimeVersion') ||
          dirtyFields.has('claudeHeaderOs') ||
          dirtyFields.has('claudeHeaderArch') ||
          dirtyFields.has('claudeHeaderTimeout') ||
          dirtyFields.has('claudeHeaderStabilizeDeviceProfile');
        if (claudeHeadersDirty) {
          ensureMapInDoc(doc, ['claude-header-defaults']);
          if (dirtyFields.has('claudeHeaderUserAgent')) {
            setStringInDoc(
              doc,
              ['claude-header-defaults', 'user-agent'],
              values.claudeHeaderUserAgent
            );
          }
          if (dirtyFields.has('claudeHeaderPackageVersion')) {
            setStringInDoc(
              doc,
              ['claude-header-defaults', 'package-version'],
              values.claudeHeaderPackageVersion
            );
          }
          if (dirtyFields.has('claudeHeaderRuntimeVersion')) {
            setStringInDoc(
              doc,
              ['claude-header-defaults', 'runtime-version'],
              values.claudeHeaderRuntimeVersion
            );
          }
          if (dirtyFields.has('claudeHeaderOs')) {
            setStringInDoc(doc, ['claude-header-defaults', 'os'], values.claudeHeaderOs);
          }
          if (dirtyFields.has('claudeHeaderArch')) {
            setStringInDoc(doc, ['claude-header-defaults', 'arch'], values.claudeHeaderArch);
          }
          if (dirtyFields.has('claudeHeaderTimeout')) {
            setStringInDoc(doc, ['claude-header-defaults', 'timeout'], values.claudeHeaderTimeout);
          }
          if (dirtyFields.has('claudeHeaderStabilizeDeviceProfile')) {
            setBooleanInDoc(
              doc,
              ['claude-header-defaults', 'stabilize-device-profile'],
              values.claudeHeaderStabilizeDeviceProfile
            );
          }
          deleteIfMapEmpty(doc, ['claude-header-defaults']);
        }

        writeFlowControlValues(doc, values, dirtyFields);

        const codexHeadersDirty =
          dirtyFields.has('codexHeaderUserAgent') || dirtyFields.has('codexHeaderBetaFeatures');
        if (codexHeadersDirty) {
          ensureMapInDoc(doc, ['codex-header-defaults']);
          if (dirtyFields.has('codexHeaderUserAgent')) {
            setStringInDoc(
              doc,
              ['codex-header-defaults', 'user-agent'],
              values.codexHeaderUserAgent
            );
          }
          if (dirtyFields.has('codexHeaderBetaFeatures')) {
            setStringInDoc(
              doc,
              ['codex-header-defaults', 'beta-features'],
              values.codexHeaderBetaFeatures
            );
          }
          deleteIfMapEmpty(doc, ['codex-header-defaults']);
        }

        const abnormalReasoningRetryDirty = hasCodexAbnormalReasoningRetryDirtyFields(dirtyFields);
        const outboundDirty = CODEX_OUTBOUND_FIELDS.some(([field]) => dirtyFields.has(field));
        const quotaChanges = CODEX_QUOTA_FIELDS.filter(([field]) => dirtyFields.has(field));
        const contextUsageDirty = dirtyFields.has('codexZcodeContextUsage');
        const codexDirty =
          dirtyFields.has('codexCompaction') ||
          dirtyFields.has('codexOptimizeMultiAgentV2') ||
          dirtyFields.has('codexIdentityConfuse') ||
          dirtyFields.has('codexCacheAffinityStrategy') ||
          quotaChanges.length > 0 ||
          contextUsageDirty ||
          outboundDirty ||
          abnormalReasoningRetryDirty;
        if (codexDirty) {
          if (contextUsageDirty || quotaChanges.length > 0) {
            const codexNode = doc.getIn(['codex'], true);
            if (
              codexNode &&
              !isMap(codexNode) &&
              !(isScalar(codexNode) && codexNode.value == null)
            ) {
              throw new VisualConfigApplyError('visual_apply_failed');
            }
          }
          if (
            outboundDirty &&
            (isAlias(doc.getIn(['codex'], true)) || isAlias(doc.getIn(['codex', 'outbound'], true)))
          ) {
            throw new VisualConfigApplyError('visual_apply_failed');
          }
          if (
            dirtyFields.has('codexCacheAffinityStrategy') &&
            (isAlias(doc.getIn(['codex'], true)) ||
              isAlias(doc.getIn(['codex', 'cache-affinity'], true)))
          ) {
            throw new VisualConfigApplyError('visual_apply_failed');
          }
          ensureMapInDoc(doc, ['codex']);
          for (const [field, parent, key] of quotaChanges) {
            const node = doc.getIn(['codex', parent], true);
            if (node && !isMap(node) && !(isScalar(node) && node.value == null)) {
              throw new VisualConfigApplyError('visual_apply_failed');
            }
            ensureMapInDoc(doc, ['codex', parent]);
            setBooleanInDoc(doc, ['codex', parent, key], values[field]);
          }
          if (contextUsageDirty) {
            if (!isZcodeContextUsageMode(values.codexZcodeContextUsage)) {
              throw new VisualConfigApplyError('visual_apply_failed');
            }
            doc.setIn(['codex', 'zcode-context-usage'], values.codexZcodeContextUsage);
          }
          if (dirtyFields.has('codexCacheAffinityStrategy')) {
            if (!isCodexCacheAffinityStrategy(values.codexCacheAffinityStrategy)) {
              throw new VisualConfigApplyError('visual_apply_failed');
            }
            ensureMapInDoc(doc, ['codex', 'cache-affinity']);
            doc.setIn(['codex', 'cache-affinity', 'strategy'], values.codexCacheAffinityStrategy);
          }
          if (outboundDirty) {
            ensureMapInDoc(doc, ['codex', 'outbound']);
            for (const [field, key, isKnown] of CODEX_OUTBOUND_FIELDS) {
              if (!dirtyFields.has(field)) continue;
              const value = values[field].trim();
              if (field === 'codexOutboundWebsocketThresholdBytes') {
                if (value !== '' && getNonNegativeIntegerError(value)) {
                  throw new VisualConfigApplyError('visual_apply_failed');
                }
                setIntFromStringInDoc(doc, ['codex', 'outbound', key], value);
                continue;
              }
              if (value === '') {
                if (docHas(doc, ['codex', 'outbound', key]))
                  doc.deleteIn(['codex', 'outbound', key]);
                continue;
              }
              if (!isKnown(value)) throw new VisualConfigApplyError('visual_apply_failed');
              doc.setIn(['codex', 'outbound', key], value);
            }
            deleteIfMapEmpty(doc, ['codex', 'outbound']);
          }
          if (dirtyFields.has('codexIdentityConfuse')) {
            setBooleanInDoc(doc, ['codex', 'identity-confuse'], values.codexIdentityConfuse);
          }
          if (dirtyFields.has('codexCompaction')) {
            const parent = ['codex', 'compaction'];
            const compact = values.codexCompaction;
            const node = doc.getIn(parent, true);
            if ((node && !isMap(node)) || !['codex', 'legacy'].includes(compact.profile))
              throw new VisualConfigApplyError('visual_apply_failed');
            for (const [field, key] of [
              ['profile', 'prompt-profile'],
              ['prompt', 'summary-prompt'],
              ['prefix', 'summary-prefix'],
            ] as const) {
              if (compact[field] === baselineValues.codexCompaction[field]) continue;
              const path = [...parent, key];
              if (isAlias(doc.getIn(path, true))) throw new VisualConfigApplyError('visual_apply_failed');
              if (compact[field] === '' || (field === 'profile' && compact.profile === 'codex')) {
                doc.deleteIn(path);
              } else {
                ensureMapInDoc(doc, parent);
                doc.setIn(path, compact[field]);
              }
            }
            deleteIfMapEmpty(doc, parent);
          }
          if (dirtyFields.has('codexOptimizeMultiAgentV2')) {
            setBooleanInDoc(
              doc,
              ['codex', 'optimize-multi-agent-v2'],
              values.codexOptimizeMultiAgentV2
            );
          }
          if (abnormalReasoningRetryDirty) {
            ensureMapInDoc(doc, ['codex', 'abnormal-reasoning-retry']);
            if (
              dirtyFields.has('codexAbnormalReasoningRetryAction') ||
              dirtyFields.has('codexAbnormalReasoningRetryEnabled')
            ) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'action'],
                values.codexAbnormalReasoningRetryAction
              );
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'enabled'],
                values.codexAbnormalReasoningRetryAction !== 'disabled'
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryModelContains')) {
              setStringListInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'model-contains'],
                values.codexAbnormalReasoningRetryModelContains
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryReasoningEfforts')) {
              setStringListInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'reasoning-efforts'],
                values.codexAbnormalReasoningRetryReasoningEfforts
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryReasoningTokens')) {
              setIntListFromStringsInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'reasoning-tokens'],
                values.codexAbnormalReasoningRetryReasoningTokens
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryAuthKinds')) {
              setStringListInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'auth-kinds'],
                values.codexAbnormalReasoningRetryAuthKinds
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryAuthIds')) {
              setStringListInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'auth-ids'],
                values.codexAbnormalReasoningRetryAuthIds
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryStreamBuffer')) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'stream-buffer'],
                values.codexAbnormalReasoningRetryStreamBuffer
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryStreamBufferMaxBytes')) {
              setIntFromStringInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'stream-buffer-max-bytes'],
                values.codexAbnormalReasoningRetryStreamBufferMaxBytes
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryMaxRetries')) {
              setIntFromStringInDoc(
                doc,
                ['codex', 'abnormal-reasoning-retry', 'max-retries'],
                values.codexAbnormalReasoningRetryMaxRetries
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryExhaustedBehavior')) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'exhausted-behavior'],
                values.codexAbnormalReasoningRetryExhaustedBehavior
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryClientUsageAggregation')) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'client-usage-aggregation'],
                values.codexAbnormalReasoningRetryClientUsageAggregation
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryDeliveryPolicy')) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'delivery-policy'],
                values.codexAbnormalReasoningRetryDeliveryPolicy
              );
            }
            if (dirtyFields.has('codexAbnormalReasoningRetryFallbackPolicy')) {
              doc.setIn(
                ['codex', 'abnormal-reasoning-retry', 'fallback-policy'],
                values.codexAbnormalReasoningRetryFallbackPolicy
              );
            }
            const hedgedRetryDirty =
              dirtyFields.has('codexAbnormalReasoningRetryHedgedRetryEnabled') ||
              dirtyFields.has('codexAbnormalReasoningRetryHedgedRetryMode') ||
              dirtyFields.has('codexAbnormalReasoningRetryHedgeDelayMs') ||
              dirtyFields.has('codexAbnormalReasoningRetryRequireDistinctAuth');
            if (hedgedRetryDirty) {
              ensureMapInDoc(doc, ['codex', 'abnormal-reasoning-retry', 'hedged-retry']);
              if (dirtyFields.has('codexAbnormalReasoningRetryHedgedRetryEnabled')) {
                doc.setIn(
                  ['codex', 'abnormal-reasoning-retry', 'hedged-retry', 'enabled'],
                  values.codexAbnormalReasoningRetryHedgedRetryEnabled
                );
              }
              if (dirtyFields.has('codexAbnormalReasoningRetryHedgedRetryMode')) {
                doc.setIn(
                  ['codex', 'abnormal-reasoning-retry', 'hedged-retry', 'mode'],
                  values.codexAbnormalReasoningRetryHedgedRetryMode
                );
              }
              if (dirtyFields.has('codexAbnormalReasoningRetryHedgeDelayMs')) {
                setIntFromStringInDoc(
                  doc,
                  ['codex', 'abnormal-reasoning-retry', 'hedged-retry', 'hedge-delay-ms'],
                  values.codexAbnormalReasoningRetryHedgeDelayMs
                );
              }
              if (dirtyFields.has('codexAbnormalReasoningRetryRequireDistinctAuth')) {
                doc.setIn(
                  ['codex', 'abnormal-reasoning-retry', 'hedged-retry', 'require-distinct-auth'],
                  values.codexAbnormalReasoningRetryRequireDistinctAuth
                );
              }
            }
            deleteIfMapEmpty(doc, ['codex', 'abnormal-reasoning-retry', 'hedged-retry']);
            deleteIfMapEmpty(doc, ['codex', 'abnormal-reasoning-retry']);
          }
          deleteIfMapEmpty(doc, ['codex']);
        }

        const quotaDirty =
          dirtyFields.has('quotaSwitchProject') ||
          dirtyFields.has('quotaSwitchPreviewModel') ||
          dirtyFields.has('quotaAntigravityCredits');
        if (quotaDirty) {
          ensureMapInDoc(doc, ['quota-exceeded']);
          if (dirtyFields.has('quotaSwitchProject')) {
            doc.setIn(['quota-exceeded', 'switch-project'], values.quotaSwitchProject);
          }
          if (dirtyFields.has('quotaSwitchPreviewModel')) {
            doc.setIn(['quota-exceeded', 'switch-preview-model'], values.quotaSwitchPreviewModel);
          }
          if (dirtyFields.has('quotaAntigravityCredits')) {
            doc.setIn(['quota-exceeded', 'antigravity-credits'], values.quotaAntigravityCredits);
          }
          deleteIfMapEmpty(doc, ['quota-exceeded']);
        }

        const routingDirty =
          dirtyFields.has('routingStrategy') ||
          dirtyFields.has('autoModelEnabled') ||
          dirtyFields.has('autoModelCandidates') ||
          dirtyFields.has('routingSessionAffinity') ||
          dirtyFields.has('routingSessionAffinityTTL') ||
          dirtyFields.has('routingSessionAffinitySubagents') ||
          dirtyFields.has('routingSessionAffinityRebindOn') ||
          dirtyFields.has('routingSessionAffinityRebindOnModels');
        if (routingDirty) {
          const autoDirty = dirtyFields.has('autoModelEnabled') || dirtyFields.has('autoModelCandidates');
          if (autoDirty && (isAlias(doc.getIn(['routing'], true)) || isAlias(doc.getIn(['routing', 'auto-model'], true)))) {
            throw new VisualConfigApplyError('visual_apply_failed');
          }
          ensureMapInDoc(doc, ['routing']);
          if (autoDirty) {
            if (!useAuthStore.getState().supportsAutoModel) {
              throw new Error('This Core does not support configurable auto model selection');
            }
            const path = ['routing', 'auto-model'];
            ensureMapInDoc(doc, path);
            if (dirtyFields.has('autoModelEnabled')) {
              doc.setIn([...path, 'enabled'], values.autoModelEnabled);
            }
            if (dirtyFields.has('autoModelCandidates')) {
              const names = values.autoModelCandidates.split('\n').map((name) => name.trim()).filter(Boolean);
              doc.setIn([...path, 'candidates'], names);
            }
          }
          if (dirtyFields.has('routingStrategy')) {
            doc.setIn(['routing', 'strategy'], values.routingStrategy);
          }
          if (dirtyFields.has('routingSessionAffinity')) {
            setBooleanInDoc(doc, ['routing', 'session-affinity'], values.routingSessionAffinity);
          }
          if (dirtyFields.has('routingSessionAffinityTTL')) {
            setStringInDoc(
              doc,
              ['routing', 'session-affinity-ttl'],
              values.routingSessionAffinityTTL
            );
          }
          if (dirtyFields.has('routingSessionAffinitySubagents')) {
            setBooleanInDoc(
              doc,
              ['routing', 'session-affinity-subagents'],
              values.routingSessionAffinitySubagents
            );
          }
          if (dirtyFields.has('routingSessionAffinityRebindOn')) {
            setStringInDoc(
              doc,
              ['routing', 'session-affinity-rebind-on'],
              values.routingSessionAffinityRebindOn
            );
          }
          if (dirtyFields.has('routingSessionAffinityRebindOnModels')) {
            setStringListInDoc(
              doc,
              ['routing', 'session-affinity-rebind-on-models'],
              values.routingSessionAffinityRebindOnModels
            );
          }
          deleteIfMapEmpty(doc, ['routing']);
        }

        const modelsCatalogDirty =
          dirtyFields.has('modelsCatalog') ||
          dirtyFields.has('modelsCodexCatalog') ||
          dirtyFields.has('modelsDevinCatalog');
        if (modelsCatalogDirty) {
          ensureMapInDoc(doc, ['models']);
          if (dirtyFields.has('modelsCatalog')) {
            setStringInDoc(doc, ['models', 'catalog'], values.modelsCatalog);
          }
          if (dirtyFields.has('modelsCodexCatalog')) {
            setStringInDoc(doc, ['models', 'codex-catalog'], values.modelsCodexCatalog);
          }
          if (dirtyFields.has('modelsDevinCatalog')) {
            setStringInDoc(doc, ['models', 'devin-catalog'], values.modelsDevinCatalog);
          }
          deleteIfMapEmpty(doc, ['models']);
        }

        const keepaliveSeconds =
          typeof values.streaming?.keepaliveSeconds === 'string'
            ? values.streaming.keepaliveSeconds
            : '';
        const bootstrapRetries =
          typeof values.streaming?.bootstrapRetries === 'string'
            ? values.streaming.bootstrapRetries
            : '';
        const nonstreamKeepaliveInterval =
          typeof values.streaming?.nonstreamKeepaliveInterval === 'string'
            ? values.streaming.nonstreamKeepaliveInterval
            : '';

        const streamingDirty =
          dirtyFields.has('streaming.keepaliveSeconds') ||
          dirtyFields.has('streaming.sendKeepaliveBeforeFt') ||
          dirtyFields.has('streaming.bootstrapRetries');
        if (streamingDirty) {
          ensureMapInDoc(doc, ['streaming']);
          if (dirtyFields.has('streaming.keepaliveSeconds')) {
            setIntFromStringInDoc(doc, ['streaming', 'keepalive-seconds'], keepaliveSeconds);
          }
          if (dirtyFields.has('streaming.sendKeepaliveBeforeFt')) {
            setBooleanInDoc(
              doc,
              ['streaming', 'send-keepalive-before-ft'],
              Boolean(values.streaming?.sendKeepaliveBeforeFt)
            );
          }
          if (dirtyFields.has('streaming.bootstrapRetries')) {
            setIntFromStringInDoc(doc, ['streaming', 'bootstrap-retries'], bootstrapRetries);
          }
          deleteIfMapEmpty(doc, ['streaming']);
        }

        if (dirtyFields.has('streaming.nonstreamKeepaliveInterval')) {
          setIntFromStringInDoc(doc, ['nonstream-keepalive-interval'], nonstreamKeepaliveInterval);
        }

        if (dirtyFields.has('reasoningEffortRules')) {
          if (!useAuthStore.getState().supportsReasoningEffortPolicy) {
            throw new Error('Core does not support reasoning effort policies');
          }
          syncReasoningEffortRules(doc, baselineValues.reasoningEffortRules, values.reasoningEffortRules);
        }

        if (hasPayloadDirtyFields(dirtyFields)) {
          ensureMapInDoc(doc, ['payload']);
          if (dirtyFields.has('payloadDefaultRules')) {
            syncPayloadRuleSequence(
              doc,
              'default',
              baselineValues.payloadDefaultRules,
              values.payloadDefaultRules,
              false
            );
          }
          if (dirtyFields.has('payloadDefaultRawRules')) {
            syncPayloadRuleSequence(
              doc,
              'default-raw',
              baselineValues.payloadDefaultRawRules,
              values.payloadDefaultRawRules,
              true
            );
          }
          if (dirtyFields.has('payloadOverrideRules')) {
            syncPayloadRuleSequence(
              doc,
              'override',
              baselineValues.payloadOverrideRules,
              values.payloadOverrideRules,
              false
            );
          }
          if (dirtyFields.has('payloadOverrideRawRules')) {
            syncPayloadRuleSequence(
              doc,
              'override-raw',
              baselineValues.payloadOverrideRawRules,
              values.payloadOverrideRawRules,
              true
            );
          }
          if (dirtyFields.has('payloadReplaceRules')) {
            syncPayloadReplaceSequence(doc, baselineValues.payloadReplaceRules, values.payloadReplaceRules);
          }
          if (dirtyFields.has('payloadFilterRules')) {
            syncPayloadFilterSequence(
              doc,
              baselineValues.payloadFilterRules,
              values.payloadFilterRules
            );
          }
          deleteIfMapEmpty(doc, ['payload']);
        }

        writeCoreFields(doc, values, dirtyFields);
        return applyVisualProjection(currentYaml, before, doc);
      } catch (error: unknown) {
        if (error instanceof VisualConfigApplyError) throw error;
        if (error instanceof UnsafeConfigNumberError)
          throw new VisualConfigApplyError('visual.validation.unsafe_integer_use_source');
        // 不将包含配置值的底层 YAML 异常带入 UI，也不返回原文伪装成成功。
        throw new VisualConfigApplyError('visual_apply_failed');
      }
    },
    [baselineValues, payloadBaseline, dirtyFields, visualValues]
  );

  const setVisualValues = useCallback((newValues: Partial<VisualConfigValues>) => {
    dispatch({ type: 'set_values', values: newValues });
  }, []);

  return {
    visualValues,
    visualDirty,
    visualDirtyFields: dirtyFields as ReadonlySet<string>,
    visualParseError,
    visualValidationErrors,
    visualHasPayloadValidationErrors,
    loadVisualValuesFromYaml,
    applyVisualChangesToYaml,
    setVisualValues,
  };
}

export const VISUAL_CONFIG_PROTOCOL_OPTIONS = [
  {
    value: '',
    labelKey: 'config_management.visual.payload_rules.provider_default',
    defaultLabel: 'Default',
  },
  {
    value: 'openai',
    labelKey: 'config_management.visual.payload_rules.provider_openai',
    defaultLabel: 'OpenAI',
  },
  {
    value: 'openai-response',
    labelKey: 'config_management.visual.payload_rules.provider_openai_response',
    defaultLabel: 'OpenAI Response',
  },
  {
    value: 'gemini',
    labelKey: 'config_management.visual.payload_rules.provider_gemini',
    defaultLabel: 'Gemini',
  },
  {
    value: 'claude',
    labelKey: 'config_management.visual.payload_rules.provider_claude',
    defaultLabel: 'Claude',
  },
  {
    value: 'codex',
    labelKey: 'config_management.visual.payload_rules.provider_codex',
    defaultLabel: 'Codex',
  },
  {
    value: 'antigravity',
    labelKey: 'config_management.visual.payload_rules.provider_antigravity',
    defaultLabel: 'Antigravity',
  },
] as const;

export const VISUAL_CONFIG_PAYLOAD_VALUE_TYPE_OPTIONS = [
  {
    value: 'string',
    labelKey: 'config_management.visual.payload_rules.value_type_string',
    defaultLabel: 'String',
  },
  {
    value: 'number',
    labelKey: 'config_management.visual.payload_rules.value_type_number',
    defaultLabel: 'Number',
  },
  {
    value: 'boolean',
    labelKey: 'config_management.visual.payload_rules.value_type_boolean',
    defaultLabel: 'Boolean',
  },
  {
    value: 'json',
    labelKey: 'config_management.visual.payload_rules.value_type_json',
    defaultLabel: 'JSON',
  },
] as const satisfies ReadonlyArray<{
  value: PayloadParamValueType;
  labelKey: string;
  defaultLabel: string;
}>;

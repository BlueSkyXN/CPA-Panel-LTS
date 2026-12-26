import type { LiteralReplacementDraft, PatternReplacementDraft } from '@/components/providers/sensitiveReplacementDraft';
import { CORE_DEFAULT_VALUES, type CoreFieldId, type CoreFieldValues } from './coreConfigFields';
import { FLOW_DEFAULT_VALUES, type FlowControlValues } from '@/lts/flowControl/model';

export type PayloadParamValueType = 'string' | 'number' | 'boolean' | 'json';
export type DisableImageGenerationMode = 'false' | 'true' | 'chat' | 'passthrough';
export type RoutingStrategy = 'round-robin' | 'weighted-round-robin' | 'fill-first';
export type PluginStoreAuthType = 'none' | 'bearer' | 'basic' | 'header' | 'github-token';
export type PluginStoreAuthApplyTo = 'registry' | 'metadata' | 'artifact';
export type CodexAbnormalReasoningRetryAction = 'retry' | 'observe-only' | 'disabled';
export type CodexAbnormalReasoningRetryExhaustedBehavior = 'error' | 'pass-through';
export type CodexAbnormalReasoningRetryClientUsageAggregation =
  | 'delivered-only'
  | 'sum'
  | 'sum-with-delivered-total';
export type CodexAbnormalReasoningRetryDeliveryPolicy =
  | 'best-non-special'
  | 'first-non-special'
  | 'max-output'
  | 'latest';
export type CodexAbnormalReasoningRetryFallbackPolicy =
  | 'best-special'
  | 'max-output-special'
  | 'latest-special';
export type CodexAbnormalReasoningRetryHedgedRetryMode = 'speed' | 'quality';
export type PayloadParamValidationErrorCode =
  | 'payload_invalid_number'
  | 'payload_invalid_boolean'
  | 'payload_invalid_json'
  | 'payload_invalid_request_paths';

export type VisualConfigFieldPath =
  | CoreFieldId
  | 'antigravitySensitiveWordsReplace'
  | 'devinSensitiveWordsReplace'
  | 'antigravitySensitivePatternsReplace'
  | 'devinSensitivePatternsReplace'
	| 'reasoningEffortRules'
  | 'flowControlRulesText'
  | 'port'
  | 'maxRequestBodyBytes'
  | 'tlsHandshakeTimeoutSeconds'
  | 'modelsCatalog'
  | 'modelsCodexCatalog'
  | 'modelsDevinCatalog'
  | 'errorLogsMaxFiles'
  | 'logsMaxTotalSizeMb'
  | 'redisUsageQueueRetentionSeconds'
  | 'requestRetry'
  | 'maxRetryCredentials'
  | 'maxRetryInterval'
  | 'transientErrorCooldownSeconds'
  | 'authAutoRefreshWorkers'
  | 'codexAbnormalReasoningRetryStreamBufferMaxBytes'
  | 'codexOutboundWebsocketThresholdBytes'
  | 'codexAbnormalReasoningRetryMaxRetries'
  | 'codexAbnormalReasoningRetryHedgeDelayMs'
  | 'codexAbnormalReasoningRetryReasoningTokens'
  | 'streaming.keepaliveSeconds'
  | 'streaming.bootstrapRetries'
  | 'streaming.nonstreamKeepaliveInterval';

export type VisualConfigValidationErrorCode =
  | 'core_tools'
  | 'core_size'
  | 'core_snapshot'
  | 'core_delay'
  | 'core_duration'
  | 'core_native_version'
  | 'core_range'
  | 'core_mapping'
  | 'core_ports'
  | 'core_unsupported'
  | 'sensitive_replacements_invalid'
	| 'reasoning_effort_rules'
  | 'flow_control_config'
  | 'port_range'
  | 'non_negative_integer'
  | 'integer'
  | 'unsafe_integer_use_source'
  | 'invalid_catalog_source'
  | 'integer_range_1_3600';

export type VisualConfigValidationErrors = Partial<
  Record<VisualConfigFieldPath, VisualConfigValidationErrorCode>
>;

export type PayloadParamEntry = {
  id: string;
  path: string;
  valueType: PayloadParamValueType;
  value: string;
};

export type PayloadHeaderEntry = {
  id: string;
  name: string;
  value: string;
};

export type PayloadModelEntry = {
  id: string;
  name: string;
  protocol?: string;
  scope?: string;
  authKind?: string;
  requestPaths?: string[];
  fromProtocol?: string;
  headers?: PayloadHeaderEntry[];
  match?: PayloadParamEntry[];
  notMatch?: PayloadParamEntry[];
  exist?: string[];
  notExist?: string[];
};

export type PayloadRule = {
  id: string;
  models: PayloadModelEntry[];
  params: PayloadParamEntry[];
};

export const PAYLOAD_REPLACE_ROLES = ['user', 'system', 'developer'] as const;

export function isPayloadReplaceRole(value: string): boolean {
  return PAYLOAD_REPLACE_ROLES.some((role) => role === value);
}

export type PayloadReplaceRule = {
  id: string;
  models: PayloadRule['models'];
  /** Paths select path mode when present, even if the draft list is empty. */
  target: { role: string; all: boolean; positions: string; paths?: string[] };
  replacements: { id: string; from: string; to: string; regex?: boolean }[];
  /** Malformed source shape; clear explicitly after repairing the draft. */
  invalid?: boolean;
};

export type PayloadFilterRule = {
  id: string;
  models: PayloadModelEntry[];
  params: string[];
};

export type ReasoningEffortRule = {
  id: string;
  models: string[];
  mode: string;
  effort: string;
  sourceFingerprint?: string;
};

export interface StreamingConfig {
  keepaliveSeconds: string;
  sendKeepaliveBeforeFt: boolean;
  bootstrapRetries: string;
  nonstreamKeepaliveInterval: string;
}

export type PluginStoreAuthRule = {
  id: string;
  match: string;
  applyTo: PluginStoreAuthApplyTo[];
  type: PluginStoreAuthType;
  tokenEnv: string;
  usernameEnv: string;
  passwordEnv: string;
  headerName: string;
  headerValueEnv: string;
  allowInsecure: boolean;
};

export type VisualConfigValues = FlowControlValues & CoreFieldValues & {
  host: string;
  port: string;
  maxRequestBodyBytes: string;
  tlsEnable: boolean;
  tlsCert: string;
  tlsKey: string;
  rmAllowRemote: boolean;
  rmSecretKey: string;
  githubToken: string;
  rmDisableControlPanel: boolean;
  rmDisableAutoUpdatePanel: boolean;
  rmPanelRepo: string;
  authDir: string;
  apiKeysText: string;
  googleUltraClientId: string;
  googleUltraClientSecret: string;
  googleUltraClientVersion: string;
  pluginsEnabled: boolean;
  pluginStoreSources: string[];
  pluginStoreAuth: PluginStoreAuthRule[];
  debug: boolean;
  commercialMode: boolean;
  loggingToFile: boolean;
  logsMaxTotalSizeMb: string;
  errorLogsMaxFiles: string;
  usageStatisticsEnabled: boolean;
  redisUsageQueueRetentionSeconds: string;
  proxyUrl: string;
  tlsHandshakeTimeoutSeconds: string;
  forceModelPrefix: boolean;
  passthroughHeaders: boolean;
  requestRetry: string;
  maxRetryCredentials: string;
  maxRetryInterval: string;
  transientErrorCooldownSeconds: string;
  disableCooling: boolean;
  disableImageGeneration: DisableImageGenerationMode;
  codexVideo: boolean;
  gptImage2BaseModel: string;
  authAutoRefreshWorkers: string;
  quotaSwitchProject: boolean;
  quotaSwitchPreviewModel: boolean;
  quotaAntigravityCredits: boolean;
  routingStrategy: RoutingStrategy;
  autoModelEnabled: boolean;
  autoModelCandidates: string;
  routingSessionAffinity: boolean;
  routingSessionAffinityTTL: string;
  routingSessionAffinitySubagents: boolean;
  routingSessionAffinityRebindOn: string;
  routingSessionAffinityRebindOnModels: string[];
  modelsCatalog: string;
  modelsCodexCatalog: string;
  modelsDevinCatalog: string;
  wsAuth: boolean;
  antigravitySignatureCacheEnabled: boolean;
  antigravitySensitiveWordsReplace: LiteralReplacementDraft[];
  devinSensitiveWordsReplace: LiteralReplacementDraft[];
  antigravitySensitivePatternsReplace: PatternReplacementDraft[];
  devinSensitivePatternsReplace: PatternReplacementDraft[];
  antigravitySensitiveWords: string[];
  devinSensitiveWords: string[];
  antigravitySignatureBypassStrict: boolean;
  claudeCloakCacheTtl: import('./provider').ClaudeCacheTTL;
  claudeHeaderUserAgent: string;
  claudeHeaderPackageVersion: string;
  claudeHeaderRuntimeVersion: string;
  claudeHeaderOs: string;
  claudeHeaderArch: string;
  claudeHeaderTimeout: string;
  claudeHeaderStabilizeDeviceProfile: boolean;
  codexHeaderUserAgent: string;
  codexHeaderBetaFeatures: string;
  codexCompaction: { profile: string; prompt: string; prefix: string };
  codexOptimizeMultiAgentV2: boolean;
  codexRateLimitContinuityEnabled: boolean;
  codexLunaReserveEnabled: boolean;
  codexLunaReserveAutoFallback: boolean;
  codexIdentityConfuse: boolean;
  codexZcodeContextUsage: string;
  // Empty means the Core default; unknown values remain visible and untouched.
  codexCacheAffinityStrategy: string;
  // codex.outbound: empty means the Core default; unknown values remain visible and untouched.
  codexOutboundTransport: string;
  codexOutboundWebsocketThresholdBytes: string;
  codexOutboundRequestCompression: string;
  codexOutboundAcceptEncoding: string;
  codexAbnormalReasoningRetryAction: CodexAbnormalReasoningRetryAction;
  codexAbnormalReasoningRetryEnabled: boolean;
  codexAbnormalReasoningRetryModelContains: string[];
  codexAbnormalReasoningRetryReasoningEfforts: string[];
  codexAbnormalReasoningRetryReasoningTokens: string[];
  codexAbnormalReasoningRetryAuthKinds: string[];
  codexAbnormalReasoningRetryAuthIds: string[];
  codexAbnormalReasoningRetryStreamBuffer: boolean;
  codexAbnormalReasoningRetryStreamBufferMaxBytes: string;
  codexAbnormalReasoningRetryMaxRetries: string;
  codexAbnormalReasoningRetryExhaustedBehavior: CodexAbnormalReasoningRetryExhaustedBehavior;
  codexAbnormalReasoningRetryClientUsageAggregation: CodexAbnormalReasoningRetryClientUsageAggregation;
  codexAbnormalReasoningRetryDeliveryPolicy: CodexAbnormalReasoningRetryDeliveryPolicy;
  codexAbnormalReasoningRetryFallbackPolicy: CodexAbnormalReasoningRetryFallbackPolicy;
  codexAbnormalReasoningRetryHedgedRetryEnabled: boolean;
  codexAbnormalReasoningRetryHedgedRetryMode: CodexAbnormalReasoningRetryHedgedRetryMode;
  codexAbnormalReasoningRetryHedgeDelayMs: string;
  codexAbnormalReasoningRetryRequireDistinctAuth: boolean;
  payloadDefaultRules: PayloadRule[];
  payloadDefaultRawRules: PayloadRule[];
  payloadOverrideRules: PayloadRule[];
  payloadOverrideRawRules: PayloadRule[];
  payloadFilterRules: PayloadFilterRule[];
  payloadReplaceRules: PayloadReplaceRule[];
  reasoningEffortRules: ReasoningEffortRule[];
  streaming: StreamingConfig;
};

export const makeClientId = () => {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
};

export const DEFAULT_VISUAL_VALUES: VisualConfigValues = {
  ...CORE_DEFAULT_VALUES,
  ...FLOW_DEFAULT_VALUES,
  host: '',
  port: '',
  maxRequestBodyBytes: '',
  tlsEnable: false,
  tlsCert: '',
  tlsKey: '',
  rmAllowRemote: false,
  rmSecretKey: '',
  githubToken: '',
  rmDisableControlPanel: false,
  rmDisableAutoUpdatePanel: false,
  rmPanelRepo: '',
  authDir: '',
  apiKeysText: '',
  googleUltraClientId: '',
  googleUltraClientSecret: '',
  googleUltraClientVersion: '',
  pluginsEnabled: false,
  pluginStoreSources: [],
  pluginStoreAuth: [],
  debug: false,
  commercialMode: false,
  loggingToFile: false,
  logsMaxTotalSizeMb: '',
  errorLogsMaxFiles: '',
  usageStatisticsEnabled: false,
  redisUsageQueueRetentionSeconds: '',
  proxyUrl: '',
  tlsHandshakeTimeoutSeconds: '',
  forceModelPrefix: false,
  passthroughHeaders: false,
  requestRetry: '',
  maxRetryCredentials: '',
  maxRetryInterval: '',
  transientErrorCooldownSeconds: '',
  disableCooling: false,
  disableImageGeneration: 'false',
  codexVideo: false,
  gptImage2BaseModel: '',
  authAutoRefreshWorkers: '',
  quotaSwitchProject: false,
  quotaSwitchPreviewModel: false,
  quotaAntigravityCredits: false,
  routingStrategy: 'round-robin',
  autoModelEnabled: false,
  autoModelCandidates: '',
  routingSessionAffinity: false,
  routingSessionAffinityTTL: '',
  routingSessionAffinitySubagents: true,
  routingSessionAffinityRebindOn: '',
  routingSessionAffinityRebindOnModels: [],
  modelsCatalog: '',
  modelsCodexCatalog: '',
  modelsDevinCatalog: '',
  wsAuth: true,
  antigravitySignatureCacheEnabled: true,
  antigravitySensitiveWordsReplace: [],
  devinSensitiveWordsReplace: [],
  antigravitySensitivePatternsReplace: [],
  devinSensitivePatternsReplace: [],
  antigravitySensitiveWords: [],
  devinSensitiveWords: [],
  antigravitySignatureBypassStrict: false,
  claudeCloakCacheTtl: '',
  claudeHeaderUserAgent: '',
  claudeHeaderPackageVersion: '',
  claudeHeaderRuntimeVersion: '',
  claudeHeaderOs: '',
  claudeHeaderArch: '',
  claudeHeaderTimeout: '',
  claudeHeaderStabilizeDeviceProfile: false,
  codexHeaderUserAgent: '',
  codexHeaderBetaFeatures: '',
  codexCompaction: { profile: 'codex', prompt: '', prefix: '' },
  codexOptimizeMultiAgentV2: false,
  codexRateLimitContinuityEnabled: false,
  codexLunaReserveEnabled: false,
  codexLunaReserveAutoFallback: false,
  codexIdentityConfuse: false,
  codexZcodeContextUsage: '',
  codexCacheAffinityStrategy: '',
  codexOutboundTransport: '',
  codexOutboundWebsocketThresholdBytes: '',
  codexOutboundRequestCompression: '',
  codexOutboundAcceptEncoding: '',
  codexAbnormalReasoningRetryAction: 'disabled',
  codexAbnormalReasoningRetryEnabled: false,
  codexAbnormalReasoningRetryModelContains: ['gpt-5.5'],
  codexAbnormalReasoningRetryReasoningEfforts: [],
  codexAbnormalReasoningRetryReasoningTokens: ['516', '1034'],
  codexAbnormalReasoningRetryAuthKinds: ['oauth'],
  codexAbnormalReasoningRetryAuthIds: [],
  codexAbnormalReasoningRetryStreamBuffer: true,
  codexAbnormalReasoningRetryStreamBufferMaxBytes: '16777216',
  codexAbnormalReasoningRetryMaxRetries: '2',
  codexAbnormalReasoningRetryExhaustedBehavior: 'error',
  codexAbnormalReasoningRetryClientUsageAggregation: 'delivered-only',
  codexAbnormalReasoningRetryDeliveryPolicy: 'best-non-special',
  codexAbnormalReasoningRetryFallbackPolicy: 'best-special',
  codexAbnormalReasoningRetryHedgedRetryEnabled: false,
  codexAbnormalReasoningRetryHedgedRetryMode: 'quality',
  codexAbnormalReasoningRetryHedgeDelayMs: '1000',
  codexAbnormalReasoningRetryRequireDistinctAuth: true,
  payloadDefaultRules: [],
  reasoningEffortRules: [],
  payloadDefaultRawRules: [],
  payloadOverrideRules: [],
  payloadOverrideRawRules: [],
  payloadFilterRules: [],
  payloadReplaceRules: [],
  streaming: {
    keepaliveSeconds: '',
    sendKeepaliveBeforeFt: false,
    bootstrapRetries: '',
    nonstreamKeepaliveInterval: '',
  },
};

import { CORE_FIELDS, CORE_FIELD_IDS, type CoreFieldId } from '@/types/coreConfigFields';
import { canonicalYamlKey } from '@/utils/v8VisualProjection';
import type { TFunction } from 'i18next';
import type { VisualConfigValues } from '@/types/visualConfig';

export type ConfigFieldId = Exclude<
  keyof VisualConfigValues,
  'streaming' | 'codexAbnormalReasoningRetryEnabled' | FlowOnlyField
> | `streaming.${keyof VisualConfigValues['streaming']}`;
// Flow-control fields are edited on their own /flow-control page, not here.
type FlowOnlyField =
  | 'flowControlEnabled'
  | 'flowControlVersion'
  | 'flowControlRealtime'
  | 'flowControlResources'
  | 'flowControlIntervalMs'
  | 'flowControlMaxObservers'
  | 'flowControlRulesText'
  | 'flowControlMaxWaiting'
  | 'flowControlMaxWaitingPerKey'
  | 'flowControlMaxWaitMs'
  | 'flowControlMaxBytes'
  | 'flowControlMaxBuckets'
  | 'flowControlMaxHistory';
export type ConfigFieldMeta = {
  labelKey: string;
  yamlKey: string;
  defaultReference?: string;
  fullWidth?: boolean;
  heading?: boolean;
  advanced?: boolean;
  aliases?: string[];
};
const coreFieldMeta = Object.fromEntries(CORE_FIELD_IDS.map((id) => [id, {
  labelKey: `core_config.fields.${id}`,
  yamlKey: CORE_FIELDS[id].path,
  fullWidth: ['multiline', 'mappings', 'triggers', 'tools'].includes(CORE_FIELDS[id].kind),
}])) as Record<CoreFieldId, ConfigFieldMeta>;
export const CONFIG_FIELDS = {
  ...coreFieldMeta,
  host: {
    labelKey: 'config_management.visual.sections.server.host',
    yamlKey: 'host',
    fullWidth: false,
  },
  port: {
    labelKey: 'config_management.visual.sections.server.port',
    yamlKey: 'port',
    fullWidth: false,
  },
  maxRequestBodyBytes: {
    labelKey: 'config_management.visual.additions.maxRequestBodyBytes.label',
    yamlKey: 'server.max-request-body-bytes',
    fullWidth: false,
    aliases: ['body', 'limit', 'max-request-body-bytes', '请求体'],
  },
  tlsEnable: {
    labelKey: 'config_management.visual.sections.tls.enable',
    yamlKey: 'tls.enable',
    fullWidth: false,
  },
  tlsCert: {
    labelKey: 'config_management.visual.sections.tls.cert',
    yamlKey: 'tls.cert',
    fullWidth: true,
  },
  tlsKey: {
    labelKey: 'config_management.visual.sections.tls.key',
    yamlKey: 'tls.key',
    fullWidth: true,
  },
  rmAllowRemote: {
    labelKey: 'config_management.visual.sections.remote.allow_remote',
    yamlKey: 'remote-management.allow-remote',
    fullWidth: false,
  },
  rmDisableControlPanel: {
    labelKey: 'config_management.visual.sections.remote.disable_panel',
    yamlKey: 'remote-management.disable-control-panel',
    fullWidth: false,
  },
  rmDisableAutoUpdatePanel: {
    labelKey: 'config_management.visual.sections.remote.disable_auto_update_panel',
    yamlKey: 'remote-management.disable-auto-update-panel',
    fullWidth: false,
  },
  githubToken: { labelKey: 'credential_actions.github_token', yamlKey: 'server.github-token', fullWidth: true },
  rmSecretKey: {
    labelKey: 'config_management.visual.sections.remote.secret_key',
    yamlKey: 'remote-management.secret-key',
    fullWidth: true,
  },
  rmPanelRepo: {
    labelKey: 'config_management.visual.sections.remote.panel_repo',
    yamlKey: 'remote-management.panel-github-repository',
    fullWidth: true,
  },
  authDir: {
    labelKey: 'config_management.visual.sections.auth.auth_dir',
    yamlKey: 'auth-dir',
    fullWidth: true,
  },
  apiKeysText: {
    labelKey: 'config_management.visual.api_keys.label',
    yamlKey: 'api-keys',
    fullWidth: true,
    heading: false,
  },
  debug: {
    labelKey: 'config_management.visual.sections.system.debug',
    yamlKey: 'debug',
    fullWidth: false,
  },
  commercialMode: {
    labelKey: 'config_management.visual.sections.system.commercial_mode',
    yamlKey: 'commercial-mode',
    fullWidth: false,
  },
  loggingToFile: {
    labelKey: 'config_management.visual.sections.system.logging_to_file',
    yamlKey: 'logging-to-file',
    fullWidth: false,
  },
  logsMaxTotalSizeMb: {
    labelKey: 'config_management.visual.sections.system.logs_max_size',
    yamlKey: 'logs-max-total-size-mb',
    fullWidth: false,
  },
  errorLogsMaxFiles: {
    labelKey: 'config_management.visual.sections.system.error_logs_max_files',
    yamlKey: 'error-logs-max-files',
    fullWidth: false,
  },
  redisUsageQueueRetentionSeconds: {
    labelKey: 'config_management.visual.sections.system.redis_usage_retention',
    yamlKey: 'redis-usage-queue-retention-seconds',
    aliases: ['Redis 保留时间', 'Redis 保留時間'],
    fullWidth: false,
  },
  usageStatisticsEnabled: {
    labelKey: 'config_management.visual.sections.system.usage_statistics_enabled',
    yamlKey: 'usage-statistics-enabled',
    fullWidth: false,
  },
  antigravitySignatureCacheEnabled: {
    labelKey: 'config_management.visual.sections.system.antigravity_signature_cache',
    yamlKey: 'antigravity-signature-cache-enabled',
    fullWidth: false,
  },
  antigravitySignatureBypassStrict: {
    labelKey: 'config_management.visual.sections.system.antigravity_signature_strict',
    yamlKey: 'antigravity-signature-bypass-strict',
    fullWidth: false,
  },
  antigravitySensitiveWordsReplace: {
    labelKey: 'sensitive_replacements.literal_title',
    yamlKey: 'oauth.providers.antigravity.sensitive-words-replace', fullWidth: true,
  },
  antigravitySensitivePatternsReplace: {
    labelKey: 'sensitive_replacements.pattern_title',
    yamlKey: 'oauth.providers.antigravity.sensitive-patterns-replace', fullWidth: true,
  },
  devinSensitiveWordsReplace: {
    labelKey: 'sensitive_replacements.literal_title',
    yamlKey: 'oauth.providers.devin.sensitive-words-replace', fullWidth: true,
  },
  devinSensitivePatternsReplace: {
    labelKey: 'sensitive_replacements.pattern_title',
    yamlKey: 'oauth.providers.devin.sensitive-patterns-replace', fullWidth: true,
  },
  antigravitySensitiveWords: {
    labelKey: 'config_management.visual.sections.system.antigravity_sensitive_words',
    yamlKey: 'antigravity.sensitive-words',
    fullWidth: true,
  },
  devinSensitiveWords: {
    labelKey: 'config_management.visual.sections.system.devin_sensitive_words',
    yamlKey: 'devin.sensitive-words',
    fullWidth: true,
  },
  pluginsEnabled: {
    labelKey: 'config_management.visual.sections.system.plugins_enabled',
    yamlKey: 'plugins.enabled',
    fullWidth: false,
  },
  pluginStoreSources: {
    labelKey: 'config_management.visual.sections.system.plugin_store_sources_label',
    yamlKey: 'plugins.store-sources',
    fullWidth: true,
  },
  pluginStoreAuth: {
    labelKey: 'config_management.visual.sections.system.plugin_store_auth',
    yamlKey: 'plugins.store-auth',
    fullWidth: true,
    heading: true,
  },
  claudeCloakCacheTtl: {
    labelKey: 'providersPage.form.cloakCacheTtl',
    yamlKey: 'upstream.claude.cloak.cache-ttl',
    fullWidth: false,
  },
  claudeHeaderUserAgent: {
    labelKey: 'config_management.visual.sections.headers.user_agent',
    yamlKey: 'claude-header-defaults.user-agent',
    fullWidth: true,
  },
  claudeHeaderPackageVersion: {
    labelKey: 'config_management.visual.sections.headers.package_version',
    yamlKey: 'claude-header-defaults.package-version',
    fullWidth: false,
  },
  claudeHeaderRuntimeVersion: {
    labelKey: 'config_management.visual.sections.headers.runtime_version',
    yamlKey: 'claude-header-defaults.runtime-version',
    fullWidth: false,
  },
  claudeHeaderOs: {
    labelKey: 'config_management.visual.sections.headers.os',
    yamlKey: 'claude-header-defaults.os',
    fullWidth: false,
  },
  claudeHeaderArch: {
    labelKey: 'config_management.visual.sections.headers.arch',
    yamlKey: 'claude-header-defaults.arch',
    fullWidth: false,
  },
  claudeHeaderTimeout: {
    labelKey: 'config_management.visual.sections.headers.timeout',
    yamlKey: 'claude-header-defaults.timeout',
    fullWidth: false,
  },
  claudeHeaderStabilizeDeviceProfile: {
    labelKey: 'config_management.visual.sections.headers.stabilize_device',
    yamlKey: 'claude-header-defaults.stabilize-device-profile',
    fullWidth: false,
  },
  codexHeaderUserAgent: {
    labelKey: 'config_management.visual.sections.headers.user_agent',
    yamlKey: 'codex-header-defaults.user-agent',
    fullWidth: true,
  },
  codexHeaderBetaFeatures: {
    labelKey: 'config_management.visual.sections.headers.beta_features',
    yamlKey: 'codex-header-defaults.beta-features',
    fullWidth: false,
  },
  codexCompaction: {
    labelKey: 'compaction.title',
    yamlKey: 'client.codex.compaction',
    aliases: ['summary-prompt', 'summary-prefix', 'prompt-profile'],
    fullWidth: true,
  },
  codexOptimizeMultiAgentV2: {
    labelKey: 'config_management.visual.sections.headers.codex_optimize_multi_agent_v2',
    yamlKey: 'codex.optimize-multi-agent-v2',
    fullWidth: true,
  },
  codexCacheAffinityStrategy: {
    labelKey: 'codex_cache_affinity.title',
    yamlKey: 'codex.cache-affinity.strategy',
    fullWidth: true,
    heading: false,
    aliases: ['cache', '缓存', 'ZCode', 'ChatGPT'],
  },
  codexRateLimitContinuityEnabled: {
    labelKey: 'codex_luna_reserve.recovery.title',
    yamlKey: 'codex.rate-limit-continuity.enabled',
    fullWidth: true,
    heading: false,
    aliases: ['429', 'quota', '额度', 'GPT-Reserve', 'Luna'],
  },
  codexLunaReserveEnabled: {
    labelKey: 'codex_luna_reserve.enable.title',
    yamlKey: 'codex.luna-reserve.enabled',
    fullWidth: true,
    heading: false,
    aliases: ['429', 'quota', '额度', 'GPT-Reserve', 'Luna'],
  },
  codexLunaReserveAutoFallback: {
    labelKey: 'codex_luna_reserve.auto.title',
    yamlKey: 'codex.luna-reserve.auto-fallback',
    fullWidth: true,
    heading: false,
    aliases: ['429', 'quota', '额度', 'GPT-Reserve', 'Luna'],
  },
  codexZcodeContextUsage: {
    labelKey: 'codex_zcode_context_usage.title',
    yamlKey: 'codex.zcode-context-usage',
    fullWidth: true,
    heading: false,
    aliases: ['token', 'context', '压缩', '上下文', 'GLM', 'zcode'],
  },
  codexOutboundTransport: {
    labelKey: 'codex_outbound.transport.title',
    yamlKey: 'codex.outbound.transport',
    fullWidth: true,
    heading: false,
    aliases: ['websocket', 'WebSocket', 'transport', '传输', 'HTTP'],
  },
  codexOutboundWebsocketThresholdBytes: {
    labelKey: 'codex_outbound.threshold.label',
    yamlKey: 'codex.outbound.websocket-threshold-bytes',
    fullWidth: false,
  },
  codexOutboundRequestCompression: {
    labelKey: 'codex_outbound.request_compression.title',
    yamlKey: 'codex.outbound.request-compression',
    fullWidth: true,
    heading: false,
    aliases: ['zstd', 'compression', '压缩'],
  },
  codexOutboundAcceptEncoding: {
    labelKey: 'codex_outbound.accept_encoding.title',
    yamlKey: 'codex.outbound.accept-encoding',
    fullWidth: true,
    heading: false,
    aliases: ['Accept-Encoding', 'gzip'],
  },
  codexIdentityConfuse: {
    labelKey: 'config_management.visual.sections.headers.codex_identity_confuse',
    yamlKey: 'codex.identity-confuse',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryStreamBuffer: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_stream_buffer',
    yamlKey: 'codex.abnormal-reasoning-retry.stream-buffer',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryHedgedRetryEnabled: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_hedged_retry_enabled',
    yamlKey: 'codex.abnormal-reasoning-retry.hedged-retry.enabled',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryRequireDistinctAuth: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_require_distinct_auth',
    yamlKey: 'codex.abnormal-reasoning-retry.hedged-retry.require-distinct-auth',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryAction: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_action_label',
    yamlKey: 'codex.abnormal-reasoning-retry.action',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryStreamBufferMaxBytes: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_stream_buffer_max_bytes_label',
    yamlKey: 'codex.abnormal-reasoning-retry.stream-buffer-max-bytes',
    defaultReference: '16 MiB (16777216 bytes)',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryHedgeDelayMs: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_hedge_delay_ms_label',
    yamlKey: 'codex.abnormal-reasoning-retry.hedged-retry.hedge-delay-ms',
    defaultReference: '1000 ms',
    aliases: ['对冲延迟', '對沖延遲', 'hedge delay'],
    fullWidth: false,
  },
  codexAbnormalReasoningRetryHedgedRetryMode: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_hedged_retry_mode_label',
    yamlKey: 'codex.abnormal-reasoning-retry.hedged-retry.mode',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryModelContains: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_model_contains_label',
    yamlKey: 'codex.abnormal-reasoning-retry.model-contains',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryReasoningEfforts: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_reasoning_efforts_label',
    yamlKey: 'codex.abnormal-reasoning-retry.reasoning-efforts',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryReasoningTokens: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_reasoning_tokens_label',
    yamlKey: 'codex.abnormal-reasoning-retry.reasoning-tokens',
    fullWidth: true,
  },
  codexAbnormalReasoningRetryMaxRetries: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_max_retries_label',
    yamlKey: 'codex.abnormal-reasoning-retry.max-retries',
    defaultReference: '2',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryExhaustedBehavior: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_exhausted_behavior_label',
    yamlKey: 'codex.abnormal-reasoning-retry.exhausted-behavior',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryClientUsageAggregation: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_client_usage_aggregation_label',
    yamlKey: 'codex.abnormal-reasoning-retry.client-usage-aggregation',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryDeliveryPolicy: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_delivery_policy_label',
    yamlKey: 'codex.abnormal-reasoning-retry.delivery-policy',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryFallbackPolicy: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_fallback_policy_label',
    yamlKey: 'codex.abnormal-reasoning-retry.fallback-policy',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryAuthKinds: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_auth_kinds_label',
    yamlKey: 'codex.abnormal-reasoning-retry.auth-kinds',
    fullWidth: false,
  },
  codexAbnormalReasoningRetryAuthIds: {
    labelKey:
      'config_management.visual.sections.headers.codex_abnormal_reasoning_retry_auth_ids_label',
    yamlKey: 'codex.abnormal-reasoning-retry.auth-ids',
    fullWidth: true,
  },
  proxyUrl: {
    labelKey: 'config_management.visual.sections.network.proxy_url',
    yamlKey: 'proxy-url',
    fullWidth: true,
  },
  tlsHandshakeTimeoutSeconds: {
    labelKey: 'config_management.visual.additions.tlsHandshakeTimeoutSeconds.label',
    yamlKey: 'requests.tls-handshake-timeout-seconds',
    fullWidth: false,
    aliases: ['tls', 'handshake', 'timeout', '握手超时'],
  },
  requestRetry: {
    labelKey: 'config_management.visual.sections.network.request_retry',
    yamlKey: 'request-retry',
    fullWidth: false,
  },
  maxRetryCredentials: {
    labelKey: 'config_management.visual.sections.network.max_retry_credentials',
    yamlKey: 'max-retry-credentials',
    fullWidth: false,
  },
  maxRetryInterval: {
    labelKey: 'config_management.visual.sections.network.max_retry_interval',
    yamlKey: 'max-retry-interval',
    fullWidth: false,
  },
  transientErrorCooldownSeconds: {
    labelKey: 'config_management.visual.sections.network.transient_error_cooldown_seconds',
    yamlKey: 'transient-error-cooldown-seconds',
    fullWidth: false,
  },
  authAutoRefreshWorkers: {
    labelKey: 'config_management.visual.sections.network.auth_auto_refresh_workers',
    yamlKey: 'auth-auto-refresh-workers',
    fullWidth: false,
  },
  googleUltraClientId: {
    labelKey: 'config_management.visual.additions.googleUltraClientId',
    yamlKey: 'oauth.providers.google-ultra.client-id',
    fullWidth: false,
    aliases: ['google-ultra', 'siwg', 'client-id', 'Google(SIWG)'],
  },
  googleUltraClientSecret: {
    labelKey: 'config_management.visual.additions.googleUltraClientSecret',
    yamlKey: 'oauth.providers.google-ultra.client-secret',
    fullWidth: false,
    aliases: ['google-ultra', 'siwg', 'client-secret', 'Google(SIWG)'],
  },
  googleUltraClientVersion: {
    labelKey: 'config_management.visual.additions.googleUltraClientVersion',
    yamlKey: 'oauth.providers.google-ultra.client-version',
    fullWidth: true,
    aliases: ['google-ultra', 'siwg', 'client-version', 'Google(SIWG)'],
  },
  autoModelEnabled: {
    labelKey: 'config_management.visual.sections.network.auto_model',
    yamlKey: 'routing.auto-model.enabled',
    fullWidth: false,
  },
  autoModelCandidates: {
    labelKey: 'config_management.visual.sections.network.auto_model_candidates',
    yamlKey: 'routing.auto-model.candidates',
    fullWidth: true,
  },
  routingStrategy: {
    labelKey: 'config_management.visual.sections.network.routing_strategy',
    yamlKey: 'routing.strategy',
    fullWidth: false,
  },
  disableImageGeneration: {
    labelKey: 'config_management.visual.sections.network.disable_image_generation',
    yamlKey: 'disable-image-generation',
    fullWidth: false,
  },
  codexVideo: {
    labelKey: 'config_management.visual.sections.network.codex_video',
    yamlKey: 'multimedia.codex-video',
    fullWidth: true,
  },
  gptImage2BaseModel: {
    labelKey: 'config_management.visual.sections.network.gpt_image_2_base_model',
    yamlKey: 'gpt-image-2-base-model',
    fullWidth: false,
  },
  routingSessionAffinityTTL: {
    labelKey: 'config_management.visual.sections.network.session_affinity_ttl',
    yamlKey: 'routing.session-affinity-ttl',
    fullWidth: false,
  },
  forceModelPrefix: {
    labelKey: 'config_management.visual.sections.network.force_model_prefix',
    yamlKey: 'force-model-prefix',
    fullWidth: false,
  },
  passthroughHeaders: {
    labelKey: 'config_management.visual.sections.network.passthrough_headers',
    yamlKey: 'passthrough-headers',
    fullWidth: false,
  },
  disableCooling: {
    labelKey: 'config_management.visual.sections.network.disable_cooling',
    yamlKey: 'disable-cooling',
    fullWidth: false,
  },
  routingSessionAffinity: {
    labelKey: 'config_management.visual.sections.network.session_affinity',
    yamlKey: 'routing.session-affinity',
    fullWidth: false,
  },
  routingSessionAffinitySubagents: {
    labelKey: 'config_management.visual.additions.routingSessionAffinitySubagents.label',
    yamlKey: 'routing.session-affinity-subagents',
    fullWidth: false,
    aliases: ['subagent', 'session-affinity-subagents', '子代理'],
  },
  routingSessionAffinityRebindOn: {
    labelKey: 'config_management.visual.additions.routingSessionAffinityRebindOn.label',
    yamlKey: 'routing.session-affinity-rebind-on',
    fullWidth: false,
    aliases: ['rebind', 'session-affinity-rebind-on', '重新绑定'],
  },
  routingSessionAffinityRebindOnModels: {
    labelKey: 'config_management.visual.additions.routingSessionAffinityRebindOnModels.label',
    yamlKey: 'routing.session-affinity-rebind-on-models',
    fullWidth: true,
    aliases: ['rebind', 'never', 'session-affinity-rebind-on-models', '从不重新绑定'],
  },
  modelsCatalog: {
    labelKey: 'config_management.visual.additions.modelCatalogs.general',
    yamlKey: 'models.catalog',
    fullWidth: true,
    aliases: ['models', 'catalog', 'models.catalog', '模型目录'],
  },
  modelsCodexCatalog: {
    labelKey: 'config_management.visual.additions.modelCatalogs.codex',
    yamlKey: 'models.codex-catalog',
    fullWidth: true,
    aliases: ['codex', 'catalog', 'models.codex-catalog', '模型目录'],
  },
  modelsDevinCatalog: {
    labelKey: 'config_management.visual.additions.modelCatalogs.devin',
    yamlKey: 'models.devin-catalog',
    fullWidth: true,
    aliases: ['devin', 'catalog', 'models.devin-catalog', '模型目录'],
  },
  wsAuth: {
    labelKey: 'config_management.visual.sections.network.ws_auth',
    yamlKey: 'ws-auth',
    fullWidth: false,
  },
  quotaSwitchProject: {
    labelKey: 'config_management.visual.sections.quota.switch_project',
    yamlKey: 'quota-exceeded.switch-project',
    fullWidth: false,
  },
  quotaSwitchPreviewModel: {
    labelKey: 'config_management.visual.sections.quota.switch_preview_model',
    yamlKey: 'quota-exceeded.switch-preview-model',
    fullWidth: false,
  },
  quotaAntigravityCredits: {
    labelKey: 'config_management.visual.sections.quota.antigravity_credits',
    yamlKey: 'quota-exceeded.antigravity-credits',
    fullWidth: false,
  },
  'streaming.keepaliveSeconds': {
    labelKey: 'config_management.visual.sections.streaming.keepalive_seconds',
    yamlKey: 'streaming.keepalive-seconds',
    fullWidth: false,
  },
  'streaming.sendKeepaliveBeforeFt': {
    labelKey: 'config_management.visual.additions.sendKeepaliveBeforeFt.label',
    yamlKey: 'streaming.send-keepalive-before-ft',
    fullWidth: false,
    aliases: ['sse', 'heartbeat', 'first token', 'send-keepalive-before-ft', '心跳'],
  },
  'streaming.bootstrapRetries': {
    labelKey: 'config_management.visual.sections.streaming.bootstrap_retries',
    yamlKey: 'streaming.bootstrap-retries',
    fullWidth: false,
  },
  'streaming.nonstreamKeepaliveInterval': {
    labelKey: 'config_management.visual.sections.streaming.nonstream_keepalive',
    yamlKey: 'nonstream-keepalive-interval',
    fullWidth: false,
  },
  payloadReplaceRules: {
    labelKey: 'config_management.visual.payload_replace.title',
    yamlKey: 'requests.payload.replace', fullWidth: true, heading: true,
    aliases: ['user', 'system', 'developer', 'paths', 'positions', 'literal', 'regex', 'RE2'],
  },
  payloadDefaultRules: {
    labelKey: 'config_management.visual.sections.payload.default_rules',
    yamlKey: 'payload.default',
    fullWidth: true,
    heading: true,
  },
  payloadDefaultRawRules: {
    labelKey: 'config_management.visual.sections.payload.default_raw_rules',
    yamlKey: 'payload.default-raw',
    fullWidth: true,
    heading: true,
    advanced: true,
  },
  payloadOverrideRules: {
    labelKey: 'config_management.visual.sections.payload.override_rules',
    yamlKey: 'payload.override',
    fullWidth: true,
    heading: true,
  },
  payloadOverrideRawRules: {
    labelKey: 'config_management.visual.sections.payload.override_raw_rules',
    yamlKey: 'payload.override-raw',
    fullWidth: true,
    heading: true,
    advanced: true,
  },
  reasoningEffortRules: {
    labelKey: 'config_management.visual.reasoning_effort.title',
    yamlKey: 'reasoning-effort',
    fullWidth: true,
    heading: true,
  },
  payloadFilterRules: {
    labelKey: 'config_management.visual.sections.payload.filter_rules',
    yamlKey: 'payload.filter',
    fullWidth: true,
    heading: true,
  },
} satisfies Record<ConfigFieldId, ConfigFieldMeta>;
export type ConfigPage = { id: string; fields: readonly ConfigFieldId[] };
export type ConfigDomain = {
  id: string;
  group: 'foundation' | 'requests' | 'features';
  pages: readonly ConfigPage[];
};
export const CONFIG_DOMAINS = [
  {
    id: 'service',
    group: 'foundation',
    pages: [
      {
        id: 'listener',
        fields: ['host', 'port', 'maxRequestBodyBytes', 'tlsEnable', 'tlsCert', 'tlsKey'],
      },
      {
        id: 'management',
        fields: [
          'rmAllowRemote',
          'rmSecretKey',
          'rmDisableControlPanel',
          'rmDisableAutoUpdatePanel',
          'rmPanelRepo',
          'githubToken',
          'managementBaseUrl',
        ],
      },
      {
        id: 'credentials',
        fields: [
          'apiKeysText',
          'authDir',
          'wsAuth',
          'authAutoRefreshWorkers',
          'googleUltraClientId',
          'googleUltraClientSecret',
          'googleUltraClientVersion',
        ],
      },
      {
        id: 'limits',
        fields: ['apiRequestBodyMaxBytes', 'responseCompressionEnabled', 'responseCompressionMinBytes', 'shutdownTimeout', 'trustedProxies'],
      },
      {
        id: 'discovery',
        fields: ['discoveryEnabled', 'discoveryServiceName', 'discoveryServiceType', 'discoveryAuthRequired', 'discoveryAdvertiseManagement', 'discoverySubtypes', 'discoveryInterfacesInclude', 'discoveryInterfacesExclude'],
      },
      {
        id: 'storage',
        fields: ['kvStoreDisabled', 'kvStorePath', 'kvStoreThoughtSignatureTtl', 'kvStoreSyncMode', 'kvStoreSyncInterval', 'kvStoreTtlRefreshThreshold'],
      },
    ],
  },
  {
    id: 'operations',
    group: 'foundation',
    pages: [
      {
        id: 'runtime',
        fields: ['debug', 'commercialMode', 'modelsCatalog', 'modelsCodexCatalog', 'modelsDevinCatalog'],
      },
      {
        id: 'logging',
        fields: ['loggingToFile', 'logsMaxTotalSizeMb', 'errorLogsMaxFiles', 'requestLog', 'pprofEnable', 'pprofAddr'],
      },
      {
        id: 'usage',
        fields: ['usageStatisticsEnabled', 'redisUsageQueueRetentionSeconds', 'usageDetailMaxRecords'],
      },
      {
        id: 'snapshots',
        fields: ['inFlightSnapshotInterval', 'inFlightStaleAfter', 'inFlightStagingRetention', 'inFlightMaxPartBytes', 'inFlightMaxPartCount', 'inFlightMaxRevisionBytes', 'inFlightMaxAggregateGroups', 'inFlightMaxDetails', 'inFlightMaxStringBytes'],
      },
    ],
  },
  {
    id: 'routing',
    group: 'requests',
    pages: [
      {
        id: 'connection',
        fields: ['proxyUrl', 'tlsHandshakeTimeoutSeconds', 'passthroughHeaders'],
      },
      {
        id: 'selection',
        fields: [
          'routingStrategy',
          'autoModelEnabled',
          'autoModelCandidates',
          'forceModelPrefix',
          'routingSessionAffinity',
          'routingSessionAffinityTTL',
          'routingSessionAffinitySubagents',
          'routingSessionAffinityRebindOn',
          'routingSessionAffinityRebindOnModels',
        ],
      },
      {
        id: 'retries',
        fields: [
          'requestRetry',
          'maxRetryCredentials',
          'maxRetryInterval',
          'transientErrorCooldownSeconds',
          'disableCooling',
          'routingCooldownStatusCode',
          'routingCooldownSaveCooldownStatus',
        ],
      },
      {
        id: 'fallback',
        fields: ['quotaSwitchProject', 'quotaSwitchPreviewModel'],
      },
      {
        id: 'streaming',
        fields: [
          'streaming.keepaliveSeconds',
          'streaming.sendKeepaliveBeforeFt',
          'streaming.bootstrapRetries',
          'streaming.nonstreamKeepaliveInterval',
        ],
      },
      {
        id: 'concurrency',
        fields: ['concurrencyMaxLimit', 'concurrencyCpaHeartbeatTimeout', 'concurrencyCpaCancelBound', 'concurrencyReclaimGrace', 'concurrencyCleanupInterval', 'concurrencyReleaseFlushInterval', 'concurrencyReleaseMaxBackoff', 'concurrencyBusyRetryMin', 'concurrencyBusyRetryMax'],
      },
    ],
  },
  {
    id: 'headers',
    group: 'features',
    pages: [
      {
        id: 'claude',
        fields: [
          'claudeCloakCacheTtl',
          'claudeHeaderUserAgent',
          'claudeHeaderDefaultsMinNativeVersion',
          'claudeHeaderPackageVersion',
          'claudeHeaderRuntimeVersion',
          'claudeHeaderOs',
          'claudeHeaderArch',
          'claudeHeaderTimeout',
          'claudeHeaderStabilizeDeviceProfile',
        ],
      },
      {
        id: 'codex',
        fields: [
          'codexHeaderUserAgent',
          'codexHeaderBetaFeatures',
          'codexIdentityConfuse',
          'codexOptimizeMultiAgentV2',
          'codexCompaction',
        ],
      },
      {
        id: 'claude-runtime',
        fields: ['claudeModelLevelCooling', 'claudeToolSearch', 'claudeServerSideFallback', 'claudeUpstreamRequestCompression', 'claudeSessionDatePinDays', 'claudeOauthIncludeCreateApiKey', 'clientClaudeShowCodexCommentary'],
      },
      {
        id: 'claude-identity',
        fields: ['claudeDisableClaudeCloakMode', 'claudeDisableCloakingModelList', 'claudeCloakEntrypoint', 'claudeCloakCallerSystemAsReminder', 'claudeCloakSystemPromptPrefixFile', 'claudeCloakSystemPromptPrefix'],
      },
      {
        id: 'claude-headers',
        fields: ['claudeHeaderDefaultsTimezone', 'claudeHeaderDefaultsClientRequestId', 'claudeHeaderDefaultsInjectDiagnostics', 'claudeHeaderDefaultsNativeEntrypoints', 'claudeHeaderDefaultsAnthropicBetaStrip', 'claudeHeaderDefaultsAnthropicBetaAppend'],
      },
    ],
  },
  {
    id: 'codex-policy',
    group: 'features',
    pages: [
      { id: 'cache', fields: ['codexCacheAffinityStrategy'] },
      {
        id: 'quota',
        fields: [
          'codexRateLimitContinuityEnabled',
          'codexLunaReserveEnabled',
          'codexLunaReserveAutoFallback',
          'codexRateLimitContinuityObservationWindowSeconds',
          'codexModelLevelCooling',
        ],
      },
      { id: 'context', fields: ['codexZcodeContextUsage'] },
      {
        id: 'outbound',
        fields: [
          'codexOutboundTransport',
          'codexOutboundWebsocketThresholdBytes',
          'codexOutboundRequestCompression',
          'codexOutboundAcceptEncoding',
        ],
      },
      {
        id: 'scope',
        fields: [
          'codexAbnormalReasoningRetryAction',
          'codexAbnormalReasoningRetryModelContains',
          'codexAbnormalReasoningRetryReasoningEfforts',
          'codexAbnormalReasoningRetryReasoningTokens',
          'codexAbnormalReasoningRetryAuthKinds',
          'codexAbnormalReasoningRetryAuthIds',
        ],
      },
      {
        id: 'retry',
        fields: [
          'codexAbnormalReasoningRetryMaxRetries',
          'codexAbnormalReasoningRetryStreamBuffer',
          'codexAbnormalReasoningRetryStreamBufferMaxBytes',
        ],
      },
      {
        id: 'hedging',
        fields: [
          'codexAbnormalReasoningRetryHedgedRetryEnabled',
          'codexAbnormalReasoningRetryHedgedRetryMode',
          'codexAbnormalReasoningRetryHedgeDelayMs',
          'codexAbnormalReasoningRetryRequireDistinctAuth',
        ],
      },
      {
        id: 'delivery',
        fields: [
          'codexAbnormalReasoningRetryDeliveryPolicy',
          'codexAbnormalReasoningRetryExhaustedBehavior',
          'codexAbnormalReasoningRetryFallbackPolicy',
          'codexAbnormalReasoningRetryClientUsageAggregation',
        ],
      },
      {
        id: 'client',
        fields: ['clientCodexEnableApplyPatch', 'clientCodexExtraUserAgents', 'clientCodexWebSearchResultCacheEnabled', 'clientCodexWebSearchResultCacheTtl', 'clientCodexWebSearchResultCacheLimit', 'codexClientMetadataMode', 'codexClientMetadataWorkspacePolicy', 'codexDesktopToolOverlayEnabled', 'codexDesktopToolOverlayTools', 'codexSigninWithChatgptIdentifier'],
      },
      {
        id: 'models',
        fields: ['codexModelFallbackEnabled', 'codexModelFallbackTriggers', 'codexModelFallbackReasoningContinuity', 'codexModelFallbackMappings', 'codexModelFallbackGlobalTargets'],
      },
      {
        id: 'transport',
        fields: ['codexWebsocketCompression', 'codexUpstreamRequestCompression', 'codexUpstreamRequestCompressionMinBytes', 'codexStreamBootstrapBuffering', 'codexStreamBootstrapTimeout', 'codexDisableCodexCloaking', 'codexOrphanDelegationCompatibility', 'codexResponseSteering'],
      },
      {
        id: 'media',
        fields: ['codexLiveMediaRelayEnabled', 'codexLiveMediaRelayMaxSessions', 'codexLiveMediaRelayDisablePrivateRemoteIps', 'codexLiveMediaRelayPublicIp', 'codexLiveMediaRelayUdpPortMin', 'codexLiveMediaRelayUdpPortMax'],
      },
    ],
  },
  {
    id: 'compatibility',
    group: 'features',
    pages: [
      {
        id: 'antigravity',
        fields: [
          'antigravitySignatureCacheEnabled',
          'antigravitySignatureBypassStrict',
          'antigravitySensitiveWords',
          'antigravitySensitiveWordsReplace',
          'antigravitySensitivePatternsReplace',
          'quotaAntigravityCredits',
        ],
      },
      {
        id: 'devin',
        fields: ['devinSensitiveWords', 'devinSensitiveWordsReplace', 'devinSensitivePatternsReplace', 'devinModelLevelCooling'],
      },
      {
        id: 'images',
        fields: ['disableImageGeneration', 'gptImage2BaseModel', 'codexVideo', 'multimediaVideoResultAuthCacheTtl'],
      },
      {
        id: 'connections',
        fields: ['metaConnectionPoolEnabled', 'metaConnectionPoolIdleConnTimeout', 'metaConnectionPoolMaxIdleConnsPerHost', 'xaiInjectXSearch'],
      },
      {
        id: 'antigravity-session',
        fields: ['antigravityRefreshMode', 'antigravityRefreshLead', 'antigravityTosPauseWindow', 'antigravitySkipRefreshOnTosViolation', 'antigravityAicodeEndpointMode', 'antigravityUserAgentPlatform', 'antigravityStrictHubEnvelope', 'antigravityPreserveStreamUsageMetadata'],
      },
      {
        id: 'antigravity-pool',
        fields: ['antigravityConnectionPoolEnabled', 'antigravityConnectionPoolIdleConnTimeout', 'antigravityConnectionPoolMaxIdleConnsPerHost', 'antigravityConnectionPoolReuseWithinTurn', 'antigravityConnectionPoolShareWithProbes', 'antigravityGzipRequestMinBytes'],
      },
    ],
  },
  {
    id: 'payload',
    group: 'requests',
    pages: [
      {
        id: 'defaults',
        fields: ['payloadDefaultRules', 'payloadDefaultRawRules'],
      },
      {
        id: 'overrides',
        fields: ['payloadOverrideRules', 'payloadOverrideRawRules', 'payloadReplaceRules'],
      },
      {
        id: 'filters',
        fields: ['payloadFilterRules'],
      },
      {
        id: 'reasoning',
        fields: ['reasoningEffortRules'],
      },
    ],
  },
  {
    id: 'plugins',
    group: 'features',
    pages: [
      {
        id: 'runtime',
        fields: ['pluginsEnabled', 'pluginsDir'],
      },
      {
        id: 'sources',
        fields: ['pluginStoreSources'],
      },
      {
        id: 'auth',
        fields: ['pluginStoreAuth'],
      },
    ],
  },
] as const satisfies readonly ConfigDomain[];
export type ConfigDomainId = (typeof CONFIG_DOMAINS)[number]['id'];
export type ConfigLocation = {
  section: ConfigDomainId;
  subsection: string;
  field?: ConfigFieldId;
  migrated?: boolean;
};
export const DEFAULT_CONFIG_LOCATION: ConfigLocation = {
  section: 'operations',
  subsection: 'runtime',
};
export const domainLabelKey = (id: string) => `config_management.editor.domains.${id}`;
export const pageLabelKey = (section: string, page: string) =>
  `config_management.editor.pages.${section}_${page}`;
export const fieldTargetId = (id: ConfigFieldId) => `config-field-${id}`;

export function locateConfigField(field: string): ConfigLocation | undefined {
  for (const domain of CONFIG_DOMAINS)
    for (const page of domain.pages) {
      if ((page.fields as readonly string[]).includes(field))
        return { section: domain.id, subsection: page.id, field: field as ConfigFieldId };
    }
}
const LEGACY_LOCATIONS: Record<string, [ConfigDomainId, string]> = {
  server: ['service', 'listener'],
  'server/server-listener': ['service', 'listener'],
  'server/server-tls': ['service', 'listener'],
  auth: ['service', 'management'],
  'auth/auth-remote': ['service', 'management'],
  'auth/auth-credentials': ['service', 'credentials'],
  system: ['operations', 'runtime'],
  'system/runtime': ['operations', 'runtime'],
  'system/plugins': ['plugins', 'runtime'],
  'system/headers': ['headers', 'claude'],
  'system/network': ['routing', 'connection'],
  quota: ['routing', 'fallback'],
  streaming: ['routing', 'streaming'],
  'payload/payload-defaults': ['payload', 'defaults'],
  'payload/payload-overrides': ['payload', 'overrides'],
  'payload/payload-filters': ['payload', 'filters'],
};
export function resolveConfigLocation(
  section?: string | null,
  subsection?: string | null,
  field?: string | null
): ConfigLocation {
  const legacy = LEGACY_LOCATIONS[`${section}/${subsection}`] ?? LEGACY_LOCATIONS[section ?? ''];
  let location: ConfigLocation;
  if (legacy) location = { section: legacy[0], subsection: legacy[1], migrated: true };
  else {
    const domain = CONFIG_DOMAINS.find((d) => d.id === section);
    location = domain
      ? {
          section: domain.id,
          subsection: domain.pages.find((p) => p.id === subsection)?.id ?? domain.pages[0].id,
        }
      : { ...DEFAULT_CONFIG_LOCATION };
  }
  const target = field ? locateConfigField(field) : undefined;
  return target ? { ...target, migrated: location.migrated } : location;
}
export function isConfigNavigationChange(
  current: { pathname: string; search: string; hash: string },
  next: { pathname: string; search: string; hash: string }
) {
  if (
    current.pathname !== next.pathname ||
    current.pathname !== '/config' ||
    current.hash !== next.hash
  )
    return false;
  const strip = (search: string) => {
    const params = new URLSearchParams(search);
    ['section', 'subsection', 'field'].forEach((key) => params.delete(key));
    params.sort();
    return params.toString();
  };
  return strip(current.search) === strip(next.search);
}
export type ConfigSearchResult = {
  field: ConfigFieldId;
  location: ConfigLocation;
  label: string;
  yamlKey: string;
  score: number;
};
export function searchConfigFields(query: string, t: TFunction): ConfigSearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const words = needle.split(/\s+/);
  return (Object.entries(CONFIG_FIELDS) as [ConfigFieldId, ConfigFieldMeta][])
    .flatMap(([field, meta]) => {
      const label = String(t(meta.labelKey));
      const labels = [
        label,
        String(t(meta.labelKey, { lng: 'en' })),
        String(t(meta.labelKey, { lng: 'zh-CN' })),
      ].map((s) => s.toLocaleLowerCase());
      const yamlKey = canonicalYamlKey(meta.yamlKey);
      const keys = yamlKey.toLowerCase();
      const haystack = [
        keys,
        meta.yamlKey.toLowerCase(),
        ...labels,
        ...(meta.aliases ?? []).map((s) => s.toLocaleLowerCase()),
      ].join(' ');
      if (!words.every((word) => haystack.includes(word))) return [];
      const location = locateConfigField(field)!;
      return [
        {
          field,
          location,
          label,
          yamlKey,
          score: keys === needle || meta.yamlKey === needle ? 0 : labels.includes(needle) ? 1 : keys.includes(needle) ? 2 : 3,
        },
      ];
    })
    .sort((a, b) => a.score - b.score);
}

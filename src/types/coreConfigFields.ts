// Core v8 YAML 路径。空输入继承 Core 默认行为，显式 false、0 和空列表单独保存。
export interface CoreFieldSpec {
  path: string;
  kind:
    | 'boolean'
    | 'enum'
    | 'integer'
    | 'port'
    | 'ratio'
    | 'string'
    | 'duration'
    | 'list'
    | 'tools'
    | 'multiline'
    | 'mappings'
    | 'triggers';
  choices?: readonly string[];
  hint?: string;
}

// 与 Core 的 codexapptools 注册顺序一致。
export const DESKTOP_TOOLS = [
  'automation_update',
  'open_in_codex',
  'fork_thread',
  'handoff_thread',
  'get_handoff_status',
  'list_projects',
  'create_thread',
  'list_threads',
  'read_thread',
  'wait_threads',
  'send_message_to_thread',
  'set_thread_pinned',
  'set_thread_archived',
  'set_thread_title',
];
export const CORE_FIELDS = {
  apiRequestBodyMaxBytes: { path: 'api-request-body-max-bytes', kind: 'integer', hint: 'protocol' },
  responseCompressionEnabled: { path: 'server.response-compression.enabled', kind: 'boolean' },
  responseCompressionMinBytes: { path: 'server.response-compression.min-bytes', kind: 'integer' },
  shutdownTimeout: { path: 'server.shutdown-timeout', kind: 'integer' },
  trustedProxies: { path: 'server.trusted-proxies', kind: 'list' },
  discoveryEnabled: { path: 'server.discovery.enabled', kind: 'boolean' },
  discoveryServiceName: { path: 'server.discovery.service-name', kind: 'string' },
  discoveryServiceType: { path: 'server.discovery.service-type', kind: 'string' },
  discoveryAuthRequired: { path: 'server.discovery.auth-required', kind: 'boolean' },
  discoveryAdvertiseManagement: { path: 'server.discovery.advertise-management', kind: 'boolean' },
  discoverySubtypes: { path: 'server.discovery.subtypes', kind: 'list' },
  discoveryInterfacesInclude: { path: 'server.discovery.interfaces.include', kind: 'list' },
  discoveryInterfacesExclude: { path: 'server.discovery.interfaces.exclude', kind: 'list' },
  kvStoreDisabled: { path: 'server.kv-store.disabled', kind: 'boolean' },
  kvStorePath: { path: 'server.kv-store.path', kind: 'string' },
  kvStoreThoughtSignatureTtl: {
    path: 'server.kv-store.thought-signature-ttl',
    kind: 'duration',
    hint: 'wholeSeconds',
  },
  kvStoreSyncMode: {
    path: 'server.kv-store.sync-mode',
    kind: 'enum',
    choices: ['sync', 'batch', 'periodic'],
  },
  kvStoreSyncInterval: { path: 'server.kv-store.sync-interval', kind: 'duration', hint: 'sync' },
  kvStoreTtlRefreshThreshold: {
    path: 'server.kv-store.ttl-refresh-threshold',
    kind: 'ratio',
    hint: 'ratio',
  },
  managementBaseUrl: { path: 'management.base-url', kind: 'string' },
  pluginsDir: { path: 'plugins.dir', kind: 'string' },
  requestLog: { path: 'observability.logs.request-log', kind: 'boolean', hint: 'logging' },
  pprofEnable: { path: 'observability.pprof.enable', kind: 'boolean', hint: 'pprof' },
  pprofAddr: { path: 'observability.pprof.addr', kind: 'string' },
  usageDetailMaxRecords: {
    path: 'observability.usage.usage-detail-max-records',
    kind: 'integer',
    hint: 'usage',
  },
  inFlightSnapshotInterval: { path: 'credentials.in-flight.snapshot-interval', kind: 'duration' },
  inFlightStaleAfter: { path: 'credentials.in-flight.stale-after', kind: 'duration' },
  inFlightStagingRetention: { path: 'credentials.in-flight.staging-retention', kind: 'duration' },
  inFlightMaxPartBytes: { path: 'credentials.in-flight.max-part-bytes', kind: 'integer' },
  inFlightMaxPartCount: { path: 'credentials.in-flight.max-part-count', kind: 'integer' },
  inFlightMaxRevisionBytes: { path: 'credentials.in-flight.max-revision-bytes', kind: 'integer' },
  inFlightMaxAggregateGroups: {
    path: 'credentials.in-flight.max-aggregate-groups',
    kind: 'integer',
  },
  inFlightMaxDetails: { path: 'credentials.in-flight.max-details', kind: 'integer' },
  inFlightMaxStringBytes: { path: 'credentials.in-flight.max-string-bytes', kind: 'integer' },
  routingCooldownStatusCode: {
    path: 'routing.cooldown.status-code',
    kind: 'integer',
    hint: 'cooldown',
  },
  routingCooldownSaveCooldownStatus: {
    path: 'routing.cooldown.save-cooldown-status',
    kind: 'boolean',
  },
  concurrencyMaxLimit: { path: 'credentials.concurrency.max-limit', kind: 'integer' },
  concurrencyCpaHeartbeatTimeout: {
    path: 'credentials.concurrency.cpa-heartbeat-timeout',
    kind: 'duration',
  },
  concurrencyCpaCancelBound: { path: 'credentials.concurrency.cpa-cancel-bound', kind: 'duration' },
  concurrencyReclaimGrace: { path: 'credentials.concurrency.reclaim-grace', kind: 'duration' },
  concurrencyCleanupInterval: {
    path: 'credentials.concurrency.cleanup-interval',
    kind: 'duration',
  },
  concurrencyReleaseFlushInterval: {
    path: 'credentials.concurrency.release-flush-interval',
    kind: 'duration',
  },
  concurrencyReleaseMaxBackoff: {
    path: 'credentials.concurrency.release-max-backoff',
    kind: 'duration',
  },
  concurrencyBusyRetryMin: { path: 'credentials.concurrency.busy-retry-min', kind: 'duration' },
  concurrencyBusyRetryMax: { path: 'credentials.concurrency.busy-retry-max', kind: 'duration' },
  multimediaVideoResultAuthCacheTtl: {
    path: 'multimedia.video-result-auth-cache-ttl',
    kind: 'duration',
  },
  devinModelLevelCooling: { path: 'oauth.providers.devin.model-level-cooling', kind: 'boolean' },
  metaConnectionPoolEnabled: { path: 'upstream.meta.connection-pool.enabled', kind: 'boolean' },
  metaConnectionPoolIdleConnTimeout: {
    path: 'upstream.meta.connection-pool.idle-conn-timeout',
    kind: 'duration',
  },
  metaConnectionPoolMaxIdleConnsPerHost: {
    path: 'upstream.meta.connection-pool.max-idle-conns-per-host',
    kind: 'integer',
    hint: 'pool',
  },
  xaiInjectXSearch: { path: 'upstream.xai.inject-x-search', kind: 'boolean' },
  antigravityRefreshMode: {
    path: 'oauth.providers.antigravity.refresh-mode',
    kind: 'enum',
    choices: ['proactive', 'lazy'],
  },
  antigravityRefreshLead: { path: 'oauth.providers.antigravity.refresh-lead', kind: 'duration' },
  antigravityTosPauseWindow: {
    path: 'oauth.providers.antigravity.tos-pause-window',
    kind: 'duration',
  },
  antigravitySkipRefreshOnTosViolation: {
    path: 'oauth.providers.antigravity.skip-refresh-on-tos-violation',
    kind: 'boolean',
  },
  antigravityAicodeEndpointMode: {
    path: 'oauth.providers.antigravity.aicode-endpoint-mode',
    kind: 'enum',
    choices: ['v1internal', 'v1alpha', 'auto'],
  },
  antigravityUserAgentPlatform: {
    path: 'oauth.providers.antigravity.user-agent-platform',
    kind: 'enum',
    choices: [
      'host',
      'aix/ppc64',
      'android/386',
      'android/amd64',
      'android/arm',
      'android/arm64',
      'darwin/amd64',
      'darwin/arm64',
      'dragonfly/amd64',
      'freebsd/386',
      'freebsd/amd64',
      'freebsd/arm',
      'freebsd/arm64',
      'illumos/amd64',
      'ios/amd64',
      'ios/arm64',
      'js/wasm',
      'linux/386',
      'linux/amd64',
      'linux/arm',
      'linux/arm64',
      'linux/loong64',
      'linux/mips',
      'linux/mips64',
      'linux/mips64le',
      'linux/mipsle',
      'linux/ppc64',
      'linux/ppc64le',
      'linux/riscv64',
      'linux/s390x',
      'netbsd/386',
      'netbsd/amd64',
      'netbsd/arm',
      'netbsd/arm64',
      'openbsd/386',
      'openbsd/amd64',
      'openbsd/arm',
      'openbsd/arm64',
      'openbsd/ppc64',
      'openbsd/riscv64',
      'plan9/386',
      'plan9/amd64',
      'plan9/arm',
      'solaris/amd64',
      'wasip1/wasm',
      'windows/386',
      'windows/amd64',
      'windows/arm64',
    ],
  },
  antigravityStrictHubEnvelope: {
    path: 'oauth.providers.antigravity.strict-hub-envelope',
    kind: 'boolean',
  },
  antigravityPreserveStreamUsageMetadata: {
    path: 'oauth.providers.antigravity.preserve-stream-usage-metadata',
    kind: 'boolean',
  },
  antigravityConnectionPoolEnabled: {
    path: 'oauth.providers.antigravity.connection-pool.enabled',
    kind: 'boolean',
  },
  antigravityConnectionPoolIdleConnTimeout: {
    path: 'oauth.providers.antigravity.connection-pool.idle-conn-timeout',
    kind: 'duration',
  },
  antigravityConnectionPoolMaxIdleConnsPerHost: {
    path: 'oauth.providers.antigravity.connection-pool.max-idle-conns-per-host',
    kind: 'integer',
    hint: 'pool',
  },
  antigravityConnectionPoolReuseWithinTurn: {
    path: 'oauth.providers.antigravity.connection-pool.reuse-within-turn',
    kind: 'boolean',
  },
  antigravityConnectionPoolShareWithProbes: {
    path: 'oauth.providers.antigravity.connection-pool.share-with-probes',
    kind: 'boolean',
  },
  antigravityGzipRequestMinBytes: {
    path: 'oauth.providers.antigravity.gzip-request-min-bytes',
    kind: 'integer',
    hint: 'gzip',
  },
  claudeModelLevelCooling: { path: 'upstream.claude.model-level-cooling', kind: 'boolean' },
  claudeToolSearch: { path: 'upstream.claude.tool-search', kind: 'boolean' },
  claudeServerSideFallback: { path: 'upstream.claude.server-side-fallback', kind: 'boolean' },
  claudeUpstreamRequestCompression: {
    path: 'upstream.claude.upstream-request-compression',
    kind: 'boolean',
  },
  claudeSessionDatePinDays: { path: 'upstream.claude.session-date-pin-days', kind: 'integer' },
  claudeOauthIncludeCreateApiKey: {
    path: 'oauth.providers.claude.oauth-include-create-api-key',
    kind: 'boolean',
    hint: 'scope',
  },
  clientClaudeShowCodexCommentary: { path: 'client.claude.show-codex-commentary', kind: 'boolean' },
  claudeDisableClaudeCloakMode: {
    path: 'upstream.claude.disable-claude-cloak-mode',
    kind: 'boolean',
  },
  claudeDisableCloakingModelList: {
    path: 'upstream.claude.disable-cloaking-model-list',
    kind: 'boolean',
  },
  claudeCloakEntrypoint: {
    path: 'upstream.claude.cloak.entrypoint',
    kind: 'enum',
    choices: ['cli', 'sdk-cli'],
  },
  claudeCloakCallerSystemAsReminder: {
    path: 'upstream.claude.cloak.caller-system-as-reminder',
    kind: 'boolean',
  },
  claudeCloakSystemPromptPrefixFile: {
    path: 'upstream.claude.cloak.system-prompt-prefix-file',
    kind: 'string',
  },
  claudeCloakSystemPromptPrefix: {
    path: 'upstream.claude.cloak.system-prompt-prefix',
    kind: 'multiline',
  },
  claudeHeaderDefaultsMinNativeVersion: {
    path: 'upstream.claude.header-defaults.min-native-version',
    kind: 'string',
    hint: 'claudeMinNativeVersion',
  },
  claudeHeaderDefaultsTimezone: {
    path: 'upstream.claude.header-defaults.timezone',
    kind: 'string',
  },
  claudeHeaderDefaultsClientRequestId: {
    path: 'upstream.claude.header-defaults.client-request-id',
    kind: 'enum',
    choices: ['on', 'passthrough', 'off'],
  },
  claudeHeaderDefaultsInjectDiagnostics: {
    path: 'upstream.claude.header-defaults.inject-diagnostics',
    kind: 'boolean',
  },
  claudeHeaderDefaultsNativeEntrypoints: {
    path: 'upstream.claude.header-defaults.native-entrypoints',
    kind: 'list',
  },
  claudeHeaderDefaultsAnthropicBetaStrip: {
    path: 'upstream.claude.header-defaults.anthropic-beta-strip',
    kind: 'list',
  },
  claudeHeaderDefaultsAnthropicBetaAppend: {
    path: 'upstream.claude.header-defaults.anthropic-beta-append',
    kind: 'list',
  },
  clientCodexEnableApplyPatch: { path: 'client.codex.enable-apply-patch', kind: 'boolean' },
  clientCodexExtraUserAgents: { path: 'client.codex.extra-user-agents', kind: 'list' },
  clientCodexWebSearchResultCacheEnabled: {
    path: 'client.codex.web-search-result-cache.enabled',
    kind: 'boolean',
  },
  clientCodexWebSearchResultCacheTtl: {
    path: 'client.codex.web-search-result-cache.ttl',
    kind: 'duration',
  },
  clientCodexWebSearchResultCacheLimit: {
    path: 'client.codex.web-search-result-cache.limit',
    kind: 'integer',
  },
  codexClientMetadataMode: {
    path: 'upstream.codex.client-metadata.mode',
    kind: 'enum',
    choices: ['repair', 'strict', 'off'],
  },
  codexClientMetadataWorkspacePolicy: {
    path: 'upstream.codex.client-metadata.workspace-policy',
    kind: 'enum',
    choices: ['passthrough', 'redact', 'drop'],
  },
  codexDesktopToolOverlayEnabled: {
    path: 'upstream.codex.desktop-tool-overlay.enabled',
    kind: 'boolean',
  },
  codexDesktopToolOverlayTools: {
    path: 'upstream.codex.desktop-tool-overlay.tools',
    kind: 'tools',
  },
  codexSigninWithChatgptIdentifier: {
    path: 'oauth.providers.codex.signin-with-chatgpt-identifier',
    kind: 'string',
  },
  codexModelFallbackEnabled: { path: 'upstream.codex.model-fallback.enabled', kind: 'boolean' },
  codexModelFallbackTriggers: {
    path: 'upstream.codex.model-fallback.triggers',
    kind: 'triggers',
    hint: 'triggers',
  },
  codexModelFallbackReasoningContinuity: {
    path: 'upstream.codex.model-fallback.reasoning-continuity',
    kind: 'enum',
    choices: ['same-model-only', 'context-reset'],
  },
  codexModelFallbackMappings: { path: 'upstream.codex.model-fallback.mappings', kind: 'mappings' },
  codexModelFallbackGlobalTargets: {
    path: 'upstream.codex.model-fallback.global-targets',
    kind: 'list',
    hint: 'targets',
  },
  codexWebsocketCompression: { path: 'upstream.codex.websocket-compression', kind: 'boolean' },
  codexUpstreamRequestCompression: {
    path: 'upstream.codex.upstream-request-compression',
    kind: 'boolean',
  },
  codexUpstreamRequestCompressionMinBytes: {
    path: 'upstream.codex.upstream-request-compression-min-bytes',
    kind: 'integer',
  },
  codexStreamBootstrapBuffering: {
    path: 'upstream.codex.stream-bootstrap-buffering',
    kind: 'boolean',
  },
  codexStreamBootstrapTimeout: {
    path: 'upstream.codex.stream-bootstrap-timeout',
    kind: 'duration',
    hint: 'stream',
  },
  codexDisableCodexCloaking: { path: 'upstream.codex.disable-codex-cloaking', kind: 'boolean' },
  codexOrphanDelegationCompatibility: {
    path: 'upstream.codex.orphan-delegation-compatibility',
    kind: 'boolean',
  },
  codexResponseSteering: { path: 'upstream.codex.response-steering', kind: 'boolean' },
  codexLiveMediaRelayEnabled: {
    path: 'oauth.providers.codex.live-media-relay.enabled',
    kind: 'boolean',
  },
  codexLiveMediaRelayMaxSessions: {
    path: 'oauth.providers.codex.live-media-relay.max-sessions',
    kind: 'integer',
  },
  codexLiveMediaRelayDisablePrivateRemoteIps: {
    path: 'oauth.providers.codex.live-media-relay.disable-private-remote-ips',
    kind: 'boolean',
  },
  codexLiveMediaRelayPublicIp: {
    path: 'oauth.providers.codex.live-media-relay.public-ip',
    kind: 'string',
  },
  codexLiveMediaRelayUdpPortMin: {
    path: 'oauth.providers.codex.live-media-relay.udp-port-min',
    kind: 'port',
  },
  codexLiveMediaRelayUdpPortMax: {
    path: 'oauth.providers.codex.live-media-relay.udp-port-max',
    kind: 'port',
  },
  codexRateLimitContinuityObservationWindowSeconds: {
    path: 'upstream.codex.rate-limit-continuity.observation-window-seconds',
    kind: 'integer',
  },
  codexModelLevelCooling: { path: 'upstream.codex.model-level-cooling', kind: 'boolean' },
} as const satisfies Record<string, CoreFieldSpec>;

export type CoreFieldId = keyof typeof CORE_FIELDS;
// null 表示原节点超出表单可表达的范围。保留原文，只允许在源码中修改。
export type CoreFieldValues = Record<CoreFieldId, string | null>;
export const CORE_FIELD_IDS = Object.keys(CORE_FIELDS) as CoreFieldId[];
export const CORE_DEFAULT_VALUES = Object.fromEntries(
  CORE_FIELD_IDS.map((id) => [id, ''])
) as CoreFieldValues;

import { CORE_FIELD_IDS, type CoreFieldId } from '@/types/coreConfigFields';
import { CoreConfigField } from './CoreConfigField';
import { LiteralReplacementEditor, PatternReplacementEditor } from '@/components/providers/SensitiveReplacementEditor';
import { PayloadReplaceRulesEditor } from './PayloadReplaceRulesEditor';
import { useCodexPolicyControls } from '@/lts/codexPolicy/useCodexPolicyControls';
import { useCallback, useId, useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProxyUrlField } from '@/components/common/ProxyUrlField';
import { getSafeIntegerError } from '@/hooks/useVisualConfig';
import { useAuthStore } from '@/stores/useAuthStore';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { SessionAffinityControl } from './SessionAffinityControl';
import { ToggleRow, FieldShell } from './ConfigFieldShells';
import type {
  PayloadFilterRule,
  PayloadParamValidationErrorCode,
  PayloadRule,
  VisualConfigValidationErrorCode,
  VisualConfigValidationErrors,
  VisualConfigValues,
} from '@/types/visualConfig';
import {
  ApiKeysCardEditor,
  PayloadFilterRulesEditor,
  PayloadRulesEditor,
  PluginStoreAuthEditor,
  StringListEditor,
} from './VisualConfigEditorBlocks';
import type { ConfigFieldId } from './configNavigation';
import styles from './VisualConfigEditor.module.scss';
import { ReasoningEffortRulesEditor } from './ReasoningEffortRulesEditor';
export type ConfigFieldsProps = {
  supportsCompaction?: boolean;
  supportsCodexVideo?: boolean;
  values: VisualConfigValues;
  validationErrors?: VisualConfigValidationErrors;
  disabled?: boolean;
  onChange: (patch: Partial<VisualConfigValues>) => void;
};
function getValidationMessage(
  t: ReturnType<typeof useTranslation>['t'],
  errorCode?: VisualConfigValidationErrorCode | PayloadParamValidationErrorCode
) {
  if (!errorCode) return undefined;
  return t(`config_management.visual.validation.${errorCode}`);
}

export function useConfigFieldControls({
  supportsCompaction,
  supportsCodexVideo,
  values,
  validationErrors,
  disabled,
  onChange,
}: ConfigFieldsProps): Record<ConfigFieldId, ReactNode> {
  const { t } = useTranslation();
  const codexControls = useCodexPolicyControls({ values, validationErrors, disabled, onChange });
  const supportsAutoModel = useAuthStore((state) => state.supportsAutoModel);
  const compact = values.codexCompaction;
  const compactId = useId();
  const changeCompact = (patch: Partial<typeof compact>) =>
    onChange({ codexCompaction: { ...compact, ...patch } });
  const autoCandidatesId = useId();
  const autoCandidatesHintId = useId();
  const cacheTtlId = useId();
  const routingStrategyLabelId = useId();
  const routingStrategyHintId = `${routingStrategyLabelId}-hint`;
  const sessionRebindLabelId = useId();
  const sessionRebindHintId = `${sessionRebindLabelId}-hint`;
  const disableImageGenerationLabelId = useId();
  const disableImageGenerationHintId = `${disableImageGenerationLabelId}-hint`;

  const keepaliveInputId = useId();
  const keepaliveHintId = `${keepaliveInputId}-hint`;
  const keepaliveErrorId = `${keepaliveInputId}-error`;
  const nonstreamKeepaliveInputId = useId();
  const nonstreamKeepaliveHintId = `${nonstreamKeepaliveInputId}-hint`;
  const nonstreamKeepaliveErrorId = `${nonstreamKeepaliveInputId}-error`;
  const isKeepaliveDisabled =
    values.streaming.keepaliveSeconds === '' || values.streaming.keepaliveSeconds === '0';
  const isNonstreamKeepaliveDisabled =
    values.streaming.nonstreamKeepaliveInterval === '' ||
    values.streaming.nonstreamKeepaliveInterval === '0';

  const portError = getValidationMessage(t, validationErrors?.port);
  const maxRequestBodyBytesError = getValidationMessage(t, validationErrors?.maxRequestBodyBytes);
  const tlsHandshakeTimeoutSecondsError = getValidationMessage(
    t,
    validationErrors?.tlsHandshakeTimeoutSeconds
  );
  const modelsCatalogError = getValidationMessage(t, validationErrors?.modelsCatalog);
  const modelsCodexCatalogError = getValidationMessage(t, validationErrors?.modelsCodexCatalog);
  const modelsDevinCatalogError = getValidationMessage(t, validationErrors?.modelsDevinCatalog);
  const logsMaxSizeError = getValidationMessage(t, validationErrors?.logsMaxTotalSizeMb);
  const errorLogsMaxFilesError = getValidationMessage(t, validationErrors?.errorLogsMaxFiles);
  const redisUsageQueueRetentionError = getValidationMessage(
    t,
    validationErrors?.redisUsageQueueRetentionSeconds
  );
  const requestRetryError = getValidationMessage(t, validationErrors?.requestRetry);
  const maxRetryCredentialsError = getValidationMessage(t, validationErrors?.maxRetryCredentials);
  const maxRetryIntervalError = getValidationMessage(t, validationErrors?.maxRetryInterval);
  const transientErrorCooldownSecondsError = getValidationMessage(
    t,
    validationErrors?.transientErrorCooldownSeconds
  );
  const authAutoRefreshWorkersError = getValidationMessage(
    t,
    validationErrors?.authAutoRefreshWorkers
  );

  const keepaliveError = getValidationMessage(t, validationErrors?.['streaming.keepaliveSeconds']);
  const bootstrapRetriesError = getValidationMessage(
    t,
    validationErrors?.['streaming.bootstrapRetries']
  );
  const nonstreamKeepaliveError = getValidationMessage(
    t,
    validationErrors?.['streaming.nonstreamKeepaliveInterval']
  );

  const handleApiKeysTextChange = useCallback(
    (apiKeysText: string) => onChange({ apiKeysText }),
    [onChange]
  );
  const handlePluginStoreSourcesChange = useCallback(
    (pluginStoreSources: string[]) => onChange({ pluginStoreSources }),
    [onChange]
  );
  const handlePluginStoreAuthChange = useCallback(
    (pluginStoreAuth: VisualConfigValues['pluginStoreAuth']) => onChange({ pluginStoreAuth }),
    [onChange]
  );
  const handlePayloadDefaultRulesChange = useCallback(
    (payloadDefaultRules: PayloadRule[]) => onChange({ payloadDefaultRules }),
    [onChange]
  );
  const handlePayloadDefaultRawRulesChange = useCallback(
    (payloadDefaultRawRules: PayloadRule[]) => onChange({ payloadDefaultRawRules }),
    [onChange]
  );
  const handlePayloadOverrideRulesChange = useCallback(
    (payloadOverrideRules: PayloadRule[]) => onChange({ payloadOverrideRules }),
    [onChange]
  );
  const handlePayloadOverrideRawRulesChange = useCallback(
    (payloadOverrideRawRules: PayloadRule[]) => onChange({ payloadOverrideRawRules }),
    [onChange]
  );
  const handlePayloadFilterRulesChange = useCallback(
    (payloadFilterRules: PayloadFilterRule[]) => onChange({ payloadFilterRules }),
    [onChange]
  );
  const disableImageGenerationOptions = useMemo(
    () => [
      {
        value: 'false',
        label: t('config_management.visual.sections.network.disable_image_generation_false'),
      },
      {
        value: 'true',
        label: t('config_management.visual.sections.network.disable_image_generation_true'),
      },
      {
        value: 'chat',
        label: t('config_management.visual.sections.network.disable_image_generation_chat'),
      },
      {
        value: 'passthrough',
        label: t('config_management.visual.sections.network.disable_image_generation_passthrough'),
      },
    ],
    [t]
  );

  return {
    ...codexControls,
    ...Object.fromEntries(CORE_FIELD_IDS.map((field) => [
      field,
      <CoreConfigField field={field} values={values} onChange={onChange} disabled={disabled} validationErrors={validationErrors} />,
    ])) as Record<CoreFieldId, ReactNode>,
    host: (
      <Input
        label={t('config_management.visual.sections.server.host')}
        placeholder="0.0.0.0"
        value={values.host}
        onChange={(e) => onChange({ host: e.target.value })}
        disabled={disabled}
      />
    ),
    port: (
      <Input
        label={t('config_management.visual.sections.server.port')}
        type="number"
        placeholder="8317"
        value={values.port}
        onChange={(e) => onChange({ port: e.target.value })}
        disabled={disabled}
        error={portError}
      />
    ),
    maxRequestBodyBytes: (
      <Input
        label={t('config_management.visual.additions.maxRequestBodyBytes.label')}
        type="text"
        inputMode="numeric"
        placeholder="0"
        value={values.maxRequestBodyBytes}
        onChange={(e) => onChange({ maxRequestBodyBytes: e.target.value })}
        disabled={disabled}
        hint={
          (!maxRequestBodyBytesError &&
            getValidationMessage(t, getSafeIntegerError(values.maxRequestBodyBytes))) ||
          t('config_management.visual.additions.maxRequestBodyBytes.hint')
        }
        error={maxRequestBodyBytesError}
      />
    ),
    tlsEnable: (
      <ToggleRow
        title={t('config_management.visual.sections.tls.enable')}
        description={t('config_management.visual.sections.tls.enable_desc')}
        checked={values.tlsEnable}
        disabled={disabled}
        onChange={(tlsEnable) => onChange({ tlsEnable })}
      />
    ),
    tlsCert: (
      <Input
        label={t('config_management.visual.sections.tls.cert')}
        placeholder="/path/to/cert.pem"
        value={values.tlsCert}
        onChange={(e) => onChange({ tlsCert: e.target.value })}
        disabled={disabled}
      />
    ),
    tlsKey: (
      <Input
        label={t('config_management.visual.sections.tls.key')}
        placeholder="/path/to/key.pem"
        value={values.tlsKey}
        onChange={(e) => onChange({ tlsKey: e.target.value })}
        disabled={disabled}
      />
    ),
    rmAllowRemote: (
      <ToggleRow
        title={t('config_management.visual.sections.remote.allow_remote')}
        description={t('config_management.visual.sections.remote.allow_remote_desc')}
        checked={values.rmAllowRemote}
        disabled={disabled}
        onChange={(rmAllowRemote) => onChange({ rmAllowRemote })}
      />
    ),
    rmDisableControlPanel: (
      <ToggleRow
        title={t('config_management.visual.sections.remote.disable_panel')}
        description={t('config_management.visual.sections.remote.disable_panel_desc')}
        checked={values.rmDisableControlPanel}
        disabled={disabled}
        onChange={(rmDisableControlPanel) => onChange({ rmDisableControlPanel })}
      />
    ),
    rmDisableAutoUpdatePanel: (
      <ToggleRow
        title={t('config_management.visual.sections.remote.disable_auto_update_panel')}
        description={t('config_management.visual.sections.remote.disable_auto_update_panel_desc')}
        checked={values.rmDisableAutoUpdatePanel}
        disabled={disabled}
        onChange={(rmDisableAutoUpdatePanel) => onChange({ rmDisableAutoUpdatePanel })}
      />
    ),
    githubToken: (
      <Input label={t('credential_actions.github_token')} type="password" autoComplete="new-password"
        value={values.githubToken} onChange={(e) => onChange({ githubToken: e.target.value })} disabled={disabled} />
    ),
    rmSecretKey: (
      <Input
        label={t('config_management.visual.sections.remote.secret_key')}
        type="password"
        placeholder={t('config_management.visual.sections.remote.secret_key_placeholder')}
        value={values.rmSecretKey}
        onChange={(e) => onChange({ rmSecretKey: e.target.value })}
        disabled={disabled}
      />
    ),
    rmPanelRepo: (
      <Input
        label={t('config_management.visual.sections.remote.panel_repo')}
        placeholder="https://github.com/router-for-me/Cli-Proxy-API-Management-Center"
        value={values.rmPanelRepo}
        onChange={(e) => onChange({ rmPanelRepo: e.target.value })}
        disabled={disabled}
      />
    ),
    authDir: (
      <Input
        label={t('config_management.visual.sections.auth.auth_dir')}
        placeholder="~/.cli-proxy-api"
        value={values.authDir}
        onChange={(e) => onChange({ authDir: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.auth.auth_dir_hint')}
      />
    ),
    googleUltraClientId: (
      <Input
        label={`Google(SIWG) · ${t('config_management.visual.additions.googleUltraClientId')}`}
        value={values.googleUltraClientId}
        onChange={(e) => onChange({ googleUltraClientId: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.googleUltraHint')}
      />
    ),
    googleUltraClientSecret: (
      <Input
        label={`Google(SIWG) · ${t('config_management.visual.additions.googleUltraClientSecret')}`}
        type="password"
        autoComplete="new-password"
        value={values.googleUltraClientSecret}
        onChange={(e) => onChange({ googleUltraClientSecret: e.target.value })}
        disabled={disabled}
      />
    ),
    googleUltraClientVersion: (
      <Input
        label={`Google(SIWG) · ${t('config_management.visual.additions.googleUltraClientVersion')}`}
        value={values.googleUltraClientVersion}
        onChange={(e) => onChange({ googleUltraClientVersion: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.googleUltraClientVersionHint')}
      />
    ),
    apiKeysText: (
      <ApiKeysCardEditor
        value={values.apiKeysText}
        disabled={disabled}
        onChange={handleApiKeysTextChange}
      />
    ),
    debug: (
      <ToggleRow
        title={t('config_management.visual.sections.system.debug')}
        description={t('config_management.visual.sections.system.debug_desc')}
        checked={values.debug}
        disabled={disabled}
        onChange={(debug) => onChange({ debug })}
      />
    ),
    commercialMode: (
      <ToggleRow
        title={t('config_management.visual.sections.system.commercial_mode')}
        description={t('config_management.visual.sections.system.commercial_mode_desc')}
        checked={values.commercialMode}
        disabled={disabled}
        onChange={(commercialMode) => onChange({ commercialMode })}
      />
    ),
    modelsCatalog: (
      <Input
        label={t('config_management.visual.additions.modelCatalogs.general')}
        placeholder={t('config_management.visual.additions.modelCatalogs.placeholder')}
        value={values.modelsCatalog}
        onChange={(e) => onChange({ modelsCatalog: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.modelCatalogs.hint')}
        error={modelsCatalogError}
      />
    ),
    modelsCodexCatalog: (
      <Input
        label={t('config_management.visual.additions.modelCatalogs.codex')}
        placeholder={t('config_management.visual.additions.modelCatalogs.placeholder')}
        value={values.modelsCodexCatalog}
        onChange={(e) => onChange({ modelsCodexCatalog: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.modelCatalogs.hint')}
        error={modelsCodexCatalogError}
      />
    ),
    modelsDevinCatalog: (
      <Input
        label={t('config_management.visual.additions.modelCatalogs.devin')}
        placeholder={t('config_management.visual.additions.modelCatalogs.placeholder')}
        value={values.modelsDevinCatalog}
        onChange={(e) => onChange({ modelsDevinCatalog: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.modelCatalogs.hint')}
        error={modelsDevinCatalogError}
      />
    ),
    loggingToFile: (
      <ToggleRow
        title={t('config_management.visual.sections.system.logging_to_file')}
        description={t('config_management.visual.sections.system.logging_to_file_desc')}
        checked={values.loggingToFile}
        disabled={disabled}
        onChange={(loggingToFile) => onChange({ loggingToFile })}
      />
    ),
    logsMaxTotalSizeMb: (
      <Input
        label={t('config_management.visual.sections.system.logs_max_size')}
        type="number"
        placeholder="0"
        value={values.logsMaxTotalSizeMb}
        onChange={(e) => onChange({ logsMaxTotalSizeMb: e.target.value })}
        disabled={disabled}
        error={logsMaxSizeError}
      />
    ),
    errorLogsMaxFiles: (
      <Input
        label={t('config_management.visual.sections.system.error_logs_max_files')}
        type="number"
        placeholder="10"
        value={values.errorLogsMaxFiles}
        onChange={(e) => onChange({ errorLogsMaxFiles: e.target.value })}
        disabled={disabled}
        error={errorLogsMaxFilesError}
      />
    ),
    redisUsageQueueRetentionSeconds: (
      <Input
        label={t('config_management.visual.sections.system.redis_usage_retention')}
        type="number"
        min={1}
        max={3600}
        placeholder="60"
        value={values.redisUsageQueueRetentionSeconds}
        onChange={(e) => onChange({ redisUsageQueueRetentionSeconds: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.system.redis_usage_retention_hint')}
        error={redisUsageQueueRetentionError}
      />
    ),
    usageStatisticsEnabled: (
      <ToggleRow
        title={t('config_management.visual.sections.system.usage_statistics_enabled')}
        description={t('config_management.visual.sections.system.usage_statistics_enabled_desc')}
        checked={values.usageStatisticsEnabled}
        disabled={disabled}
        onChange={(usageStatisticsEnabled) => onChange({ usageStatisticsEnabled })}
      />
    ),
    antigravitySignatureCacheEnabled: (
      <ToggleRow
        title={t('config_management.visual.sections.system.antigravity_signature_cache')}
        description={t('config_management.visual.sections.system.antigravity_signature_cache_desc')}
        checked={values.antigravitySignatureCacheEnabled}
        disabled={disabled}
        onChange={(antigravitySignatureCacheEnabled) =>
          onChange({ antigravitySignatureCacheEnabled })
        }
      />
    ),
    antigravitySignatureBypassStrict: (
      <ToggleRow
        title={t('config_management.visual.sections.system.antigravity_signature_strict')}
        description={t(
          'config_management.visual.sections.system.antigravity_signature_strict_desc'
        )}
        checked={values.antigravitySignatureBypassStrict}
        disabled={disabled}
        onChange={(antigravitySignatureBypassStrict) =>
          onChange({ antigravitySignatureBypassStrict })
        }
      />
    ),
    antigravitySensitiveWordsReplace: (
      <div className={styles.fieldShell} role="group" aria-label={t('sensitive_replacements.literal_title')}>
        <label className={styles.fieldLabel}>{t('sensitive_replacements.literal_title')}</label>
        <LiteralReplacementEditor value={values.antigravitySensitiveWordsReplace} disabled={disabled}
          onChange={(antigravitySensitiveWordsReplace) => onChange({ antigravitySensitiveWordsReplace })}
          describedBy="antigravitySensitiveWordsReplace-hint" />
        <p className={styles.fieldHint} id="antigravitySensitiveWordsReplace-hint">{t('sensitive_replacements.literal_hint')}</p>
      </div>
    ),
    antigravitySensitivePatternsReplace: (
      <div className={styles.fieldShell} role="group" aria-label={t('sensitive_replacements.pattern_title')}>
        <label className={styles.fieldLabel}>{t('sensitive_replacements.pattern_title')}</label>
        <PatternReplacementEditor value={values.antigravitySensitivePatternsReplace} disabled={disabled}
          onChange={(antigravitySensitivePatternsReplace) => onChange({ antigravitySensitivePatternsReplace })}
          describedBy="antigravitySensitivePatternsReplace-hint" />
        <p className={styles.fieldHint} id="antigravitySensitivePatternsReplace-hint">{t('sensitive_replacements.pattern_hint')}</p>
      </div>
    ),
    devinSensitiveWordsReplace: (
      <div className={styles.fieldShell} role="group" aria-label={t('sensitive_replacements.literal_title')}>
        <label className={styles.fieldLabel}>{t('sensitive_replacements.literal_title')}</label>
        <LiteralReplacementEditor value={values.devinSensitiveWordsReplace} disabled={disabled}
          onChange={(devinSensitiveWordsReplace) => onChange({ devinSensitiveWordsReplace })}
          describedBy="devinSensitiveWordsReplace-hint" />
        <p className={styles.fieldHint} id="devinSensitiveWordsReplace-hint">{t('sensitive_replacements.literal_hint')}</p>
      </div>
    ),
    devinSensitivePatternsReplace: (
      <div className={styles.fieldShell} role="group" aria-label={t('sensitive_replacements.pattern_title')}>
        <label className={styles.fieldLabel}>{t('sensitive_replacements.pattern_title')}</label>
        <PatternReplacementEditor value={values.devinSensitivePatternsReplace} disabled={disabled}
          onChange={(devinSensitivePatternsReplace) => onChange({ devinSensitivePatternsReplace })}
          describedBy="devinSensitivePatternsReplace-hint" />
        <p className={styles.fieldHint} id="devinSensitivePatternsReplace-hint">{t('sensitive_replacements.pattern_hint')}</p>
      </div>
    ),
    antigravitySensitiveWords: (
      <div className={styles.fieldShell} data-testid="antigravity-sensitive-words">
        <label className={styles.fieldLabel}>
          {t('config_management.visual.sections.system.antigravity_sensitive_words')}
        </label>
        <StringListEditor
          value={values.antigravitySensitiveWords}
          disabled={disabled}
          inputAriaLabel={t(
            'config_management.visual.sections.system.antigravity_sensitive_words_label'
          )}
          placeholder={t(
            'config_management.visual.sections.system.antigravity_sensitive_words_placeholder'
          )}
          onChange={(antigravitySensitiveWords) => onChange({ antigravitySensitiveWords })}
        />
        <div className={styles.fieldHint}>
          {t('config_management.visual.sections.system.antigravity_sensitive_words_desc')}
        </div>
      </div>
    ),
    devinSensitiveWords: (
      <div className={styles.fieldShell} data-testid="devin-sensitive-words">
        <label className={styles.fieldLabel}>
          {t('config_management.visual.sections.system.devin_sensitive_words')}
        </label>
        <StringListEditor
          value={values.devinSensitiveWords}
          disabled={disabled}
          inputAriaLabel={t(
            'config_management.visual.sections.system.devin_sensitive_words_label'
          )}
          placeholder={t(
            'config_management.visual.sections.system.devin_sensitive_words_placeholder'
          )}
          onChange={(devinSensitiveWords) => onChange({ devinSensitiveWords })}
        />
        <div className={styles.fieldHint}>
          {t('config_management.visual.sections.system.devin_sensitive_words_desc')}
        </div>
      </div>
    ),
    pluginsEnabled: (
      <ToggleRow
        title={t('config_management.visual.sections.system.plugins_enabled')}
        description={t('config_management.visual.sections.system.plugins_enabled_desc')}
        checked={values.pluginsEnabled}
        disabled={disabled}
        onChange={(pluginsEnabled) => onChange({ pluginsEnabled })}
      />
    ),
    pluginStoreSources: (
      <div className={styles.fieldShell}>
        <label className={styles.fieldLabel}>
          {t('config_management.visual.sections.system.plugin_store_sources_label')}
        </label>
        <StringListEditor
          value={values.pluginStoreSources}
          disabled={disabled}
          placeholder={t(
            'config_management.visual.sections.system.plugin_store_sources_placeholder'
          )}
          inputAriaLabel={t('config_management.visual.sections.system.plugin_store_sources_label')}
          onChange={handlePluginStoreSourcesChange}
        />
        <div className={styles.fieldHint}>
          {t('config_management.visual.sections.system.plugin_store_sources_hint')}
        </div>
      </div>
    ),
    pluginStoreAuth: (
      <div className={styles.fieldShell}>
        <div className={styles.fieldHint}>
          {t('config_management.visual.sections.system.plugin_store_auth_hint')}
        </div>
        <PluginStoreAuthEditor
          value={values.pluginStoreAuth}
          disabled={disabled}
          onChange={handlePluginStoreAuthChange}
        />
      </div>
    ),
    claudeCloakCacheTtl: (
      <FieldShell label={t('providersPage.form.cloakCacheTtl')} htmlFor={cacheTtlId}>
        <Select id={cacheTtlId} ariaLabel={t('providersPage.form.cloakCacheTtl')}
          value={values.claudeCloakCacheTtl} disabled={disabled}
          options={[{ value: '', label: t('providersPage.runtimePolicy.inherit') }, { value: '5m', label: '5m' }, { value: '1h', label: '1h' }]}
          onChange={(ttl) => onChange({ claudeCloakCacheTtl: ttl as VisualConfigValues['claudeCloakCacheTtl'] })} />
      </FieldShell>
    ),
    claudeHeaderUserAgent: (
      <Input
        label={t('config_management.visual.sections.headers.user_agent')}
        placeholder="claude-cli/2.1.44 (external, sdk-cli)"
        value={values.claudeHeaderUserAgent}
        onChange={(e) => onChange({ claudeHeaderUserAgent: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderPackageVersion: (
      <Input
        label={t('config_management.visual.sections.headers.package_version')}
        placeholder="0.74.0"
        value={values.claudeHeaderPackageVersion}
        onChange={(e) => onChange({ claudeHeaderPackageVersion: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderRuntimeVersion: (
      <Input
        label={t('config_management.visual.sections.headers.runtime_version')}
        placeholder="v24.3.0"
        value={values.claudeHeaderRuntimeVersion}
        onChange={(e) => onChange({ claudeHeaderRuntimeVersion: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderOs: (
      <Input
        label={t('config_management.visual.sections.headers.os')}
        placeholder="MacOS"
        value={values.claudeHeaderOs}
        onChange={(e) => onChange({ claudeHeaderOs: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderArch: (
      <Input
        label={t('config_management.visual.sections.headers.arch')}
        placeholder="arm64"
        value={values.claudeHeaderArch}
        onChange={(e) => onChange({ claudeHeaderArch: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderTimeout: (
      <Input
        label={t('config_management.visual.sections.headers.timeout')}
        placeholder="600"
        value={values.claudeHeaderTimeout}
        onChange={(e) => onChange({ claudeHeaderTimeout: e.target.value })}
        disabled={disabled}
      />
    ),
    claudeHeaderStabilizeDeviceProfile: (
      <ToggleRow
        title={t('config_management.visual.sections.headers.stabilize_device')}
        description={t('config_management.visual.sections.headers.stabilize_device_desc')}
        checked={values.claudeHeaderStabilizeDeviceProfile}
        disabled={disabled}
        onChange={(claudeHeaderStabilizeDeviceProfile) =>
          onChange({ claudeHeaderStabilizeDeviceProfile })
        }
      />
    ),
    codexHeaderUserAgent: (
      <Input
        label={t('config_management.visual.sections.headers.user_agent')}
        placeholder="codex_cli_rs/0.114.0 (Mac OS 14.2.0; x86_64) vscode/1.111.0"
        value={values.codexHeaderUserAgent}
        onChange={(e) => onChange({ codexHeaderUserAgent: e.target.value })}
        disabled={disabled}
      />
    ),
    codexHeaderBetaFeatures: (
      <Input
        label={t('config_management.visual.sections.headers.beta_features')}
        placeholder="multi_agent"
        value={values.codexHeaderBetaFeatures}
        onChange={(e) => onChange({ codexHeaderBetaFeatures: e.target.value })}
        disabled={disabled}
      />
    ),
    codexCompaction: (
      <div className={styles.fieldShell} data-compaction-settings>
        <FieldShell label={t('compaction.title')} labelId={compactId}
          hint={t(supportsCompaction ? 'compaction.hint' : 'compaction.unsupported')}>
          <Select
            ariaLabelledBy={compactId}
            value={compact.profile}
            disabled={disabled || !supportsCompaction}
            options={['codex', 'legacy'].map((value) => ({ value, label: t('compaction.' + value) }))}
            onChange={(profile) => changeCompact({ profile })}
          />
        </FieldShell>
        {(['prompt', 'prefix'] as const).map((field) => (
          <FieldShell key={field} label={t('compaction.' + field)} htmlFor={compactId + field}>
            <textarea className="input" rows={field === 'prompt' ? 5 : 3} id={compactId + field}
              data-compaction={field} disabled={disabled || !supportsCompaction}
              value={compact[field]} placeholder={t('compaction.placeholder')}
              onChange={(event) => changeCompact({ [field]: event.target.value })} />
          </FieldShell>
        ))}
        <div><Button size="sm" variant="secondary" disabled={disabled || !supportsCompaction}
          onClick={() => changeCompact({ profile: 'codex', prompt: '', prefix: '' })}>
          {t('compaction.reset')}
        </Button></div>
      </div>
    ),
    codexOptimizeMultiAgentV2: (
      <ToggleRow
        title={t('config_management.visual.sections.headers.codex_optimize_multi_agent_v2')}
        description={t(
          'config_management.visual.sections.headers.codex_optimize_multi_agent_v2_desc'
        )}
        checked={values.codexOptimizeMultiAgentV2}
        disabled={disabled}
        onChange={(codexOptimizeMultiAgentV2) => onChange({ codexOptimizeMultiAgentV2 })}
      />
    ),
    codexIdentityConfuse: (
      <ToggleRow
        title={t('config_management.visual.sections.headers.codex_identity_confuse')}
        description={t('config_management.visual.sections.headers.codex_identity_confuse_desc')}
        checked={values.codexIdentityConfuse}
        disabled={disabled}
        onChange={(codexIdentityConfuse) => onChange({ codexIdentityConfuse })}
      />
    ),

    proxyUrl: (
      <ProxyUrlField
        label={t('config_management.visual.sections.network.proxy_url')}
        placeholder="socks5://user:pass@127.0.0.1:1080/"
        value={values.proxyUrl}
        onChange={(proxyUrl) => onChange({ proxyUrl })}
        disabled={disabled}
      />
    ),
    tlsHandshakeTimeoutSeconds: (
      <Input
        label={t('config_management.visual.additions.tlsHandshakeTimeoutSeconds.label')}
        type="number"
        placeholder="0"
        value={values.tlsHandshakeTimeoutSeconds}
        onChange={(e) => onChange({ tlsHandshakeTimeoutSeconds: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.additions.tlsHandshakeTimeoutSeconds.hint')}
        error={tlsHandshakeTimeoutSecondsError}
      />
    ),
    requestRetry: (
      <Input
        label={t('config_management.visual.sections.network.request_retry')}
        type="number"
        placeholder="3"
        value={values.requestRetry}
        onChange={(e) => onChange({ requestRetry: e.target.value })}
        disabled={disabled}
        error={requestRetryError}
      />
    ),
    maxRetryCredentials: (
      <Input
        label={t('config_management.visual.sections.network.max_retry_credentials')}
        type="number"
        placeholder="0"
        value={values.maxRetryCredentials}
        onChange={(e) => onChange({ maxRetryCredentials: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.network.max_retry_credentials_hint')}
        error={maxRetryCredentialsError}
      />
    ),
    maxRetryInterval: (
      <Input
        label={t('config_management.visual.sections.network.max_retry_interval')}
        type="number"
        placeholder="30"
        value={values.maxRetryInterval}
        onChange={(e) => onChange({ maxRetryInterval: e.target.value })}
        disabled={disabled}
        error={maxRetryIntervalError}
      />
    ),
    transientErrorCooldownSeconds: (
      <Input
        label={t('config_management.visual.sections.network.transient_error_cooldown_seconds')}
        type="number"
        placeholder="30"
        value={values.transientErrorCooldownSeconds}
        onChange={(e) => onChange({ transientErrorCooldownSeconds: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.network.transient_error_cooldown_seconds_hint')}
        error={transientErrorCooldownSecondsError}
      />
    ),
    authAutoRefreshWorkers: (
      <Input
        label={t('config_management.visual.sections.network.auth_auto_refresh_workers')}
        type="number"
        placeholder="16"
        value={values.authAutoRefreshWorkers}
        onChange={(e) => onChange({ authAutoRefreshWorkers: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.network.auth_auto_refresh_workers_hint')}
        error={authAutoRefreshWorkersError}
      />
    ),
    autoModelEnabled: (
      <ToggleRow
        title={t('config_management.visual.sections.network.auto_model')}
        description={t(supportsAutoModel
          ? 'config_management.visual.sections.network.auto_model_hint'
          : 'config_management.visual.sections.network.auto_model_unsupported')}
        checked={values.autoModelEnabled}
        disabled={disabled || !supportsAutoModel}
        onChange={(autoModelEnabled) => onChange({ autoModelEnabled })}
      />
    ),
    autoModelCandidates: (
      <FieldShell
        label={t('config_management.visual.sections.network.auto_model_candidates')}
        htmlFor={autoCandidatesId}
        hint={t('config_management.visual.sections.network.auto_model_candidates_hint')}
        hintId={autoCandidatesHintId}
      >
        <textarea
          id={autoCandidatesId}
          aria-describedby={autoCandidatesHintId}
          className="input"
          rows={3}
          spellCheck={false}
          value={values.autoModelCandidates}
          disabled={disabled || !supportsAutoModel}
          onChange={(event) => onChange({ autoModelCandidates: event.target.value })}
        />
      </FieldShell>
    ),
    routingStrategy: (
      <FieldShell
        label={t('config_management.visual.sections.network.routing_strategy')}
        labelId={routingStrategyLabelId}
        hint={t('config_management.visual.sections.network.routing_strategy_hint')}
        hintId={routingStrategyHintId}
      >
        <Select
          value={values.routingStrategy}
          options={[
            {
              value: 'round-robin',
              label: t('config_management.visual.sections.network.strategy_round_robin'),
            },
            {
              value: 'weighted-round-robin',
              label: t('config_management.visual.sections.network.strategy_weighted_round_robin'),
            },
            {
              value: 'fill-first',
              label: t('config_management.visual.sections.network.strategy_fill_first'),
            },
          ]}
          id={`${routingStrategyLabelId}-select`}
          disabled={disabled}
          ariaLabelledBy={routingStrategyLabelId}
          ariaDescribedBy={routingStrategyHintId}
          onChange={(nextValue) =>
            onChange({
              routingStrategy: nextValue as VisualConfigValues['routingStrategy'],
            })
          }
        />
      </FieldShell>
    ),
    disableImageGeneration: (
      <FieldShell
        label={t('config_management.visual.sections.network.disable_image_generation')}
        labelId={disableImageGenerationLabelId}
        hint={t('config_management.visual.sections.network.disable_image_generation_hint')}
        hintId={disableImageGenerationHintId}
      >
        <Select
          value={values.disableImageGeneration}
          options={disableImageGenerationOptions}
          id={`${disableImageGenerationLabelId}-select`}
          disabled={disabled}
          ariaLabelledBy={disableImageGenerationLabelId}
          ariaDescribedBy={disableImageGenerationHintId}
          onChange={(nextValue) =>
            onChange({
              disableImageGeneration: nextValue as VisualConfigValues['disableImageGeneration'],
            })
          }
        />
      </FieldShell>
    ),
    codexVideo: (
      <ToggleRow
        title={t('config_management.visual.sections.network.codex_video')}
        description={t(supportsCodexVideo
          ? 'config_management.visual.sections.network.codex_video_hint'
          : 'config_management.visual.sections.network.codex_video_unavailable')}
        checked={values.codexVideo}
        disabled={disabled || !supportsCodexVideo}
        onChange={(codexVideo) => onChange({ codexVideo })}
      />
    ),
    gptImage2BaseModel: (
      <Input
        label={t('config_management.visual.sections.network.gpt_image_2_base_model')}
        placeholder="gpt-5.4-mini"
        value={values.gptImage2BaseModel}
        onChange={(e) => onChange({ gptImage2BaseModel: e.target.value })}
        disabled={disabled}
        hint={t('config_management.visual.sections.network.gpt_image_2_base_model_hint')}
      />
    ),
    routingSessionAffinityTTL: (
      <Input
        label={t('config_management.visual.sections.network.session_affinity_ttl')}
        placeholder="1h"
        value={values.routingSessionAffinityTTL}
        onChange={(e) => onChange({ routingSessionAffinityTTL: e.target.value })}
        disabled={disabled}
      />
    ),
    forceModelPrefix: (
      <ToggleRow
        title={t('config_management.visual.sections.network.force_model_prefix')}
        description={t('config_management.visual.sections.network.force_model_prefix_desc')}
        checked={values.forceModelPrefix}
        disabled={disabled}
        onChange={(forceModelPrefix) => onChange({ forceModelPrefix })}
      />
    ),
    passthroughHeaders: (
      <ToggleRow
        title={t('config_management.visual.sections.network.passthrough_headers')}
        description={t('config_management.visual.sections.network.passthrough_headers_desc')}
        checked={values.passthroughHeaders}
        disabled={disabled}
        onChange={(passthroughHeaders) => onChange({ passthroughHeaders })}
      />
    ),
    disableCooling: (
      <ToggleRow
        title={t('config_management.visual.sections.network.disable_cooling')}
        description={t('config_management.visual.sections.network.disable_cooling_desc')}
        checked={values.disableCooling}
        disabled={disabled}
        onChange={(disableCooling) => onChange({ disableCooling })}
      />
    ),
    routingSessionAffinity: (
      <>
      <ToggleRow
        title={t('config_management.visual.sections.network.session_affinity')}
        checked={values.routingSessionAffinity}
        disabled={disabled}
        onChange={(routingSessionAffinity) => onChange({ routingSessionAffinity })}
      />
      <SessionAffinityControl disabled={disabled} />
      </>
    ),
    routingSessionAffinitySubagents: (
      <ToggleRow
        title={t('config_management.visual.additions.routingSessionAffinitySubagents.label')}
        description={t('config_management.visual.additions.routingSessionAffinitySubagents.hint')}
        checked={values.routingSessionAffinitySubagents}
        disabled={disabled}
        onChange={(routingSessionAffinitySubagents) =>
          onChange({ routingSessionAffinitySubagents })
        }
      />
    ),
    routingSessionAffinityRebindOn: (
      <FieldShell
        label={t('config_management.visual.additions.routingSessionAffinityRebindOn.label')}
        labelId={sessionRebindLabelId}
        hint={t('config_management.visual.additions.routingSessionAffinityRebindOn.hint')}
        hintId={sessionRebindHintId}
      >
        <Select
          id={`${sessionRebindLabelId}-select`}
          ariaLabelledBy={sessionRebindLabelId}
          ariaDescribedBy={sessionRebindHintId}
          value={values.routingSessionAffinityRebindOn || 'any'}
          disabled={disabled}
          options={[
            {
              value: 'any',
              label: t('config_management.visual.additions.routingSessionAffinityRebindOn.any'),
            },
            {
              value: 'quota',
              label: t('config_management.visual.additions.routingSessionAffinityRebindOn.quota'),
            },
            {
              value: 'never',
              label: t('config_management.visual.additions.routingSessionAffinityRebindOn.never'),
            },
            ...(values.routingSessionAffinityRebindOn &&
            !['any', 'quota', 'never'].includes(values.routingSessionAffinityRebindOn)
              ? [
                  {
                    value: values.routingSessionAffinityRebindOn,
                    label: values.routingSessionAffinityRebindOn,
                  },
                ]
              : []),
          ]}
          onChange={(routingSessionAffinityRebindOn) =>
            onChange({ routingSessionAffinityRebindOn })
          }
        />
      </FieldShell>
    ),
    routingSessionAffinityRebindOnModels: (
      <div className={styles.fieldShell}>
        <label className={styles.fieldLabel}>
          {t('config_management.visual.additions.routingSessionAffinityRebindOnModels.label')}
        </label>
        <StringListEditor
          value={values.routingSessionAffinityRebindOnModels}
          disabled={disabled}
          placeholder="claude-fable-5-2"
          onChange={(routingSessionAffinityRebindOnModels) =>
            onChange({ routingSessionAffinityRebindOnModels })
          }
        />
        <div className={styles.fieldHint}>
          {t('config_management.visual.additions.routingSessionAffinityRebindOnModels.hint')}
        </div>
      </div>
    ),
    wsAuth: (
      <ToggleRow
        title={t('config_management.visual.sections.network.ws_auth')}
        description={t('config_management.visual.sections.network.ws_auth_desc')}
        checked={values.wsAuth}
        disabled={disabled}
        onChange={(wsAuth) => onChange({ wsAuth })}
      />
    ),
    quotaSwitchProject: (
      <ToggleRow
        title={t('config_management.visual.sections.quota.switch_project')}
        description={t('config_management.visual.sections.quota.switch_project_desc')}
        checked={values.quotaSwitchProject}
        disabled={disabled}
        onChange={(quotaSwitchProject) => onChange({ quotaSwitchProject })}
      />
    ),
    quotaSwitchPreviewModel: (
      <ToggleRow
        title={t('config_management.visual.sections.quota.switch_preview_model')}
        description={t('config_management.visual.sections.quota.switch_preview_model_desc')}
        checked={values.quotaSwitchPreviewModel}
        disabled={disabled}
        onChange={(quotaSwitchPreviewModel) => onChange({ quotaSwitchPreviewModel })}
      />
    ),
    quotaAntigravityCredits: (
      <ToggleRow
        title={t('config_management.visual.sections.quota.antigravity_credits')}
        checked={values.quotaAntigravityCredits}
        disabled={disabled}
        onChange={(quotaAntigravityCredits) => onChange({ quotaAntigravityCredits })}
      />
    ),
    'streaming.keepaliveSeconds': (
      <FieldShell
        label={t('config_management.visual.sections.streaming.keepalive_seconds')}
        htmlFor={keepaliveInputId}
        hint={t('config_management.visual.sections.streaming.keepalive_hint')}
        hintId={keepaliveHintId}
        error={keepaliveError}
        errorId={keepaliveErrorId}
      >
        <div className={styles.fieldControl}>
          <input
            id={keepaliveInputId}
            className="input"
            type="number"
            placeholder="0"
            value={values.streaming.keepaliveSeconds}
            onChange={(e) =>
              onChange({
                streaming: {
                  ...values.streaming,
                  keepaliveSeconds: e.target.value,
                },
              })
            }
            disabled={disabled}
          />
          {isKeepaliveDisabled ? (
            <span className={styles.inlinePill}>
              {t('config_management.visual.sections.streaming.disabled')}
            </span>
          ) : null}
        </div>
      </FieldShell>
    ),
    'streaming.sendKeepaliveBeforeFt': (
      <ToggleRow
        title={t('config_management.visual.additions.sendKeepaliveBeforeFt.label')}
        description={t('config_management.visual.additions.sendKeepaliveBeforeFt.hint')}
        checked={values.streaming.sendKeepaliveBeforeFt}
        disabled={disabled}
        onChange={(sendKeepaliveBeforeFt) =>
          onChange({
            streaming: {
              ...values.streaming,
              sendKeepaliveBeforeFt,
            },
          })
        }
      />
    ),
    'streaming.bootstrapRetries': (
      <Input
        label={t('config_management.visual.sections.streaming.bootstrap_retries')}
        type="number"
        placeholder="1"
        value={values.streaming.bootstrapRetries}
        onChange={(e) =>
          onChange({
            streaming: {
              ...values.streaming,
              bootstrapRetries: e.target.value,
            },
          })
        }
        disabled={disabled}
        hint={t('config_management.visual.sections.streaming.bootstrap_hint')}
        error={bootstrapRetriesError}
      />
    ),
    'streaming.nonstreamKeepaliveInterval': (
      <FieldShell
        label={t('config_management.visual.sections.streaming.nonstream_keepalive')}
        htmlFor={nonstreamKeepaliveInputId}
        hint={t('config_management.visual.sections.streaming.nonstream_keepalive_hint')}
        hintId={nonstreamKeepaliveHintId}
        error={nonstreamKeepaliveError}
        errorId={nonstreamKeepaliveErrorId}
      >
        <div className={styles.fieldControl}>
          <input
            id={nonstreamKeepaliveInputId}
            className="input"
            type="number"
            placeholder="0"
            value={values.streaming.nonstreamKeepaliveInterval}
            onChange={(e) =>
              onChange({
                streaming: {
                  ...values.streaming,
                  nonstreamKeepaliveInterval: e.target.value,
                },
              })
            }
            disabled={disabled}
          />
          {isNonstreamKeepaliveDisabled ? (
            <span className={styles.inlinePill}>
              {t('config_management.visual.sections.streaming.disabled')}
            </span>
          ) : null}
        </div>
      </FieldShell>
    ),
    reasoningEffortRules: (
      <ReasoningEffortRulesEditor rules={values.reasoningEffortRules} disabled={disabled} onChange={(reasoningEffortRules) => onChange({ reasoningEffortRules })} />
    ),
    payloadReplaceRules: (
      <PayloadReplaceRulesEditor value={values.payloadReplaceRules} disabled={disabled}
        onChange={(payloadReplaceRules) => onChange({ payloadReplaceRules })} />
    ),
    payloadDefaultRules: (
      <PayloadRulesEditor
        value={values.payloadDefaultRules}
        disabled={disabled}
        onChange={handlePayloadDefaultRulesChange}
      />
    ),
    payloadDefaultRawRules: (
      <PayloadRulesEditor
        value={values.payloadDefaultRawRules}
        disabled={disabled}
        rawJsonValues
        onChange={handlePayloadDefaultRawRulesChange}
      />
    ),
    payloadOverrideRules: (
      <PayloadRulesEditor
        value={values.payloadOverrideRules}
        disabled={disabled}
        protocolFirst
        onChange={handlePayloadOverrideRulesChange}
      />
    ),
    payloadOverrideRawRules: (
      <PayloadRulesEditor
        value={values.payloadOverrideRawRules}
        disabled={disabled}
        protocolFirst
        rawJsonValues
        onChange={handlePayloadOverrideRawRulesChange}
      />
    ),
    payloadFilterRules: (
      <PayloadFilterRulesEditor
        value={values.payloadFilterRules}
        disabled={disabled}
        onChange={handlePayloadFilterRulesChange}
      />
    ),
  };
}

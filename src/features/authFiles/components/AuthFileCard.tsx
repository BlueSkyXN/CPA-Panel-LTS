import { useState, type CSSProperties } from 'react';
import { ClaudeGrantDialog } from '@/components/quota/claudeGrants/ClaudeGrantDialog';
import { supportsSiwcBinding, getSiwcBindingStatus } from '../siwcBinding';
import { AuthFileCooldownSection } from './AuthFileCooldownSection';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { IconInfo, IconModelCluster } from '@/components/ui/icons';
import { ProviderStatusBar } from '@/components/providers/ProviderStatusBar';
import type { AuthFileItem } from '@/types';
import { resolveAuthProvider, isPluginQuotaFile } from '@/utils/quota';
import { useAuthStore } from '@/stores';
import {
  normalizeRecentRequestAuthIndex,
  normalizeRecentRequestBuckets,
  normalizeUsageTotal,
  statusBarDataFromRecentRequests,
} from '@/utils/recentRequests';
import {
  CodexRemoteCloudConnectAuthFileAction,
  CodexRemoteCloudConnectAuthFileSummary,
  type CodexRemoteCloudConnectEnvironmentSummary,
} from '@/lts/codexRemoteCloudConnect';
import { formatDateTimeValue, formatFileSize } from '@/utils/format';
import { readCredentialWeight } from '@/utils/credentialWeight';
import {
  QUOTA_PROVIDER_TYPES,
  formatModified,
  getAuthFileStatusMessage,
  getTypeColor,
  getTypeLabel,
  hasAuthFileStatusWarning,
  isRuntimeOnlyAuthFile,
  normalizeProviderKey,
  parsePriorityValue,
  type QuotaProviderType,
} from '@/features/authFiles/constants';
import type { AuthFileStatusBarData } from '@/features/authFiles/hooks/useAuthFilesStatusBarCache';
import { AuthFileQuotaSection } from '@/features/authFiles/components/AuthFileQuotaSection';
import { ProviderIcon } from '@/features/authFiles/components/ProviderIcon';
import { PatAccountSummary } from './PatAccountSummary';
import { AuthFileActionsMenu } from './AuthFileActionsMenu';
import { authFileDisplayName } from '../listView';
import { isAccountFormProvider } from '../patProviders';
import styles from '@/pages/AuthFilesPage.module.scss';

export type AuthFileCardProps = {
  file: AuthFileItem;
  compact: boolean;
  selected: boolean;
  disableControls: boolean;
  deleting: string | null;
  statusUpdating: Record<string, boolean>;
  quotaFilterType: QuotaProviderType | null;
  patDetailActive: boolean;
  statusBarCache: Map<string, AuthFileStatusBarData>;
  codexRemoteCloudConnectSummary?: CodexRemoteCloudConnectEnvironmentSummary;
  onShowModels: (file: AuthFileItem) => void;
  onShowCodexRemoteCloudConnectEnvironments: (file: AuthFileItem) => void;
  onCopyName: (name: string) => void;
  onDownload: (name: string) => void;
  onOpenPrefixProxyEditor: (file: AuthFileItem) => void;
  onDelete: (name: string) => void;
  onToggleStatus: (file: AuthFileItem, enabled: boolean) => void;
  onToggleSelect: (name: string) => void;
  onUpdatePat?: (file: AuthFileItem) => void;
  onRecover?: (file: AuthFileItem) => void;
  onBindSiwc?: (file: AuthFileItem) => void;
  onRuntimeAction?: (file: AuthFileItem, action: 'refresh' | 'cooldown') => void;
};

const resolveQuotaType = (file: AuthFileItem): QuotaProviderType | null => {
  if (isPluginQuotaFile(file)) return 'plugin';
  const provider = resolveAuthProvider(file);
  if (!QUOTA_PROVIDER_TYPES.has(provider as QuotaProviderType)) return null;
  return provider as QuotaProviderType;
};

export function AuthFileCard(props: AuthFileCardProps) {
  const { t, i18n } = useTranslation();
  const [grantOpen, setGrantOpen] = useState(false);
  const {
    file,
    compact,
    selected,
    disableControls,
    deleting,
    statusUpdating,
    quotaFilterType,
    patDetailActive,
    statusBarCache,
    codexRemoteCloudConnectSummary,
    onShowModels,
    onShowCodexRemoteCloudConnectEnvironments,
    onCopyName,
    onDownload,
    onOpenPrefixProxyEditor,
    onDelete,
    onToggleStatus,
    onToggleSelect,
    onUpdatePat,
  } = props;

  const recentBuckets = normalizeRecentRequestBuckets(file.recent_requests ?? file.recentRequests);
  const fileStats = {
    success: normalizeUsageTotal(file.success),
    failure: normalizeUsageTotal(file.failed),
  };
  const isRuntimeOnly = isRuntimeOnlyAuthFile(file);
  const providerKey = normalizeProviderKey(String(file.type ?? file.provider ?? 'unknown'));
  const isAistudio = providerKey === 'aistudio';
  const showModelsButton = !isRuntimeOnly || isAistudio;
  const typeColor = getTypeColor(providerKey);
  const typeLabel = getTypeLabel(t, providerKey);

  const pluginSupported = useAuthStore((s) => s.pluginSupportKnown && s.supportsPlugin);
  const resolvedQuotaType = resolveQuotaType(file);
  const quotaType = resolvedQuotaType === 'plugin' && pluginSupported ? 'plugin' : quotaFilterType && resolvedQuotaType === quotaFilterType ? quotaFilterType : null;

  const showQuotaLayout = Boolean(quotaType) && !isRuntimeOnly && !compact;

  const providerCardClass =
    quotaType === 'antigravity'
      ? styles.antigravityCard
      : quotaType === 'claude'
        ? styles.claudeCard
        : quotaType === 'codex'
          ? styles.codexCard
          : quotaType === 'gemini-cli'
            ? styles.geminiCliCard
            : quotaType === 'kimi'
              ? styles.kimiCard
              : quotaType === 'xai'
                ? styles.xaiCard
                : '';

  const rawAuthIndex = file['auth_index'] ?? file.authIndex;
  const authIndexKey = normalizeRecentRequestAuthIndex(rawAuthIndex);
  const statusData =
    (authIndexKey && statusBarCache.get(authIndexKey)) ||
    statusBarDataFromRecentRequests(recentBuckets);
  const rawStatusMessage = file.requiresSignIn
    ? t('credential_ui.signin_needed')
    : file.reauthRequired
      ? t('auth_files.reauth_required')
      : getAuthFileStatusMessage(file);
  const hasStatusWarning = hasAuthFileStatusWarning(file);

  const priorityValue = parsePriorityValue(file.priority);
  const displayName = authFileDisplayName(file);
  const weightValue = readCredentialWeight(file.weight ?? file['weight']);
  const noteValue = typeof file.note === 'string' ? file.note.trim() : '';
  const stateLabel = isRuntimeOnly
    ? t('auth_files.type_virtual') || '虚拟认证文件'
    : file.disabled
      ? t('auth_files.health_status_disabled')
      : hasStatusWarning
        ? t('auth_files.health_status_warning')
        : rawStatusMessage
          ? t('auth_files.health_status_healthy')
          : t('auth_files.status_toggle_label');
  const stateBadgeClass = isRuntimeOnly
    ? styles.stateBadgeVirtual
    : file.disabled
      ? styles.stateBadgeDisabled
      : hasStatusWarning
        ? styles.stateBadgeWarning
        : styles.stateBadgeActive;
  const siwcStatus = supportsSiwcBinding(file) ? getSiwcBindingStatus(file) : 'unbound';
  const siwcExpires = file.siwcExpiresAt
    ? formatDateTimeValue(file.siwcExpiresAt, i18n.language)
    : '';

  return (
    <div
      data-testid="auth-file-card"
      className={`${styles.fileCard} ${compact ? styles.fileCardCompact : ''} ${providerCardClass} ${selected ? styles.fileCardSelected : ''} ${file.disabled ? styles.fileCardDisabled : ''}`}
    >
      <div className={styles.fileCardLayout}>
        <div className={styles.fileCardMain}>
          <div className={styles.cardHeader}>
            {!isRuntimeOnly && (
              <SelectionCheckbox
                checked={selected}
                onChange={() => onToggleSelect(file.name)}
                className={styles.cardSelection}
                ariaLabel={`${selected ? t('auth_files.batch_deselect') : t('auth_files.batch_select_all')}: ${file.name}`}
                title={selected ? t('auth_files.batch_deselect') : t('auth_files.batch_select_all')}
              />
            )}
            <ProviderIcon
              provider={providerKey}
              size={compact ? 'compact' : 'card'}
              className={styles.providerAvatar}
            />
            <div className={styles.cardHeaderContent}>
              <div className={styles.cardBadgeRow}>
                <span
                  className={styles.typeBadge}
                  style={
                    {
                      '--badge-bg': typeColor.bg,
                      '--badge-text': typeColor.text,
                      ...(typeColor.border ? { '--badge-border': typeColor.border } : {}),
                    } as CSSProperties
                  }
                >
                  {typeLabel}
                </span>
                <span className={`${styles.stateBadge} ${stateBadgeClass}`}>{stateLabel}</span>
              </div>
              <div className={styles.fileIdentity}>
                <span className={styles.fileName} title={displayName}>
                  {displayName}
                </span>
                <button
                  type="button"
                  className={styles.copyNameButton}
                  title={t('auth_files.copy_filename')}
                  aria-label={t('auth_files.copy_filename')}
                  onClick={() => onCopyName(file.name)}
                >
                  {t('common.copy')}
                </button>
              </div>
              {displayName !== file.name && (
                <span className={styles.fileIdentifier} title={file.name}>
                  {file.name}
                </span>
              )}
              {!compact && noteValue && (
                <div className={styles.noteText} title={noteValue}>
                  <span className={styles.noteLabel}>{t('auth_files.note_display')}</span>
                  <span className={styles.noteValue}>{noteValue}</span>
                </div>
              )}
              <CodexRemoteCloudConnectAuthFileSummary
                file={file}
                isRuntimeOnly={isRuntimeOnly}
                summary={codexRemoteCloudConnectSummary}
              />
            </div>
            <CodexRemoteCloudConnectAuthFileAction
              file={file}
              isRuntimeOnly={isRuntimeOnly}
              disabled={disableControls}
              onOpen={onShowCodexRemoteCloudConnectEnvironments}
            />
          </div>

          <AuthFileCooldownSection snapshot={file.cooldownSnapshot} />

          <div className={`${styles.cardMeta} ${compact ? styles.cardMetaCompact : ''}`}>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>{t('auth_files.file_size')}</span>
              <span className={styles.metaValue}>
                {file.size ? formatFileSize(file.size) : '-'}
              </span>
            </div>
            <div className={styles.metaItem}>
              <span className={styles.metaLabel}>{t('auth_files.file_modified')}</span>
              <span className={styles.metaValue}>{formatModified(file)}</span>
            </div>
            <div className={`${styles.metaItem} ${styles.priorityBadge}`}>
              <span className={styles.metaLabel}>{t('auth_files.priority_display')}</span>
              <span className={`${styles.metaValue} ${styles.priorityValue}`}>
                {priorityValue ?? t('auth_files.priority_default')}
              </span>
            </div>
            {weightValue !== undefined && (
              <div className={styles.metaItem}>
                <span className={styles.metaLabel}>{t('auth_files.weight_display')}</span>
                <span className={styles.metaValue}>{weightValue}</span>
              </div>
            )}
          </div>

          {/* Binding state sits on its own line under the metadata row (as upstream does), so the
              header badge row never wraps and the status word stays readable. */}
          {siwcStatus !== 'unbound' && (
            <div className={styles.siwcRow}>
              <span className={styles.siwcBadge} data-status={siwcStatus}>
                <span className={styles.siwcDot} aria-hidden="true" />
                <span>SIWC</span>
                <span>{t(`siwc.${siwcStatus}`)}</span>
              </span>
              {siwcExpires && (
                <span className={styles.siwcExpires} title={file.siwcExpiresAt}>
                  {t('siwc.expires', { date: siwcExpires })}
                </span>
              )}
            </div>
          )}

          {rawStatusMessage && hasStatusWarning && (
            <div className={styles.healthStatusMessage} title={rawStatusMessage}>
              <IconInfo className={styles.messageIcon} size={14} />
              <span>{rawStatusMessage}</span>
            </div>
          )}

          {file.requiresSignIn && !isRuntimeOnly && props.onRecover && (
            <div>
              <Button size="sm" variant="secondary" disabled={disableControls} aria-haspopup="dialog"
                onClick={() => props.onRecover?.(file)}>
                {t('credential_ui.recover')}
              </Button>
            </div>
          )}

          <div className={`${styles.cardInsights} ${compact ? styles.cardInsightsCompact : ''}`}>
            <div className={`${styles.cardStats} ${compact ? styles.cardStatsCompact : ''}`}>
              <div className={`${styles.statPill} ${styles.statSuccess}`}>
                <span className={styles.statLabel}>{t('stats.success')}</span>
                <span className={styles.statValue}>{fileStats.success}</span>
              </div>
              <div className={`${styles.statPill} ${styles.statFailure}`}>
                <span className={styles.statLabel}>{t('stats.failure')}</span>
                <span className={styles.statValue}>{fileStats.failure}</span>
              </div>
            </div>

            <div className={`${styles.statusPanel} ${compact ? styles.statusPanelCompact : ''}`}>
              <div className={styles.statusPanelLabel}>
                <span>{t('auth_files.health_status_label')}</span>
              </div>
              <ProviderStatusBar statusData={statusData} styles={styles} />
            </div>

            {showQuotaLayout && quotaType && (
              <AuthFileQuotaSection
                file={file}
                quotaType={quotaType}
                disableControls={disableControls}
              />
            )}
          </div>

          {!isRuntimeOnly && !compact && (patDetailActive || quotaType === 'plugin') && (
            <PatAccountSummary
              file={file}
              disabled={disableControls}
              detailsOnly={quotaType === 'plugin'}
            />
          )}

          {grantOpen && <ClaudeGrantDialog file={file} onClose={() => setGrantOpen(false)} />}
          <div className={styles.cardActions}>
            <div className={styles.cardActionsMain}>
              {!isRuntimeOnly && isAccountFormProvider(providerKey) && onUpdatePat && (
                <Button
                  variant="secondary"
                  size="sm"
                  className={styles.updatePatButton}
                  disabled={disableControls}
                  onClick={() => onUpdatePat(file)}
                >
                  {t('pat_accounts.update')}
                </Button>
              )}
              {showModelsButton && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onShowModels(file)}
                  className={`${styles.primaryActionButton} ${styles.modelsActionButton}`}
                  title={t('auth_files.models_button', { defaultValue: '模型' })}
                  disabled={disableControls}
                >
                  <>
                    <span className={styles.modelsActionIconWrap}>
                      <IconModelCluster className={styles.actionIcon} size={16} />
                    </span>
                    <span className={styles.actionButtonLabel}>
                      {t('auth_files.models_button', { defaultValue: '模型' })}
                    </span>
                  </>
                </Button>
              )}
              {!isRuntimeOnly && (
                <AuthFileActionsMenu
                  label={t('auth_files.more_actions')}
                  actions={[
                    ...(providerKey === 'claude' ? [{ label: t('claude_reset.title'), onClick: () => setGrantOpen(true), disabled: disableControls }] : []),
                    ...(props.onRuntimeAction ? [
                      { label: t('credential_actions.refresh'), onClick: () => props.onRuntimeAction?.(file, 'refresh'), disabled: disableControls },
                      { label: t('credential_actions.cooldown'), onClick: () => props.onRuntimeAction?.(file, 'cooldown'), disabled: disableControls || !String(file.authIndex ?? '').trim() },
                    ] : []),
                    ...(supportsSiwcBinding(file) && props.onBindSiwc ? [{ label: t('siwc.bind'), onClick: () => props.onBindSiwc?.(file), disabled: disableControls }] : []),
                    {
                      label: t('auth_files.download_button'),
                      onClick: () => onDownload(file.name),
                      disabled: disableControls,
                    },
                    {
                      label: t('auth_files.prefix_proxy_button'),
                      onClick: () => onOpenPrefixProxyEditor(file),
                      disabled: disableControls,
                    },
                    {
                      label: t('auth_files.delete_button'),
                      onClick: () => onDelete(file.name),
                      disabled: disableControls || deleting === file.name,
                      danger: true,
                    },
                  ]}
                />
              )}
            </div>
            {!isRuntimeOnly && (
              <div className={styles.statusToggle}>
                <span className={styles.statusToggleLabel}>
                  {t('auth_files.status_toggle_label')}
                </span>
                <ToggleSwitch
                  ariaLabel={t('auth_files.status_toggle_label')}
                  checked={!file.disabled}
                  disabled={disableControls || statusUpdating[file.name] === true}
                  onChange={(value) => onToggleStatus(file, value)}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

import type { AntigravityQuotaBucket, PluginQuotaState } from '@/types';
import { IconChevronDown, IconInfo } from '@/components/ui/icons';
import type { QuotaConfig } from './quotaConfigs';
import { fetchPluginQuota, type PluginQuotaData } from '@/services/api/pluginQuota';
import { isPluginQuotaFile, isDisabledAuthFile } from '@/utils/quota';
import i18n from '@/i18n';
import pageStyles from '@/pages/QuotaPage.module.scss';
import styles from './pluginQuota.module.scss';

const COPILOT_BUCKETS = new Map([
  ['chat', { labelKey: 'chat', descriptionPrefix: 'Chat: ' }],
  ['completions', { labelKey: 'completions', descriptionPrefix: 'Completions: ' }],
  [
    'premium_interactions',
    {
      labelKey: 'premium_interactions',
      descriptionPrefix: 'Premium interactions: ',
    },
  ],
]);

const PAT_METRICS = new Map([
  ['pat_total', 'total'],
  ['pat_used', 'used'],
  ['pat_remaining', 'remaining'],
]);
const PAT_PACKAGES = new Set([
  'enterprise',
  'user_quota',
  'add_on_quota',
  'dedicated_resource_package',
]);

// Copilot 的不限量和数额目前由 description 承载，只拆解已知格式。
const copilotBucketDetail = (bucket: AntigravityQuotaBucket) => {
  const definition = bucket.window ? COPILOT_BUCKETS.get(bucket.window) : undefined;
  const description = bucket.description;
  if (!definition || !description?.startsWith(definition.descriptionPrefix)) {
    return { description, unlimited: false };
  }
  const detail = description.slice(definition.descriptionPrefix.length);
  return { description: detail, unlimited: detail === 'unlimited' };
};

const resetDate = (value: string | undefined) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

export const PLUGIN_CONFIG: QuotaConfig<PluginQuotaState, PluginQuotaData> = {
  type: 'plugin',
  i18nPrefix: 'plugin_quota',
  filterFn: (file) => isPluginQuotaFile(file) && !isDisabledAuthFile(file),
  fetchQuota: fetchPluginQuota,
  storeSelector: (state) => state.pluginQuota,
  storeSetter: 'setPluginQuota',
  buildLoadingState: () => ({ status: 'loading', groups: [], subscription: null, summary: [] }),
  buildSuccessState: (data) => ({ status: 'success', ...data }),
  buildErrorState: (error, errorStatus) => ({
    status: 'error',
    groups: [],
    subscription: null,
    summary: [],
    error,
    errorStatus,
  }),
  sectionClassName: styles.section,
  cardClassName: styles.card,
  controlsClassName: pageStyles.antigravityControls,
  controlClassName: pageStyles.antigravityControl,
  gridClassName: styles.grid,
  renderQuotaItems: (quota, t, { QuotaProgressBar }) => {
    const plan =
      quota.subscription?.tierName || quota.subscription?.plan || quota.subscription?.tierId;
    const language = i18n.resolvedLanguage || i18n.language;
    const pat = quota.summary.some((metric) => PAT_METRICS.has(metric.key));
    const number = new Intl.NumberFormat(
      language,
      pat ? { maximumSignificantDigits: 15 } : { maximumFractionDigits: 2 }
    );
    const dateTime = new Intl.DateTimeFormat(language, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const copilot = quota.groups.some((group) => group.id === 'copilot-usage');
    const ollama = quota.summary.some((metric) => metric.key.startsWith('ollama_'));
    const balance =
      quota.summary.find((metric) => metric.key === 'ollama_included_balance') ??
      quota.summary.find((metric) => metric.key === 'ollama_purchased_balance');
    const details = ollama ? quota.summary.filter((metric) => metric !== balance) : [];
    const missingOllamaUsage =
      ollama && !quota.summary.some((metric) => metric.key === 'ollama_requests_7d');
    const renderReset = (date: Date) => (
      <time className={styles.reset} dateTime={date.toISOString()}>
        {t('plugin_quota.reset_at', { time: dateTime.format(date) })}
      </time>
    );

    const renderSummary = (metrics: PluginQuotaState['summary']) => {
      return (
        metrics.length > 0 && (
          <div className={pat ? styles.patSummary : styles.summary}>
            {metrics.map((metric) => {
              const patMetric = PAT_METRICS.get(metric.key);
              const copilotMetric =
                copilot && metric.key.endsWith('_remaining')
                  ? COPILOT_BUCKETS.get(metric.key.slice(0, -'_remaining'.length))
                  : undefined;
              return (
                <div key={metric.key} className={styles.metric}>
                  <span className={styles.metricLabel}>
                    {patMetric
                      ? t(`pat_accounts.${patMetric}`)
                      : copilotMetric
                        ? t(`plugin_quota.copilot.${copilotMetric.labelKey}_remaining`)
                        : metric.key.startsWith('ollama_')
                          ? t(`plugin_quota.ollama.${metric.key.slice(7)}`, {
                              defaultValue: metric.label,
                            })
                          : metric.label}
                  </span>
                  <span className={styles.metricAmount}>
                    <strong>
                      {metric.format === 'currency' && metric.currency
                        ? new Intl.NumberFormat(language, {
                            style: 'currency',
                            currency: metric.currency,
                            ...(metric.key === 'ollama_usage_usd_7d' && {
                              maximumFractionDigits: 8,
                            }),
                          }).format(metric.value)
                        : number.format(metric.value)}
                    </strong>
                    {(metric.unit || copilotMetric?.labelKey === 'premium_interactions') && (
                      <span className={styles.metricUnit}>
                        {copilotMetric?.labelKey === 'premium_interactions' ||
                        (patMetric && metric.unit === 'credits')
                          ? t('plugin_quota.copilot.credits_unit')
                          : metric.unit === 'requests'
                            ? t('plugin_quota.request_unit')
                            : metric.unit}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )
      );
    };

    return (
      <div className={ollama ? `${styles.content} ${styles.ollama}` : styles.content}>
        {plan && (
          <div className={styles.plan}>
            <span>{t('plugin_quota.plan_label')}</span>
            <span className={styles.planValue}>{plan}</span>
          </div>
        )}
        {ollama ? balance && renderSummary([balance]) : renderSummary(quota.summary)}
        {!plan && !quota.summary.length && !quota.groups.length && (
          <div className={styles.empty}>{t('plugin_quota.empty_data')}</div>
        )}
        {quota.groups.map((group) => {
          const isOllama = group.id === 'ollama-cloud';
          const isCopilot = group.id === 'copilot-usage';
          const firstReset = resetDate(group.buckets[0]?.resetTime);
          const commonReset =
            firstReset &&
            group.buckets.every(
              (bucket) => resetDate(bucket.resetTime)?.getTime() === firstReset.getTime()
            )
              ? firstReset
              : null;
          return (
            <div key={group.id} className={styles.group}>
              {(!isOllama || group.label !== 'Ollama Cloud') && (
                <div className={styles.groupTitle}>
                  {pat
                    ? t('pat_accounts.packages', { count: group.buckets.length })
                    : isCopilot
                      ? t('plugin_quota.copilot.usage')
                      : group.label}
                </div>
              )}
              {group.description && <p className={styles.description}>{group.description}</p>}
              {group.buckets.map((bucket) => {
                const definition =
                  isCopilot && bucket.window ? COPILOT_BUCKETS.get(bucket.window) : undefined;
                const fallbackLabel =
                  bucket.label === bucket.id ? bucket.description || bucket.label : bucket.label;
                const label =
                  pat && PAT_PACKAGES.has(fallbackLabel)
                    ? t(`pat_accounts.package_names.${fallbackLabel}`)
                    : definition
                      ? t(`plugin_quota.copilot.${definition.labelKey}`)
                      : isOllama && bucket.window
                        ? t(`plugin_quota.ollama.${bucket.window.toLowerCase()}`, {
                            defaultValue: fallbackLabel,
                          })
                        : fallbackLabel;
                const detail = isCopilot
                  ? copilotBucketDetail(bucket)
                  : { description: bucket.description, unlimited: false };
                const percent = Math.round(bucket.remainingFraction * 100);
                const remaining = t('plugin_quota.remaining_percent', { percent });
                const reset = !commonReset ? resetDate(bucket.resetTime) : null;
                return (
                  <div key={bucket.id} className={styles.bucket}>
                    <div className={styles.bucketHeader}>
                      <span className={styles.bucketLabel}>{label}</span>
                      <span className={detail.unlimited ? styles.unlimited : styles.remaining}>
                        {detail.unlimited ? t('plugin_quota.unlimited') : remaining}
                      </span>
                    </div>
                    {!detail.unlimited && (
                      <div
                        role="meter"
                        aria-label={label}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percent}
                        aria-valuetext={remaining}
                      >
                        <QuotaProgressBar
                          percent={percent}
                          highThreshold={70}
                          mediumThreshold={30}
                        />
                      </div>
                    )}
                    {detail.description &&
                      detail.description !== (isOllama || pat ? fallbackLabel : label) &&
                      !detail.unlimited && (
                        <div className={styles.description}>{detail.description}</div>
                      )}
                    {reset && renderReset(reset)}
                  </div>
                );
              })}
              {commonReset && <div className={styles.groupReset}>{renderReset(commonReset)}</div>}
            </div>
          );
        })}
        {(details.length > 0 || missingOllamaUsage) && (
          <details className={styles.usageDetails}>
            <summary>
              <IconInfo size={13} aria-hidden="true" />
              {t('plugin_quota.ollama.details')}
              <IconChevronDown size={14} className={styles.chevron} aria-hidden="true" />
            </summary>
            {renderSummary(details)}
            {missingOllamaUsage && (
              <div className={styles.empty}>{t('plugin_quota.ollama.usage_unavailable')}</div>
            )}
          </details>
        )}
      </div>
    );
  },
};

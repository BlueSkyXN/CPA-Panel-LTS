import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Button } from '@/components/ui/Button';
import { IconChevronDown, IconInfo, IconRefreshCw } from '@/components/ui/icons';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { useAuthStore } from '@/stores';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { patProvidersApi } from '@/services/api/patProviders';
import type { AuthFileItem } from '@/types';
import { formatDateTimeValue } from '@/utils/format';
import {
  PAT_PACKAGE_NAMES,
  isPatProvider,
  type PatProvider,
  type PatQuotaValues,
  type PatSummary,
} from '../patProviders';
import pageStyles from '@/pages/AuthFilesPage.module.scss';
import styles from './PatAccountSummary.module.scss';

const ISO_DATE_TIME_PREFIX = /^\d{4}-\d{2}-\d{2}T/;

const formatQuotaUnit = (unit: string, t: TFunction): string => {
  if (!unit) return '';
  if (unit === 'credits') return t('plugin_quota.copilot.credits_unit');
  if (unit === 'requests') return t('plugin_quota.request_unit');
  return unit;
};

const formatQuotaAmount = (value: string, unit: string): string =>
  value !== '—' && unit ? `${value} ${unit}` : value;

function QuotaValues({ quota }: { quota: PatQuotaValues }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage || i18n.language;
  const unit = formatQuotaUnit(quota.unit, t);
  const formattedExpiresAt =
    quota.expiresAt && ISO_DATE_TIME_PREFIX.test(quota.expiresAt)
      ? formatDateTimeValue(quota.expiresAt, language) || quota.expiresAt
      : quota.expiresAt;

  return (
    <dl className={styles.values}>
      {(['total', 'used', 'remaining'] as const).map((key) => (
        <div key={key} className={styles.row}>
          <dt>{t(`pat_accounts.${key}`)}</dt>
          <dd>{formatQuotaAmount(quota[key], unit)}</dd>
        </div>
      ))}
      {formattedExpiresAt && (
        <div className={styles.row}>
          <dt>{t('pat_accounts.expires')}</dt>
          <dd title={quota.expiresAt !== formattedExpiresAt ? quota.expiresAt : undefined}>
            {formattedExpiresAt}
          </dd>
        </div>
      )}
    </dl>
  );
}

export function PatSummaryDetails({ summary }: { summary: PatSummary }) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage || i18n.language;
  const status = (value: string) =>
    t(`pat_accounts.status.${value}`, { defaultValue: t('pat_accounts.status.unknown') });
  const packageStatus = (value: string) =>
    t(`pat_accounts.status.${value}`, { defaultValue: value });
  const packageName = (name: string) =>
    PAT_PACKAGE_NAMES.has(name) ? t(`pat_accounts.package_names.${name}`) : name || '—';
  const formattedUpdatedAt = summary.updatedAt
    ? formatDateTimeValue(summary.updatedAt, language) || summary.updatedAt
    : '—';

  return (
    <div className={styles.detailsContent}>
      <dl className={styles.values}>
        <div className={styles.row}>
          <dt>{t('pat_accounts.account')}</dt>
          <dd>
            {summary.accountName || summary.label || '—'} · {status(summary.accountStatus)}
          </dd>
        </div>
        <div className={styles.row}>
          <dt>{t('pat_accounts.plan')}</dt>
          <dd>
            <span className={styles.planName}>{summary.planName || '—'}</span> ·{' '}
            {status(summary.planStatus)}
          </dd>
        </div>
        <div className={styles.row}>
          <dt>{t('pat_accounts.quota')}</dt>
          <dd>{status(summary.quota.status)}</dd>
        </div>
      </dl>

      <div className={styles.divider} aria-hidden="true" />
      <QuotaValues quota={summary.quota} />

      {summary.packages.length > 0 && (
        <details className={styles.packages}>
          <summary className={styles.packagesSummary}>
            <span>{t('pat_accounts.packages', { count: summary.packages.length })}</span>
            <IconChevronDown size={14} className={styles.chevron} aria-hidden="true" />
          </summary>
          <div className={styles.packageList}>
            {summary.packages.map((item, index) => {
              const itemStatus = item.status ? packageStatus(item.status) : '';
              return (
                <div key={index} className={styles.package}>
                  <div className={styles.packageHeader}>
                    <strong className={styles.packageName}>{packageName(item.name)}</strong>
                    {(itemStatus || item.available === false) && (
                      <div className={styles.packageMeta}>
                        {itemStatus && <span className={styles.packageStatus}>{itemStatus}</span>}
                        {item.available === false && (
                          <span className={styles.packageInactive}>
                            {t('pat_accounts.inactive_package')}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <QuotaValues quota={item} />
                </div>
              );
            })}
          </div>
        </details>
      )}

      <p className={styles.timestamp} title={summary.updatedAt || undefined}>
        {summary.updatedAt ? (
          <time dateTime={summary.updatedAt}>
            {t('pat_accounts.updated', { time: formattedUpdatedAt })}
          </time>
        ) : (
          t('pat_accounts.updated', { time: '—' })
        )}
        {summary.cached && ` · ${t('pat_accounts.cached')}`}
      </p>
    </div>
  );
}

function SummaryLoader({
  file,
  provider,
  disabled,
  detailsOnly,
}: {
  file: AuthFileItem;
  provider: PatProvider;
  disabled: boolean;
  detailsOnly: boolean;
}) {
  const { t } = useTranslation();
  const [summary, setSummary] = useState<PatSummary>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const refresh = async () => {
    if (disabled || loading) return;
    const index = String(file.auth_index ?? file.authIndex ?? '').trim();
    if (!index) {
      setError(t('pat_accounts.missing_index'));
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await patProvidersApi.summary(provider, index);
      if (alive.current) setSummary(result);
    } catch {
      if (alive.current) {
        setSummary(undefined);
        setError(t('pat_accounts.summary_failed'));
      }
    } finally {
      if (alive.current) setLoading(false);
    }
  };

  if (detailsOnly) {
    const expanded = Boolean(summary);
    return (
      <div
        className={`${styles.detailsPanel} ${expanded ? styles.detailsPanelOpen : ''}`}
        aria-label={t('pat_accounts.quota')}
      >
        <button
          type="button"
          className={styles.detailsToggle}
          aria-expanded={expanded}
          onClick={() => {
            if (summary) setSummary(undefined);
            else void refresh();
          }}
          disabled={disabled || loading}
        >
          <span className={styles.detailsToggleIcon} aria-hidden="true">
            {loading ? <LoadingSpinner size={12} /> : <IconInfo size={13} />}
          </span>
          <span className={styles.detailsToggleLabel}>
            {t(summary ? 'pat_accounts.hide_details' : 'pat_accounts.view_details')}
          </span>
          <IconChevronDown size={14} className={styles.chevron} aria-hidden="true" />
        </button>
        {(error || summary) && (
          <div className={styles.detailsBody}>
            {error && (
              <div className={pageStyles.quotaError} role="alert">
                {error}
              </div>
            )}
            {summary && <PatSummaryDetails summary={summary} />}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={pageStyles.quotaSection} aria-label={t('pat_accounts.quota')}>
      {!summary ? (
        <button
          type="button"
          className={pageStyles.quotaIdleAction}
          onClick={() => void refresh()}
          disabled={disabled || loading}
        >
          {loading ? <LoadingSpinner size={13} /> : <IconRefreshCw size={14} aria-hidden="true" />}
          <span>{t('pat_accounts.view_quota')}</span>
        </button>
      ) : (
        <div className={styles.detailsCard}>
          <PatSummaryDetails summary={summary} />
        </div>
      )}
      {error && (
        <div className={pageStyles.quotaError} role="alert">
          {error}
        </div>
      )}
      {summary && (
        <div className={pageStyles.quotaCardActions}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className={pageStyles.quotaRefreshButton}
            onClick={() => void refresh()}
            disabled={disabled || loading}
            loading={loading}
          >
            {!loading && <IconRefreshCw size={14} aria-hidden="true" />}
            {t('pat_accounts.refresh')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function PatAccountSummary({
  file,
  disabled,
  detailsOnly,
}: {
  file: AuthFileItem;
  disabled: boolean;
  detailsOnly: boolean;
}) {
  const provider = file.type ?? file.provider;
  const generation = useQuotaStore((s) => s.cacheGeneration);
  const base = useAuthStore((s) => s.apiBase);
  const supported = useAuthStore((s) => s.pluginSupportKnown && s.supportsPlugin);
  if (!isPatProvider(provider)) return null;
  return (
    <SummaryLoader
      key={`${base}:${generation}:${file.name}:${provider}:${file.auth_index ?? file.authIndex}:${String(file.modtime ?? file.modified ?? '')}:${String(file.disabled)}:${detailsOnly}`}
      file={file}
      provider={provider}
      disabled={disabled || !supported}
      detailsOnly={detailsOnly}
    />
  );
}

import type {
  AntigravityQuotaGroup,
  DevinQuotaData,
  DevinQuotaState,
  GoogleUltraQuotaData,
  GoogleUltraQuotaState,
  MetaQuotaData,
  MetaQuotaState,
} from '@/types';
import type { QuotaConfig } from './quotaConfigs';
import { apiCallApi, getApiCallErrorMessage } from '@/services/api/apiCall';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import { useConfigStore } from '@/stores/useConfigStore';
import {
  captureQuotaCacheGeneration,
  commitIfQuotaCacheCurrent,
  useQuotaStore,
} from '@/stores/useQuotaStore';
import { isRecord } from '@/utils/helpers';
import { normalizeTimestampForDateParse } from '@/utils/timestamp';
import { normalizeAuthIndex } from '@/utils/usage';
import { isDisabledAuthFile, resolveAuthProvider, createStatusError } from '@/utils/quota';
import { createDevinQuotaFetcher, DevinQuotaError } from './devinRequests';
import { createMetaQuotaFetcher, MetaQuotaError } from './metaRequests';
import styles from '@/pages/QuotaPage.module.scss';

const fetchDevin = createDevinQuotaFetcher({
  request: (payload) => apiCallApi.request(payload),
  generation: (name) => {
    const state = useQuotaStore.getState();
    return {
      session: JSON.stringify([apiClient.getConnectionRevision(), state.cacheGeneration]),
      file: state.fileGenerations[name] ?? 0,
    };
  },
});
const fetchMeta = createMetaQuotaFetcher({
  request: (payload) => apiCallApi.request(payload),
  downloadText: (name) => authFilesApi.downloadText(name),
  captureCurrent: (name) => {
    const revision = apiClient.getConnectionRevision();
    const generation = captureQuotaCacheGeneration(name);
    return () =>
      revision === apiClient.getConnectionRevision() &&
      commitIfQuotaCacheCurrent(generation, () => {});
  },
});
const layout = {
  cardClassName: styles.kimiCard,
  controlsClassName: styles.kimiControls,
  controlClassName: styles.kimiControl,
  gridClassName: styles.kimiGrid,
};

export const DEVIN_CONFIG: QuotaConfig<DevinQuotaState, DevinQuotaData> = {
  ...layout,
  type: 'devin',
  i18nPrefix: 'devin_quota',
  filterFn: (file) => resolveAuthProvider(file) === 'devin' && !isDisabledAuthFile(file),
  fetchQuota: async (file, t) => {
    try {
      return await fetchDevin(file);
    } catch (error) {
      if (error instanceof DevinQuotaError) throw new Error(t(`devin_quota.${error.code}`));
      throw error;
    }
  },
  batchConcurrency: 3,
  storeSelector: (state) => state.devinQuota,
  storeSetter: 'setDevinQuota',
  buildLoadingState: () => ({ status: 'loading' }),
  buildSuccessState: (data) => ({ status: 'success', data }),
  buildErrorState: (error, errorStatus) => ({ status: 'error', error, errorStatus }),
  renderQuotaItems: (quota, t, { styles: css, QuotaProgressBar }) => (
    <>
      {quota.data?.plan && <div className={css.quotaMeta}>{quota.data.plan}</div>}
      {quota.data?.planEndMs && (
        <div className={css.quotaMeta}>
          {t('alignment_quota.plan_end')}: {new Date(quota.data.planEndMs).toLocaleString()}
        </div>
      )}
      {quota.data?.windows.map((window) => (
        <div className={css.quotaRow} key={window.id}>
          <div className={css.quotaRowHeader}>
            <span className={css.quotaModel}>{t(`alignment_quota.${window.id}`)}</span>
            <span className={css.quotaMeta}>
              <span className={css.quotaPercent}>
                {window.remainingPercent === null
                  ? t('alignment_quota.unknown')
                  : t('alignment_quota.remaining', { percent: window.remainingPercent })}
              </span>
            </span>
          </div>
          <QuotaProgressBar
            percent={window.remainingPercent}
            highThreshold={70}
            mediumThreshold={30}
          />
          {window.resetAtMs && (
            <div className={css.quotaReset}>
              {t('alignment_quota.resets')}: {new Date(window.resetAtMs).toLocaleString()}
            </div>
          )}
        </div>
      ))}
    </>
  ),
};

export const META_CONFIG: QuotaConfig<MetaQuotaState, MetaQuotaData> = {
  ...layout,
  type: 'meta',
  i18nPrefix: 'meta_quota',
  filterFn: (file) => resolveAuthProvider(file) === 'meta' && !isDisabledAuthFile(file),
  fetchQuota: async (file, t) => {
    try {
      return await fetchMeta(file);
    } catch (error) {
      if (error instanceof MetaQuotaError)
        throw createStatusError(t(`meta_quota.${error.code}`), error.status);
      throw error;
    }
  },
  storeSelector: (state) => state.metaQuota,
  storeSetter: 'setMetaQuota',
  buildLoadingState: () => ({ status: 'loading' }),
  buildSuccessState: (data) => ({ status: 'success', data }),
  buildErrorState: (error, errorStatus) => ({ status: 'error', error, errorStatus }),
  renderQuotaItems: (quota, t, { styles: css, QuotaProgressBar }) => (
    <>
      {quota.data?.planName && <div className={css.quotaMeta}>{quota.data.planName}</div>}
      {quota.data?.isSubscriptionActive !== undefined && (
        <div className={css.quotaMeta}>
          {t(
            quota.data.isSubscriptionActive ? 'alignment_quota.active' : 'alignment_quota.inactive'
          )}
        </div>
      )}
      {quota.data?.windows.map((window) => (
        <div className={css.quotaRow} key={window.id}>
          <div className={css.quotaRowHeader}>
            <span className={css.quotaModel}>
              {window.durationMinutes
                ? t('alignment_quota.minutes', { count: window.durationMinutes })
                : t(`alignment_quota.${window.id}`)}
            </span>
            <span className={css.quotaMeta}>
              <span className={css.quotaPercent}>
                {window.usedPercent === null
                  ? t('alignment_quota.unknown')
                  : t('alignment_quota.remaining', { percent: 100 - window.usedPercent })}
              </span>
            </span>
          </div>
          <QuotaProgressBar
            percent={window.usedPercent === null ? null : 100 - window.usedPercent}
            highThreshold={70}
            mediumThreshold={30}
          />
          {window.resetAt && (
            <div className={css.quotaReset}>
              {t('alignment_quota.resets')}: {new Date(window.resetAt * 1000).toLocaleString()}
            </div>
          )}
        </div>
      ))}
    </>
  ),
};

export function parseGoogleUltraGroup(body: unknown): AntigravityQuotaGroup | null {
  if (!isRecord(body)) return null;
  const percent =
    'remainingPercentage' in body ? body.remainingPercentage : body.remaining_percentage;
  if (
    percent != null &&
    (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)
  ) {
    return null;
  }
  const reset = 'resetTime' in body ? body.resetTime : body.reset_time;
  if (reset != null && typeof reset !== 'string') return null;
  const resetTime = reset ? normalizeTimestampForDateParse(reset) || undefined : undefined;
  if (resetTime) {
    // Date.parse 会把 2 月 31 日滚动到 3 月，不能据此判定额度已耗尽。
    const date = resetTime.slice(0, 10);
    if (
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(resetTime) ||
      !Number.isFinite(Date.parse(resetTime)) ||
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
    ) {
      return null;
    }
  }
  // Proto3 可能省略零值，此时必须有合法的重置时间才能认定剩余额度为零。
  if (percent == null && !resetTime) return null;
  return {
    id: 'google-ultra',
    label: 'Google AI Ultra',
    buckets: [
      {
        id: 'monthly',
        label: 'google_ultra_quota.monthly',
        remainingFraction: (percent ?? 0) / 100,
        resetTime,
      },
    ],
  };
}

export const GOOGLE_ULTRA_CONFIG: QuotaConfig<GoogleUltraQuotaState, GoogleUltraQuotaData> = {
  ...layout,
  type: 'google-ultra',
  i18nPrefix: 'google_ultra_quota',
  filterFn: (file) => resolveAuthProvider(file) === 'google-ultra' && !isDisabledAuthFile(file),
  fetchQuota: async (file, t) => {
    const authIndex = normalizeAuthIndex(file.authIndex ?? file.auth_index);
    if (!authIndex) throw new Error(t('plugin_quota.missing_auth_index'));
    const revision = apiClient.getConnectionRevision();
    const generation = captureQuotaCacheGeneration(file.name);
    const current = () =>
      revision === apiClient.getConnectionRevision() &&
      commitIfQuotaCacheCurrent(generation, () => {});
    const config = await useConfigStore.getState().fetchConfig();
    if (!current()) throw new Error(t('common.unknown_error'));
    const version = config.googleUltraClientVersion;
    if (!version) throw new Error(t('auth_login.google_ultra_config_required'));
    const result = await apiCallApi.request({
      method: 'GET',
      authIndex,
      url: 'https://generativelanguage.googleapis.com/v1alpha:getUsagePerUserQuota',
      header: {
        Authorization: 'Bearer $TOKEN$',
        Accept: 'application/json',
        'User-Agent': version,
        'x-goog-api-client': version,
      },
    });
    if (!current()) throw new Error(t('common.unknown_error'));
    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw createStatusError(getApiCallErrorMessage(result), result.statusCode);
    }
    const group = parseGoogleUltraGroup(result.body);
    if (!group) throw new Error(t('plugin_quota.empty_data'));
    return { groups: [group] };
  },
  storeSelector: (state) => state.googleUltraQuota,
  storeSetter: 'setGoogleUltraQuota',
  buildLoadingState: () => ({ status: 'loading', groups: [] }),
  buildSuccessState: (data) => ({ status: 'success', ...data }),
  buildErrorState: (error, errorStatus) => ({ status: 'error', groups: [], error, errorStatus }),
  renderQuotaItems: (quota, t, { styles: css, QuotaProgressBar }) => (
    <>
      {quota.groups.map((group) => (
        <div key={group.id}>
          <div className={css.quotaMeta}>{group.label}</div>
          {group.buckets.map((bucket) => {
            const percent = Number((bucket.remainingFraction * 100).toFixed(2));
            return (
              <div key={bucket.id} className={css.quotaRow}>
                <div className={css.quotaRowHeader}>
                  <span className={css.quotaModel}>{t(bucket.label)}</span>
                  <span className={css.quotaMeta}>
                    <span className={css.quotaPercent}>
                      {t('alignment_quota.remaining', { percent })}
                    </span>
                  </span>
                </div>
                <QuotaProgressBar percent={percent} highThreshold={70} mediumThreshold={30} />
                {bucket.resetTime && (
                  <div className={css.quotaReset}>
                    {t('alignment_quota.resets')}: {new Date(bucket.resetTime).toLocaleString()}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </>
  ),
};

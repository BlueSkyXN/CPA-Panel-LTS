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
            <span>{t(`alignment_quota.${window.id}`)}</span>
            <span>
              {window.remainingPercent === null
                ? t('alignment_quota.unknown')
                : t('alignment_quota.remaining', { percent: window.remainingPercent })}
            </span>
          </div>
          <QuotaProgressBar
            percent={window.remainingPercent}
            highThreshold={70}
            mediumThreshold={30}
          />
          {window.resetAtMs && (
            <div>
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
            <span>
              {window.durationMinutes
                ? t('alignment_quota.minutes', { count: window.durationMinutes })
                : t(`alignment_quota.${window.id}`)}
            </span>
            <span>
              {window.usedPercent === null
                ? t('alignment_quota.unknown')
                : t('alignment_quota.remaining', { percent: 100 - window.usedPercent })}
            </span>
          </div>
          <QuotaProgressBar
            percent={window.usedPercent === null ? null : 100 - window.usedPercent}
            highThreshold={70}
            mediumThreshold={30}
          />
          {window.resetAt && (
            <div>
              {t('alignment_quota.resets')}: {new Date(window.resetAt * 1000).toLocaleString()}
            </div>
          )}
        </div>
      ))}
    </>
  ),
};

export function parseGoogleUltraGroup(model: string, body: unknown): AntigravityQuotaGroup | null {
  if (!isRecord(body) || !Array.isArray(body.quotaItems) || !body.quotaItems.length) return null;
  const buckets: AntigravityQuotaGroup['buckets'] = [];
  for (const item of body.quotaItems) {
    if (!isRecord(item) || typeof item.type !== 'string' || !item.type.trim()) return null;
    // Proto3 omits scalar zeroes; only a valid quota item can imply exhaustion.
    const percent = item.remainingPercentage === undefined ? 0 : item.remainingPercentage;
    if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100) {
      return null;
    }
    const resetTime = typeof item.resetTime === 'string' ? item.resetTime : undefined;
    const resetAtMs = resetTime ? Date.parse(resetTime) : NaN;
    buckets.push({
      id: `${model}:${item.type}:${buckets.length}`,
      label: item.type,
      remainingFraction: percent / 100,
      resetTime: Number.isFinite(resetAtMs) ? resetTime : undefined,
    });
  }
  return { id: model, label: model, buckets };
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
    const [config, definitions] = await Promise.all([
      useConfigStore.getState().fetchConfig(),
      authFilesApi.getModelDefinitions('google-ultra'),
    ]);
    const version = config.googleUltraClientVersion;
    if (!version) throw new Error(t('auth_login.google_ultra_config_required'));
    const models = new Set(
      definitions
        .map((model) => model.id)
        .filter((id) => typeof id === 'string' && /^[\w.-]+$/.test(id))
    );
    const groups: AntigravityQuotaGroup[] = [];
    const modelErrors: string[] = [];
    let firstError: unknown;
    for (const model of models) {
      if (!current()) throw new Error(t('common.unknown_error'));
      try {
        const result = await apiCallApi.request({
          method: 'GET',
          authIndex,
          url: `https://generativelanguage.googleapis.com/v1alpha/models/${encodeURIComponent(model)}:getUsagePerUserQuota`,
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
        const group = parseGoogleUltraGroup(model, result.body);
        if (!group) throw new Error(t('plugin_quota.empty_data'));
        groups.push(group);
      } catch (error) {
        firstError ??= error;
        modelErrors.push(
          `${model}: ${error instanceof Error ? error.message : t('common.unknown_error')}`
        );
      }
    }
    if (!groups.length) throw firstError ?? new Error(t('plugin_quota.empty_data'));
    return { groups, modelErrors };
  },
  storeSelector: (state) => state.googleUltraQuota,
  storeSetter: 'setGoogleUltraQuota',
  buildLoadingState: () => ({ status: 'loading', groups: [] }),
  buildSuccessState: (data) => ({ status: 'success', ...data }),
  buildErrorState: (error, errorStatus) => ({ status: 'error', groups: [], error, errorStatus }),
  renderQuotaItems: (quota, t, { styles: css, QuotaProgressBar }) => (
    <>
      {quota.groups.map((group) => (
        <div key={group.id} className={css.quotaRow}>
          <div className={css.quotaMeta}>{group.label}</div>
          {group.buckets.map((bucket) => {
            const percent = Number((bucket.remainingFraction * 100).toFixed(2));
            return (
              <div key={bucket.id} className={css.quotaRow}>
                <div className={css.quotaRowHeader}>
                  <span>{bucket.label}</span>
                  <span>{t('alignment_quota.remaining', { percent })}</span>
                </div>
                <QuotaProgressBar percent={percent} highThreshold={70} mediumThreshold={30} />
                {bucket.resetTime && (
                  <div>
                    {t('alignment_quota.resets')}: {new Date(bucket.resetTime).toLocaleString()}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {quota.modelErrors?.map((message) => (
        <div key={message} className={css.quotaMeta}>
          {t('google_ultra_quota.load_failed', { message })}
        </div>
      ))}
    </>
  ),
};

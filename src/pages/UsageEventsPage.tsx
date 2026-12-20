import { decodeUsageQuerySession } from '@/services/api/usageQuery';
import { ltsExtensionClient } from '@/services/api/client';
import { cacheEventsView, cacheLocationSearch, readCacheReturnContext, rememberCacheEvents, type CacheEventsView, type CacheUsageRow } from '@/lts/cacheDiagnostics/cacheNavigation';
import { isCacheValueState } from '@/utils/usage/cacheAnalytics';
import { isRecord } from '@/utils/helpers';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { readAnalyticsNavigationState } from '@/utils/usage/analyticsFilters';
import {
  analyticsReturnState,
  readAnalyticsReturnContext,
  restoredQuerySession,
} from '@/utils/usage/analyticsNavigation';
import { useAuthStore } from '@/stores/useAuthStore';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { RequestEventsDetailsCard } from '@/components/usage/RequestEventsDetailsCard';
import { useUsageData } from '@/components/usage/hooks/useUsageData';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { providersApi } from '@/services/api';
import { useConfigStore } from '@/stores';
import type { OpenAIProviderConfig } from '@/types';
import { USAGE_PRESET_TIME_RANGES, type UsageTimeRange } from '@/utils/usage';
import { optionalLocalStorage } from '@/services/storage/optionalStorage';
import { buildUsageEventsSearch, resolveUsageEventsScope } from '@/utils/usage/eventWorkspace';
import styles from './UsagePage.module.scss';

export function UsageEventsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isMobile = useMediaQuery('(max-width: 768px)');
  const [toolsOpen, setToolsOpen] = useState(false);
  const location = useLocation();
  const initialAnalyticsFilters = useMemo(
    () => readAnalyticsNavigationState(location.state),
    [location.state]
  );
  const [searchParams, setSearchParams] = useSearchParams();
  const scope = useMemo(
    () => resolveUsageEventsScope(searchParams, optionalLocalStorage),
    [searchParams]
  );
  const config = useConfigStore((state) => state.config);
  const providerSource = config?.openaiCompatibility;
  const [providerState, setProviderState] = useState<{
    source: OpenAIProviderConfig[] | undefined;
    providers: OpenAIProviderConfig[];
  } | null>(null);
  const {
    usage,
    loading,
    error,
    lastRefreshedAt,
    priceProfile,
    loadUsage,
    querySession,
    handleExport,
    handleImport,
    handleImportChange,
    importInputRef,
    exporting,
    importing,
  } = useUsageData();
  const incomingSession = useMemo(() => {
    if (!isRecord(location.state) || !location.state.analyticsSession) return null;
    try {
      return decodeUsageQuerySession(location.state.analyticsSession);
    } catch {
      return null;
    }
  }, [location.state]);
  // 可观测看板摘要带的失败下钻用 failed=1 表达"只看失败记录"，
  // 复用事件页已有的结果筛选语义，不引入并行的一套参数。
  const initialResultFailed = searchParams.get('failed') === '1';
  const cacheReadParam = searchParams.get('cache_read_state');
  const initialCacheReadState = isCacheValueState(cacheReadParam) ? cacheReadParam : undefined;
  const cacheWriteParam = searchParams.get('cache_write_state');
  const initialCacheWriteState = isCacheValueState(cacheWriteParam) ? cacheWriteParam : undefined;
  const connection = useAuthStore((state) => JSON.stringify([state.profileId, state.apiBase]));
  const returnContext = useMemo(
    () =>
      readAnalyticsReturnContext(
        isRecord(location.state) ? location.state.analyticsReturnContext : null,
        connection
      ),
    [location.state, connection]
  );
  const cacheConnection = JSON.stringify([connection, ltsExtensionClient.getConnectionGeneration()]);
  const restoreContext = readCacheReturnContext(
    isRecord(location.state) ? location.state.cacheRestoreContext : null, cacheConnection
  );
  const restoreCacheView = cacheEventsView(restoreContext);
  const pinnedSession = restoreCacheView?.session ?? (returnContext ? incomingSession : null);
  const openCacheAnalysis = (row: CacheUsageRow, view: CacheEventsView) => {
    const token = rememberCacheEvents(cacheConnection, view);
    const context = { pathname: '/usage/events', search: location.search, connection: cacheConnection, token };
    const source = { ...(isRecord(location.state) ? location.state : {}), cacheRestoreContext: context };
    navigate(`/usage/events${location.search}`, { replace: true, state: source });
    navigate(`/analytics/cache${cacheLocationSearch(row)}`, {
      state: { cacheReturnContext: context, cacheSourceState: source, cacheUsageRow: row },
    });
  };
  const [releasedSnapshot, setReleasedSnapshot] = useState<string | null>(null);
  const selectedSession = restoredQuerySession(querySession,
    pinnedSession && releasedSnapshot !== pinnedSession.bound ? pinnedSession : null);
  const pinnedBound = pinnedSession?.bound;
  const refresh = async () => {
    await loadUsage();
    setReleasedSnapshot(pinnedBound ?? null);
    if (pinnedBound)
      navigate(`${location.pathname}${location.search}`, {
        replace: true,
        state: { ...(isRecord(location.state) ? location.state : {}), analyticsSession: null },
      });
  };
  useHeaderRefresh(refresh);

  useEffect(() => {
    let stopped = false;
    providersApi
      .getOpenAIProviders()
      .then((providers) => {
        if (!stopped) setProviderState({ source: providerSource, providers: providers || [] });
      })
      .catch(() => {
        if (!stopped) setProviderState(null);
      });
    return () => {
      stopped = true;
    };
  }, [providerSource]);

  const providers =
    providerState?.source === providerSource && providerState
      ? providerState.providers
      : (providerSource ?? []);
  const ranges: UsageTimeRange[] = ['all', ...USAGE_PRESET_TIME_RANGES];
  if (scope.range === 'custom') ranges.push('custom');

  return (
    <div
      className={`${styles.container} ${styles.requestEventsWorkspace}`}
      data-testid="usage-events-workspace"
    >
      <div className={styles.header}>
        <h1 className={styles.pageTitle}>{t('usage_stats.request_events_workspace_title')}</h1>
        <div className={styles.headerActions}>
          <Select
            value={scope.range}
            options={ranges.map((value) => ({ value, label: t(`usage_stats.range_${value}`) }))}
            onChange={(value) =>
              {
                const next = new URLSearchParams(buildUsageEventsSearch(value as UsageTimeRange, scope.customRange));
                for (const field of ['failed', 'cache_read_state', 'cache_write_state']) {
                  const current = searchParams.get(field);
                  if (current) next.set(field, current);
                }
                setSearchParams(next, { state: location.state });
              }
            }
            ariaLabel={t('usage_stats.range_filter')}
            fullWidth={false}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              returnContext
                ? navigate(`${returnContext.pathname}${returnContext.search}`, {
                    state: analyticsReturnState(returnContext),
                  })
                : navigate('/usage')
            }
            title={returnContext ? t('analytics.back_to_dashboard_hint') : undefined}
          >
            {returnContext ? t('analytics.back_to_dashboard') : t('usage_stats.pricing_back')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refresh().catch(() => {})}
            disabled={loading || importing || exporting}
          >
            {loading ? t('common.loading') : t('usage_stats.refresh')}
          </Button>
          {isMobile && (
            <Button size="sm" variant="ghost" aria-expanded={toolsOpen}
              onClick={() => setToolsOpen((open) => !open)}>
              {t('usage_stats.event_tools')} {toolsOpen ? '−' : '+'}
            </Button>
          )}
          {(!isMobile || toolsOpen) && (
            <>
              <Button variant="secondary" size="sm" onClick={() => navigate('/usage/pricing')}>
                {t('usage_stats.pricing_title')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleExport}
                title={t('usage_stats.export_backup_hint')}
                loading={exporting}
                disabled={loading || importing}
              >
                {t('usage_stats.export_backup')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={handleImport}
                loading={importing}
                disabled={loading || exporting}
              >
                {t('usage_stats.import')}
              </Button>
            </>
          )}
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={handleImportChange}
          />
        </div>
      </div>
      {error && <div className={styles.errorBox}>{error}</div>}
      {!scope.valid && (
        <div className={styles.errorBox}>{t('usage_stats.request_events_invalid_scope')}</div>
      )}
      <RequestEventsDetailsCard
        workspace
        key={JSON.stringify([connection, initialAnalyticsFilters, initialResultFailed, initialCacheReadState, initialCacheWriteState, restoreContext?.token])}
        initialAnalyticsFilters={initialAnalyticsFilters}
        initialResultFailed={initialResultFailed}
        initialCacheReadState={initialCacheReadState}
        initialCacheWriteState={initialCacheWriteState}
        onAnalyze={openCacheAnalysis}
        restoreCacheView={restoreCacheView}
        querySession={scope.valid ? selectedSession : null}
        usage={scope.valid ? usage : null}
        loading={loading}
        pageTimeRange={scope.range}
        pageTimeRangeCustom={scope.customRange}
        referenceNowMs={selectedSession?.now_ms ?? lastRefreshedAt?.getTime() ?? 0}
        priceProfile={priceProfile}
        requestApiKeys={config?.apiKeys || []}
        geminiKeys={config?.geminiApiKeys || []}
        claudeConfigs={config?.claudeApiKeys || []}
        codexConfigs={config?.codexApiKeys || []}
        vertexConfigs={config?.vertexApiKeys || []}
        openaiProviders={providers}
      />
    </div>
  );
}

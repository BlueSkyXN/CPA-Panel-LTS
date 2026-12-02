import { createElement, useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useUsageQuerySession } from './useUsageQuery';
import { useUsageQueryStore, usageConnectionScope } from '@/stores/useUsageQueryStore';
import { preparePriceProfile } from '@/utils/usage/pricing';
import type { UsageQuerySession } from '@/types/usageQuery';
import { useTranslation } from 'react-i18next';
import { USAGE_STATS_STALE_TIME_MS, useNotificationStore, useUsageStatsStore } from '@/stores';
import { usageApi } from '@/services/api/usage';
import {
  evictedUsageDetails,
  getUsageImportErrorCode,
  getUsageImportErrorTranslationKey,
  isMigratedV1UsageImportReceipt,
  isMigratedV2UsageImportReceipt,
} from '@/services/api/usageImportContract';
import { downloadBlob } from '@/utils/download';
import {
  createDefaultPriceProfileV3,
  loadPriceProfileV3,
  normalizePriceProfileV3,
  savePriceProfileV3,
  type PriceProfileLoadSource,
  type PriceProfileV3,
} from '@/utils/usage';
import { analyzeUsageImport, discardDraftCacheRoutes } from '@/utils/usage/importPreflight';

export interface UsagePayload {
  total_requests?: number;
  success_count?: number;
  failure_count?: number;
  total_tokens?: number;
  apis?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface UseUsageDataReturn {
  querySession: UsageQuerySession | null;
  usage: UsagePayload | null;
  loading: boolean;
  error: string;
  lastRefreshedAt: Date | null;
  priceProfile: PriceProfileV3;
  priceProfileSource: PriceProfileLoadSource;
  priceProfileWarnings: string[];
  setPriceProfile: (profile: PriceProfileV3) => boolean;
  loadUsage: () => Promise<void>;
  handleExport: () => Promise<void>;
  handleImport: () => void;
  handleImportChange: (event: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
  importInputRef: React.RefObject<HTMLInputElement | null>;
  exporting: boolean;
  importing: boolean;
}

export function useUsageData(): UseUsageDataReturn {
  const { t } = useTranslation();
  const { showNotification, showConfirmation } = useNotificationStore();
  const usageSnapshot = useUsageStatsStore((state) => state.usage);
  const legacyLoading = useUsageStatsStore((state) => state.loading);
  const storeError = useUsageStatsStore((state) => state.error);
  const lastRefreshedAtTs = useUsageStatsStore((state) => state.lastRefreshedAt);
  const loadUsageStats = useUsageStatsStore((state) => state.loadUsageStats);
  const queryState = useUsageQuerySession();
  const loadQuerySession = queryState.load;

  const [priceProfile, setPriceProfileState] = useState<PriceProfileV3>(
    createDefaultPriceProfileV3
  );
  const [priceProfileSource, setPriceProfileSource] = useState<PriceProfileLoadSource>('default');
  const [priceProfileWarnings, setPriceProfileWarnings] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const loadUsage = useCallback(async () => {
    await loadQuerySession(true);
    if (useUsageQueryStore.getState().mode === 'legacy') await loadUsageStats({ force: true, staleTimeMs: USAGE_STATS_STALE_TIME_MS });
  }, [loadUsageStats, loadQuerySession]);

  useEffect(() => {
    if (queryState.mode === 'legacy') void loadUsageStats({ staleTimeMs: USAGE_STATS_STALE_TIME_MS }).catch(() => {});
  }, [loadUsageStats, queryState.mode]);

  useEffect(() => {
    const loaded = loadPriceProfileV3();
    setPriceProfileState(loaded.profile);
    setPriceProfileSource(loaded.source);
    setPriceProfileWarnings(loaded.warnings);
  }, []);

  const handleExport = async () => {
    setExporting(true);
    try {
      const data = await usageApi.exportUsage();
      discardDraftCacheRoutes(data);
      const exportedAt =
        typeof data?.exported_at === 'string' ? new Date(data.exported_at) : new Date();
      const safeTimestamp = Number.isNaN(exportedAt.getTime())
        ? new Date().toISOString()
        : exportedAt.toISOString();
      const filename = `usage-export-${safeTimestamp.replace(/[:.]/g, '-')}.json`;
      downloadBlob({
        filename,
        blob: new Blob([JSON.stringify(data ?? {}, null, 2)], { type: 'application/json' }),
      });
      const evicted = evictedUsageDetails(data);
      if (evicted > 0) {
        showNotification(t('usage_stats.backup_pruned', { count: evicted }), 'warning');
      } else {
        showNotification(t('usage_stats.export_success'), 'success');
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      showNotification(
        `${t('notification.download_failed')}${message ? `: ${message}` : ''}`,
        'error'
      );
    } finally {
      setExporting(false);
    }
  };

  const handleImport = () => {
    importInputRef.current?.click();
  };

  const handleImportChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const importScope = usageConnectionScope();

    setImporting(true);
    let payload: unknown = null;
    try {
      const text = await file.text();
      try {
        payload = JSON.parse(text);
        discardDraftCacheRoutes(payload);
      } catch {
        showNotification(t('usage_stats.import_invalid'), 'error');
        return;
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '';
      showNotification(
        `${t('notification.upload_failed')}${message ? `: ${message}` : ''}`,
        'error'
      );
      return;
    } finally {
      setImporting(false);
    }

    if (importScope !== usageConnectionScope()) return;
    // 显式导入操作才读取完整备份，保留与现存记录的重叠检查；日常查询不走此路径。
    let currentUsage = queryState.mode === 'legacy' ? usageSnapshot : null;
    if (queryState.mode === 'query') {
      setImporting(true);
      try {
        const backup = await usageApi.exportUsage();
        discardDraftCacheRoutes(backup);
        currentUsage = backup.usage ?? null;
      }
      catch { currentUsage = null; }
      finally { setImporting(false); }
    }
    if (importScope !== usageConnectionScope()) return;
    const preflight = analyzeUsageImport(payload, currentUsage);
    if (!preflight.valid) {
      const issue = preflight.issues[0];
      showNotification(
        issue ? t(getUsageImportErrorTranslationKey(issue)) : t('usage_stats.import_invalid'),
        'error'
      );
      return;
    }

    const summaryItems = [
      t('usage_stats.import_review_summary', {
        version: preflight.version ?? '-',
        details: preflight.detailCount,
      }),
      t('usage_stats.import_review_duplicates', { count: preflight.duplicateCount }),
      t('usage_stats.import_review_overlaps', { count: preflight.overlapCount }),
      t('usage_stats.import_review_uncertain_identities', {
        count: preflight.uncertainIdentityCount,
      }),
    ];

    const evicted = evictedUsageDetails(payload);
    if (evicted > 0) summaryItems.push(t('usage_stats.backup_pruned', { count: evicted }));

    showConfirmation({
      title: t('usage_stats.import_review_title'),
      message: createElement(
        'div',
        { style: { display: 'grid', gap: '0.75rem' } },
        createElement('p', { style: { margin: 0 } }, t('usage_stats.import_review_intro')),
        createElement(
          'ul',
          { style: { margin: 0, paddingLeft: '1.25rem' } },
          summaryItems.map((item, index) => createElement('li', { key: index }, item))
        ),
        !preflight.currentUsageAvailable
          ? createElement(
              'p',
              { style: { margin: 0 } },
              t('usage_stats.import_review_current_unavailable')
            )
          : null
      ),
      confirmText: t('usage_stats.import_review_confirm'),
      variant: 'primary',
      onConfirm: async () => {
        if (importScope !== usageConnectionScope()) return;
        setImporting(true);
        try {
          const result = await usageApi.importUsage(payload);
          showNotification(
            t(
              isMigratedV1UsageImportReceipt(result)
                ? 'usage_stats.import_success_migrated_v1'
                : isMigratedV2UsageImportReceipt(result)
                  ? 'usage_stats.import_success_migrated_v2'
                  : 'usage_stats.import_success',
              {
                added: result.added,
                skipped: result.skipped,
                total: result.total_requests,
                failed: result.failed_requests,
                schemaVersion: result.schema_version,
              }
            ),
            'success'
          );
          try {
            await loadUsage();
          } catch (err: unknown) {
            const message = err instanceof Error ? err.message : '';
            showNotification(
              `${t('notification.refresh_failed')}${message ? `: ${message}` : ''}`,
              'error'
            );
          }
        } catch (err: unknown) {
          const code = getUsageImportErrorCode(err);
          if (code) {
            showNotification(t(getUsageImportErrorTranslationKey(code)), 'error');
          } else {
            const message = err instanceof Error ? err.message : '';
            showNotification(
              `${t('notification.upload_failed')}${message ? `: ${message}` : ''}`,
              'error'
            );
          }
        } finally {
          setImporting(false);
        }
      },
    });
  };

  const handleSetPriceProfile = useCallback(
    (profile: PriceProfileV3) => {
      const normalized = normalizePriceProfileV3(profile);
      if (!savePriceProfileV3(normalized.profile)) {
        showNotification(t('usage_stats.pricing_profile_save_failed'), 'error');
        return false;
      }
      setPriceProfileState(normalized.profile);
      setPriceProfileSource('v3');
      setPriceProfileWarnings(normalized.warnings);
      return true;
    },
    [showNotification, t]
  );

  const usage = queryState.mode === 'legacy' ? usageSnapshot as UsagePayload | null : null;
  const loading = queryState.loading || queryState.mode === 'unknown' || queryState.mode === 'legacy' && legacyLoading;
  const error = queryState.error || (queryState.mode === 'legacy' ? storeError : '') || '';
  const refreshedAt = queryState.mode === 'legacy' ? lastRefreshedAtTs : queryState.session?.now_ms;
  const lastRefreshedAt = refreshedAt ? new Date(refreshedAt) : null;
  const preparedProfile = useMemo(
    () => preparePriceProfile(priceProfile, refreshedAt ?? undefined),
    [priceProfile, refreshedAt]
  );

  return {
    querySession: queryState.mode === 'query' ? queryState.session : null,
    usage,
    loading,
    error,
    lastRefreshedAt,
    priceProfile: preparedProfile,
    priceProfileSource,
    priceProfileWarnings,
    setPriceProfile: handleSetPriceProfile,
    loadUsage,
    handleExport,
    handleImport,
    handleImportChange,
    importInputRef,
    exporting,
    importing,
  };
}

import { useEffect, useMemo } from 'react';
import { useProviderStats } from '@/components/providers/hooks/useProviderStats';
import { indexUsageDetailsByAuthIndex, indexUsageDetailsBySource } from '@/utils/usageIndex';
import type { ProviderFullUsage } from './fullUsageStatus';

/** 仅显式关闭完整统计后，工作台才可切换到近期请求。 */
export function useProviderFullUsage(enabled: boolean) {
  const { keyStats, usageDetails, querySummary, loadKeyStats, refreshKeyStats, hasData, error } =
    useProviderStats({ enabled });
  const usageDetailsBySource = useMemo(
    () => indexUsageDetailsBySource(usageDetails, querySummary),
    [usageDetails, querySummary]
  );
  const usageDetailsByAuthIndex = useMemo(
    () => indexUsageDetailsByAuthIndex(usageDetails, querySummary),
    [usageDetails, querySummary]
  );

  useEffect(() => {
    if (enabled) void loadKeyStats().catch(() => undefined);
  }, [enabled, loadKeyStats]);

  const fullUsage = useMemo<ProviderFullUsage | undefined>(
    () =>
      enabled && hasData && !error
        ? { keyStats, usageDetailsBySource, usageDetailsByAuthIndex }
        : undefined,
    [enabled, hasData, error, keyStats, usageDetailsBySource, usageDetailsByAuthIndex]
  );

  return { fullUsage, failed: enabled && Boolean(error), refreshFullUsage: refreshKeyStats };
}

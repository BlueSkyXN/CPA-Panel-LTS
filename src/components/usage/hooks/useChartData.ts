import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChartOptions } from 'chart.js';
import { buildChartData, type ChartData, type UsageTimeWindow } from '@/utils/usage';
import { buildChartOptions } from '@/utils/usage/chartConfig';
import type { UsagePayload } from './useUsageData';

export interface UseChartDataOptions {
  usage: UsagePayload | null;
  chartLines: string[];
  isMobile: boolean;
  timeWindow?: UsageTimeWindow | null;
}

export interface UseChartDataReturn {
  requestsPeriod: 'hour' | 'day';
  setRequestsPeriod: (period: 'hour' | 'day') => void;
  tokensPeriod: 'hour' | 'day';
  setTokensPeriod: (period: 'hour' | 'day') => void;
  requestsChartData: ChartData;
  tokensChartData: ChartData;
  requestsChartOptions: ChartOptions<'line'>;
  tokensChartOptions: ChartOptions<'line'>;
}

export function useChartData({
  usage,
  chartLines,
  isMobile,
  timeWindow,
}: UseChartDataOptions): UseChartDataReturn {
  const { t } = useTranslation();
  const allModelsLabel = t('usage_stats.chart_line_all');
  const [requestsPeriod, setRequestsPeriod] = useState<'hour' | 'day'>('day');
  const [tokensPeriod, setTokensPeriod] = useState<'hour' | 'day'>('day');

  const requestsChartData = useMemo(() => {
    if (!usage) return { labels: [], datasets: [] };
    return buildChartData(usage, requestsPeriod, 'requests', chartLines, { timeWindow, allModelsLabel });
  }, [usage, requestsPeriod, chartLines, timeWindow, allModelsLabel]);

  const tokensChartData = useMemo(() => {
    if (!usage) return { labels: [], datasets: [] };
    return buildChartData(usage, tokensPeriod, 'tokens', chartLines, { timeWindow, allModelsLabel });
  }, [usage, tokensPeriod, chartLines, timeWindow, allModelsLabel]);

  const requestsChartOptions = useMemo(
    () =>
      buildChartOptions({
        period: requestsPeriod,
        labels: requestsChartData.labels,
        isMobile,
      }),
    [requestsPeriod, requestsChartData.labels, isMobile]
  );

  const tokensChartOptions = useMemo(
    () =>
      buildChartOptions({
        period: tokensPeriod,
        labels: tokensChartData.labels,
        isMobile,
      }),
    [tokensPeriod, tokensChartData.labels, isMobile]
  );

  return {
    requestsPeriod,
    setRequestsPeriod,
    tokensPeriod,
    setTokensPeriod,
    requestsChartData,
    tokensChartData,
    requestsChartOptions,
    tokensChartOptions,
  };
}

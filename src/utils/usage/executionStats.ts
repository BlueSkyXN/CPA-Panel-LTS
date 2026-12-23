import type { UsageQuerySummary } from '@/types/usageQuery';
import type { PriceProfileV3 } from './pricing';
import { queryCoverage } from './queryView';
import type { Execution } from './execution';

type Row = {
  execution?: Execution;
  failed: boolean;
  failureReason: string | null;
  latencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number | null;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costAmount: number | null;
};

export function localExecutionStats(rows: Row[]) {
  const compressed = rows.filter((r) => r.execution?.request_kind === 'compaction');
  const sum = (get: (r: Row) => number) => compressed.reduce((n, r) => n + get(r), 0);
  const cost = (list: Row[]) =>
    list.length && list.every((r) => r.costAmount !== null)
      ? list.reduce((n, r) => n + (r.costAmount ?? 0), 0)
      : null;
  const failures: Record<string, number> = Object.create(null);
  for (const r of compressed)
    if (r.failed) {
      const reason = r.failureReason || 'unknown';
      failures[reason] = (failures[reason] ?? 0) + 1;
    }
  return {
    classified: rows.filter((r) => r.execution).length,
    total: rows.length,
    totalTokens: rows.reduce((n, r) => n + r.totalTokens, 0),
    cost: cost(compressed),
    totalCost: cost(rows),
    failures,
    metrics: {
      requests: compressed.length,
      success: sum((r) => Number(!r.failed)),
      tokens: sum((r) => r.totalTokens),
      input: sum((r) => r.inputTokens),
      output: sum((r) => r.outputTokens),
      reasoning: sum((r) => r.reasoningTokens ?? 0),
      cache_read: sum((r) => r.cacheReadTokens),
      cache_write: sum((r) => r.cacheWriteTokens),
      latency_ms: sum((r) => r.latencyMs ?? 0),
      latency_samples: sum((r) => Number(r.latencyMs !== null)),
    },
  };
}

export function remoteExecutionStats(summary: UsageQuerySummary, profile: PriceProfileV3) {
  const cost = (metrics: UsageQuerySummary['totals'] | undefined) => {
    const c = queryCoverage(metrics, profile);
    return metrics && metrics.requests > 0 && c.pricedRequests === metrics.requests
      ? c.estimatedAmount
      : null;
  };
  return {
    classified: summary.classified ?? 0,
    total: summary.totals.requests,
    totalTokens: summary.totals.tokens,
    totalCost: cost(summary.totals),
    cost: cost(summary.compaction?.metrics),
    failures: summary.compaction?.failures ?? {},
    metrics: summary.compaction?.metrics ?? localExecutionStats([]).metrics,
  };
}

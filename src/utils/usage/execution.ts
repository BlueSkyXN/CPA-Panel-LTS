import type { UsageQueryFilter } from '@/types/usageQuery';
import type { TFunction } from 'i18next';

export interface Execution {
  request_kind: 'compaction' | 'inference';
  compaction_mode?: 'native' | 'cpa';
  client_transport?: 'http' | 'sse' | 'websocket';
  summary_model?: string;
  planning_requests?: number;
  inference_requests?: number;
}
export type ExecutionFilter = Pick<UsageQueryFilter, keyof Execution | 'upstream_transport'>;

export function isExecution(value: unknown): value is Execution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  const count = (v: unknown) =>
    v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff);
  return (
    (e.request_kind === 'inference' || e.request_kind === 'compaction') &&
    (e.compaction_mode === undefined ||
      (e.request_kind === 'compaction' &&
        (e.compaction_mode === 'native' || e.compaction_mode === 'cpa'))) &&
    (e.client_transport === undefined ||
      e.client_transport === 'http' ||
      e.client_transport === 'sse' ||
      e.client_transport === 'websocket') &&
    (e.summary_model === undefined ||
      (e.compaction_mode === 'cpa' &&
        typeof e.summary_model === 'string' &&
        e.summary_model.trim() !== '' &&
        new TextEncoder().encode(e.summary_model).length <= 256 &&
        !/[\r\n]/.test(e.summary_model) &&
        !e.summary_model.includes(String.fromCharCode(0)))) &&
    count(e.planning_requests) &&
    count(e.inference_requests)
  );
}

export function matchesExecution(
  filter: ExecutionFilter,
  e: Execution | undefined,
  upstream: string | null
) {
  return Object.entries(filter).every(
    ([key, value]) =>
      (key === 'upstream_transport' ? upstream : e?.[key as keyof Execution]) === value
  );
}

export function transportLabel(value: string | undefined, t: TFunction) {
  switch (value) {
    case 'http': return t('usage_stats.request_events_transport_http');
    case 'sse': return 'HTTP / SSE';
    case 'websocket': return t('usage_stats.request_events_transport_websocket');
    case 'websocket_relay': return t('usage_stats.request_events_transport_websocket_relay');
    default: return '—';
  }
}

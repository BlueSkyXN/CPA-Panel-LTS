import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usageQueryApi } from '@/services/api/usageQuery';
import type { UsageQueryFilter, UsageQuerySession, UsageQuerySummary } from '@/types/usageQuery';
import { transportLabel, type ExecutionFilter } from '@/utils/usage/execution';
import { UPSTREAM_TRANSPORTS } from '@/utils/usage/requestSize';
import type { PriceProfileV3 } from '@/utils/usage/pricing';
import { buildQueryPriceRules } from '@/utils/usage/queryView';
import { localExecutionStats, remoteExecutionStats } from '@/utils/usage/executionStats';
import { describeFailureReason } from '@/utils/usage/failureReason';
import { eventCost, eventDuration } from './eventDisplay';
import styles from './ExecutionInsights.module.scss';

const fields = {
  request_kind: ['compaction', 'inference'],
  compaction_mode: ['cpa', 'native'],
  client_transport: ['http', 'sse', 'websocket'],
  upstream_transport: UPSTREAM_TRANSPORTS,
} as const;

type Props = {
  session: UsageQuerySession | null;
  range: { startMs: number; endMs: number } | null;
  filter: UsageQueryFilter | null;
  profile: PriceProfileV3;
  rows: Parameters<typeof localExecutionStats>[0];
};

type FilterProps = {
  value: ExecutionFilter;
  onChange: (value: ExecutionFilter) => void;
  supportsRelay: boolean;
};

export function ExecutionFilters({ value, onChange, supportsRelay }: FilterProps) {
  const { t } = useTranslation();
  const change = (key: keyof ExecutionFilter, raw: string) => {
    const next = { ...value };
    if (!raw) delete next[key];
    else if (key === 'planning_requests' || key === 'inference_requests') {
      if (!/^\d+$/.test(raw) || Number(raw) > 0xffffffff) return;
      next[key] = Number(raw);
    } else Object.assign(next, { [key]: raw });
    onChange(next);
  };
  return (
    <div className={styles.executionFilters}>
      <div className={styles.filters}>
        {(Object.keys(fields) as (keyof typeof fields)[]).map((field) => (
          <label key={field}>
            {t('execution.' + field)}
            <select
              className="input"
              data-execution-filter={field}
              value={value[field] ?? ''}
              onChange={(event) => change(field, event.target.value)}
            >
              <option value="">{t('execution.all')}</option>
              {fields[field].map((item) => item === 'websocket_relay' && !supportsRelay ? null : (
                <option key={item} value={item}>
                  {field.endsWith('transport') ? transportLabel(item, t) : t('execution.' + item)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {(['summary_model', 'planning_requests', 'inference_requests'] as const).map((field) => (
          <label key={field}>
            {t('execution.' + field)}
            <input
              className="input"
              data-execution-filter={field}
              value={value[field] ?? ''}
              inputMode={field === 'summary_model' ? 'text' : 'numeric'}
              placeholder={t('execution.exact')}
              onChange={(event) => change(field, event.target.value)}
            />
          </label>
        ))}
      </div>
      <p>{t('execution.scope')}</p>
    </div>
  );
}

export function ExecutionInsights({ session, range, filter, profile, rows }: Props) {
  const { t, i18n } = useTranslation();
  const rules = useMemo(
    () => (session ? buildQueryPriceRules(session.models, profile) : undefined),
    [session, profile]
  );
  const key =
    session && filter
      ? JSON.stringify({
          bound: session.bound,
          now_ms: session.now_ms,
          service_tier_version: session.service_tier_version,
          from_ms: range?.startMs,
          to_ms: range?.endMs,
          filter,
          rules,
        })
      : '';
  const [remote, setRemote] = useState<{ key: string; data?: UsageQuerySummary }>();
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void usageQueryApi
        .pricing(JSON.parse(key), controller.signal)
        .then((data) => {
          if (!controller.signal.aborted && data.bound === session?.bound) setRemote({ key, data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setRemote({ key });
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, session?.bound]);
  const stats = useMemo(() => {
    if (!session) return localExecutionStats(rows);
    if (remote?.key === key && remote.data) return remoteExecutionStats(remote.data, profile);
    return null;
  }, [session, remote, key, profile, rows]);
  const m = stats?.metrics;
  const nf = new Intl.NumberFormat(i18n.language);
  const ratio = (n: number, d: number) =>
    d > 0
      ? (n / d).toLocaleString(i18n.language, { style: 'percent', maximumFractionDigits: 2 })
      : '—';
  return (
    <section className={styles.insights} data-execution-insights>
      {stats && m ? (
        <div className={styles.summary} data-compaction-count={m.requests}>
          <strong>
            {t('execution.compaction')} {stats.classified ? nf.format(m.requests) : '—'}
          </strong>
          <span>{t('execution.coverage', { known: stats.classified, total: stats.total })}</span>
          {m.requests > 0 && (
            <>
              <span>
                {t('execution.share')} {ratio(m.requests, stats.total)}
              </span>
              <span>
                {t('execution.success')} {ratio(m.success, m.requests)}
              </span>
              <span>
                {t('execution.latency')}{' '}
                {m.latency_samples ? eventDuration(m.latency_ms / m.latency_samples) : '—'}
              </span>
              <span>
                Token {nf.format(m.tokens)} ({ratio(m.tokens, stats.totalTokens)})
              </span>
              <span>
                {t('execution.cost')}{' '}
                {stats.cost === null
                  ? t('execution.unpriced')
                  : eventCost(stats.cost, i18n.language, 2) +
                    (stats.totalCost ? ' (' + ratio(stats.cost, stats.totalCost) + ')' : '')}
              </span>
              <details>
                <summary>{t('execution.breakdown')}</summary>
                <div className={styles.summary}>
                  {(['input', 'output', 'reasoning', 'cache_read', 'cache_write'] as const).map(
                    (k) => (
                      <span key={k}>
                        {t('execution.' + k)} {nf.format(m[k])}
                      </span>
                    )
                  )}
                  {Object.entries(stats.failures).map(([reason, count]) => (
                    <span key={reason}>
                      {t('execution.failed')} · {describeFailureReason(reason, t).label} × {count}
                    </span>
                  ))}
                </div>
              </details>
            </>
          )}
        </div>
      ) : (
        key && (
          <span role="status">
            {t(remote?.key === key ? 'execution.error' : 'execution.loading')}
          </span>
        )
      )}
    </section>
  );
}

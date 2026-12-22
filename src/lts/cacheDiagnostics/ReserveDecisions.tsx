import { useTranslation } from 'react-i18next';
import type { CacheDecision } from '@/types/cacheDiagnostics';
import { isReserveDecision } from './cacheDiagnostics';
import styles from './CacheDiagnosticsDetails.module.scss';

// 判定按请求列出。未派发的候选也有判定，不能按 attempts 过滤或补造执行记录。
export function ReserveDecisions({ events }: { events: CacheDecision[] }) {
  const { t } = useTranslation();
  const decisions = events.filter(isReserveDecision);
  if (!decisions.length) return null;
  const key = 'codex_luna_reserve.diagnostics';
  const describe = (kind: string, value: string) =>
    t(`${key}.${kind}.${value}`, { defaultValue: value });

  return (
    <section className={styles.reserve} aria-label={t(`${key}.title`)}>
      <h4>{t(`${key}.title`)}</h4>
      <ol className={styles.events}>
        {decisions.map((event) => (
          <li key={event.sequence} data-reserve-result={event.result}>
            <div>
              <strong>{describe('result', event.result || 'inconclusive')}</strong>
              {event.reason && <> · {describe('reason', event.reason)}</>}
            </div>
            <div className={styles.reserveFacts}>
              {event.mode && <span>{describe('mode', event.mode)}</span>}
              {(event.source_model || event.target_model) && (
                <code>{event.source_model === event.target_model
                  ? event.target_model
                  : [event.source_model, event.target_model].filter(Boolean).join(' → ')}</code>
              )}
              {event.check_source && <span>{describe('source', event.check_source)}</span>}
              {event.duration_ms !== undefined && <span>{t(`${key}.elapsed`, { ms: event.duration_ms })}</span>}
              {event.http_status !== undefined && (
                <span>{t(`${key}.probe_status`, { status: event.http_status })}</span>
              )}
            </div>
            <div className={styles.reserveFacts}>
              {event.auth_index && <span>{t('cache_diagnostics.credential')} <code>{event.auth_index}</code></span>}
              {event.decision_id && <span>{t('cache_diagnostics.decision')} <code>{event.decision_id}</code></span>}
              {event.execution_id && <span>{t('cache_diagnostics.execution')} <code>{event.execution_id}</code></span>}
            </div>
          </li>
        ))}
      </ol>
      <small>{t(`${key}.hint`)}</small>
    </section>
  );
}

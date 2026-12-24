import { useTranslation } from 'react-i18next';
import type { CacheAttempt, CacheDecision, CacheTrace } from '@/types/cacheDiagnostics';
import { cacheAttemptFailed, cacheFieldSummary } from './cacheDiagnostics';
import { matchEvents } from './cacheEvidence';
import styles from './CacheAnalysisPage.module.scss';

function Decision({ event }: { event: CacheDecision }) {
  const { t } = useTranslation();
  const length = event.prefix_length;
  const total = event.input_length;
  const unit = event.prefix_unit;
  const label = event.layer === 'cache_key' && event.method !== 'native_api'
    ? t(`cache_analysis.key_${event.method}`, { defaultValue: event.method })
    : t(`cache_analysis.decision_${event.method}_${event.result}`, { defaultValue: `${event.method} · ${event.result}` });
  return (
    <li data-result={event.result}>
      <span>{label}</span>
      {event.reason && <small>{t(`cache_diagnostics.reason_${event.reason}`, { defaultValue: event.reason })}</small>}
      {event.resolution && <small>{t(`cache_analysis.resolution_${event.resolution}`, { defaultValue: event.resolution })}</small>}
      {event.examined !== undefined && <small>{t('cache_diagnostics.examined', { count: event.examined })}</small>}
      {event.result === 'no_candidate' && total && <small>{t('cache_analysis.canonical_length', { count: total })}</small>}
      {length !== undefined && length > 0 && <>
        <small>{total && total >= length
          ? t(event.reason === 'compaction' ? 'cache_analysis.match_overlap' : unit === 'strict_input_items'
            ? 'cache_analysis.match_items' : 'cache_analysis.match_turns', { length, total })
          : t(`cache_analysis.prefix_${unit}`, { count: length, defaultValue: String(length) })}
        </small>
        {total && total >= length ? <div aria-hidden="true" className={styles.shareBar}>
          <span style={{width: `${length / total * 100}%`}} />
        </div> : null}
      </>}
      {event.auth_index && <small>{t('cache_diagnostics.credential')} · <code>{event.auth_index}</code></small>}
      {event.object_hash && <small><code title={event.object_hash}>#{event.object_hash.slice(0, 10)}</code></small>}
    </li>
  );
}

export function CacheMatchFlow({ trace, send }: { trace: CacheTrace; send?: CacheAttempt }) {
  const { t } = useTranslation();
  const events = matchEvents(trace, send);
  const identity = trace.input_session?.digest;
  const controls = send?.request.cache_markers;
  const read = send?.cache_observation?.read;
  const failed = send && cacheAttemptFailed(send);
  return (
    <section className={styles.matchFlow} data-testid="cache-match-flow">
      <h3>{t('cache_analysis.match_flow')}{send && <small> · {t('cache_diagnostics.attempt', { number: send.number })}</small>}</h3>
      <ol className={styles.flowNodes}>
        <li>
          <h4>{t('cache_analysis.flow_input')}</h4>
          <strong>{trace.source_format || '—'}</strong>
          {identity && <small>{t('cache_analysis.kind_input_session')} <code title={identity}>#{identity.slice(0, 10)}</code></small>}
          {trace.input.cache_markers?.items.length ? <small>{t('cache_analysis.breakpoints', { count: trace.input.cache_markers.items.length })}</small> : null}
        </li>
        <li>
          <h4>{t('cache_analysis.flow_match')}</h4>
          {events.length ? <ol className={styles.matchEvents}>
            {events.map((event, index) => <Decision key={index} event={event} />)}
          </ol> : <small>{t('cache_diagnostics.no_decisions')}</small>}
        </li>
        <li>
          <h4>{t('cache_analysis.stage_outbound')}</h4>
          {send ? <>
            <strong>{send.plugin_id || send.provider}</strong>
            <small>{send.model}</small>
            {controls?.items.length ? <small>{t('cache_analysis.breakpoints', { count: controls.items.length })}</small> : null}
            {send.cache_references.map((item, i) => <small key={i}>
              {t(`cache_analysis.kind_${item.kind}`)} <code title={item.digest}>#{item.digest.slice(0, 10)}</code>
            </small>)}
          </> : <small>{t('cache_analysis.not_recorded')}</small>}
        </li>
        <li data-read={read?.state === 'present' && (read.value ?? 0) > 0}>
          <h4>{t('cache_analysis.stage_response')}</h4>
          {send && failed && <small className={styles.flowFailure}>{send.status ? `HTTP ${send.status}` : t('cache_analysis.attempt_failed')}</small>}
          <strong>{!send ? t('cache_analysis.not_recorded') : read?.state === 'present' ? t(read.value === 0 ? 'cache_analysis.read_zero' : 'cache_analysis.read_positive') : t('cache_analysis.read_unknown')}</strong>
          {send && <small>{t('cache_analysis.execution_summary', {
            read: cacheFieldSummary(t, read), write: cacheFieldSummary(t, send.cache_observation?.write),
          })}</small>}
          {send?.diagnostic_returned && send.diagnostic && <small>{t(`cache_diagnostics.diagnostic_${send.diagnostic.type}`, {defaultValue: send.diagnostic.type})}</small>}
        </li>
      </ol>
      <p className={styles.note}>{t('cache_analysis.flow_hint')}</p>
    </section>
  );
}

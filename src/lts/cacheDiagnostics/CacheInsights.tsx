import { useTranslation } from 'react-i18next';
import type { CacheAttempt, CachePayload, CacheTrace, CacheTraceRow } from '@/types/cacheDiagnostics';
import type { CacheUsageRow } from './cacheNavigation';
import { cacheFieldSummary } from './cacheDiagnostics';
import { cacheMeasures, compareSections, markerChanges, routeChanges } from './cacheEvidence';
import styles from './CacheAnalysisPage.module.scss';

const protocols: Record<string, string> = {
  messages: 'Messages', chat_completions: 'Chat Completions', responses: 'Responses',
  qoder_cosy: 'Qoder COSY', generate_content: 'GenerateContent', interactions: 'Interactions',
};

function MarkerPosition({ path }: { path: string }) {
  const { t } = useTranslation();
  const location = /^(\w+)\[(\d+)\](?:\.(?:content|output)\[(\d+)\])?/.exec(path);
  const section = location?.[1];
  const kind = section === 'tools' ? 'tools' : section === 'messages' ? 'messages'
    : section === 'input' || section === 'contents' ? 'input' : 'system';
  return (
    <span>
      {location ? t(`cache_analysis.position_${kind}`, { index: Number(location[2]) + 1 }) : t('cache_analysis.position_request')}
      {location?.[3] && <> · {t('cache_analysis.position_block', { index: Number(location[3]) + 1 })}</>}
      <code className={styles.markerPath}>{path}</code>
    </span>
  );
}

export function CachePolicy({ inbound, send }: { inbound: CachePayload; send: CacheAttempt }) {
  const { t } = useTranslation();
  const marks = markerChanges(inbound, send);
  const fields = send.request.fields;
  const controls = ['prompt_cache_options.mode', 'prompt_cache_options.ttl', 'prompt_cache_retention']
    .filter((key) => send.request.known && fields[key]?.value);
  const identifiers = send.cache_references.filter((item) => item.kind === 'pck' || item.kind === 'named_cache');
  const count = send.request.cache_markers?.items.length;
  return (
    <section className={styles.policy} data-testid="cache-policy">
      <h4>{t('cache_analysis.policy')} <span>{[send.plugin_id || send.provider, protocols[send.protocol ?? ''], send.model].filter(Boolean).join(' · ')}</span></h4>
      {identifiers.map((item) => <p key={item.kind + item.digest}>
        {t(`cache_analysis.kind_${item.kind}`)} <code>#{item.digest.slice(0, 8)}</code> · {t(`cache_analysis.method_${item.method}`)}
      </p>)}
      {controls.map((key) => <p key={key}><code>{key}</code> · {fields[key].value}</p>)}
      {marks && marks.rows.length > 0 && (
        <ul className={styles.markerList}>
          {marks.rows.map(({ marker, source }) => (
            <li key={marker.path}>
              <MarkerPosition path={marker.path} />
              <span>{marker.mode === 'ephemeral' ? t('cache_analysis.ephemeral') : marker.mode}
                {marker.ttl || marker.mode === 'ephemeral' ? <small className={styles.markerPath}>
                  {marker.ttl === 'other' ? t('cache_analysis.ttl_unknown') : marker.ttl || t('cache_analysis.ttl_default')}
                </small> : null}
              </span>
              <span>{t(`cache_analysis.marker_${source}`)}</span>
            </li>
          ))}
        </ul>
      )}
      {marks?.truncated && <p className={styles.note}>{t('cache_analysis.markers_partial')}</p>}
      {count === 0 && !marks?.truncated && !controls.length && !identifiers.length && (
        <p>{t('cache_analysis.no_markers')}</p>
      )}
      {!marks && (send.cache_control ? <p>{t('cache_analysis.breakpoints', { count: send.cache_control.breakpoints })}</p>
        : <p>{t('cache_analysis.markers_unknown')}</p>)}
      {count !== undefined && count > 0 && <p className={styles.note}>{t('cache_analysis.marker_hint')}</p>}
    </section>
  );
}

export function CacheInsights({ trace, send, selected, usage }: {
  trace?: CacheTrace;
  send?: CacheAttempt;
  selected?: CacheTraceRow | null;
  usage?: CacheUsageRow | null;
}) {
  const { t, i18n } = useTranslation();
  const number = (n?: number) => n?.toLocaleString(i18n.language) ?? '—';
  const linked = !!usage?.request_id && usage.request_id === send?.execution_id;
  const multiple = send && (trace?.attempts.filter((a) => a.execution_id === send.execution_id).length ?? 0) > 1;
  const fromUsage = !!usage && (!send ? !selected?.available : linked && (!send.cache_observation ||
    (!multiple && send.input_tokens === undefined && usage.cache_observation?.read.state === 'present')));
  const source = fromUsage ? usage : send ?? selected ?? undefined;
  const obs = source?.cache_observation;
  const { input, rate, remaining } = cacheMeasures(source);
  const percent = rate === null ? '—' : rate.toLocaleString(i18n.language, { style: 'percent', maximumFractionDigits: 2 });
  const field = (key: 'read' | 'write') => {
    const historical = key === 'read' ? usage?.cache_read_tokens : usage?.cache_write_tokens;
    if (fromUsage && !obs && historical !== undefined && historical > 0) {
      return t('cache_analysis.historical_value', { value: number(historical) });
    }
    return cacheFieldSummary(t, obs?.[key]);
  };
  const showAggregate = usage && linked && !fromUsage && (multiple ||
    usage.input_tokens !== input || usage.cache_observation?.read.value !== obs?.read.value ||
    usage.cache_observation?.write.value !== obs?.write.value);
  return (
    <div data-testid="cache-analysis-observed-result">
      <div className={styles.metricHeader}>
        <span>{t('cache_analysis.read_share')}</span>
        <strong>{percent}</strong>
        <small>{fromUsage ? t('cache_analysis.usage_source') : send && obs ? t('cache_analysis.send_source', { number: send.number }) : t('cache_analysis.trace_source')}</small>
      </div>
      {rate !== null && <div className={styles.shareBar} aria-hidden="true"><span style={{ width: `${rate * 100}%` }} /></div>}
      <dl className={styles.cacheMetrics}>
        <div><dt>{t('usage_stats.request_events_total_input_tokens')}</dt><dd>{number(input)}</dd></div>
        <div><dt>{t('cache_diagnostics.read')}</dt><dd>{field('read')}</dd></div>
        <div title={t('usage_stats.request_events_non_cache_read_input_tokens_hint')}><dt>{t('cache_analysis.remaining_input')}</dt><dd>{number(remaining)}</dd></div>
        <div><dt>{t('cache_diagnostics.write')}</dt><dd>{field('write')}</dd></div>
      </dl>
      {!obs && !fromUsage && <p className={styles.note}>{t('cache_analysis.summary_not_observed')}</p>}
      {input !== undefined && obs?.read.value !== undefined && obs.read.value > input && (
        <p className={styles.alert}>{t('cache_analysis.invalid_ratio', { read: obs.read.value, input })}</p>
      )}
      {showAggregate && <p className={styles.note}>{t('cache_analysis.usage_source')} · {t('usage_stats.request_events_total_input_tokens')} {number(usage.input_tokens)} · {t('cache_analysis.execution_summary', {
        read: cacheFieldSummary(t, usage.cache_observation?.read), write: cacheFieldSummary(t, usage.cache_observation?.write),
      })}</p>}
      {send && trace ? <CachePolicy inbound={trace.input} send={send} /> : fromUsage && (
        <p className={styles.note}>{t('cache_analysis.usage_only')}</p>
      )}
    </div>
  );
}

export function CacheComparison({ before, after, previous, current }: {
  before: CacheTrace;
  after: CacheTrace;
  previous?: CacheAttempt;
  current?: CacheAttempt;
}) {
  const { t, i18n } = useTranslation();
  const priorRead = previous?.cache_observation?.read.value;
  const nextRead = current?.cache_observation?.read.value;
  const outgoing = previous && current && previous.request.sections && current.request.sections;
  const sections = outgoing ? compareSections(previous.request, current.request) : compareSections(before.input, after.input);
  const changes = previous && current ? routeChanges(previous, current) : [];
  if (!sections.length && !changes.length && (priorRead === undefined || nextRead === undefined)) return null;
  return (
    <div className={styles.comparisonSummary} data-testid="cache-comparison">
      {priorRead !== undefined && nextRead !== undefined && <p>{t('cache_analysis.compare_reads', {
        before: priorRead.toLocaleString(i18n.language), after: nextRead.toLocaleString(i18n.language),
      })}</p>}
      {changes.length > 0 && <p>{t('cache_analysis.route_changed', {
        fields: changes.map((field) => t(`cache_analysis.change_${field}`)).join(' · '),
      })}</p>}
      {sections.length > 0 && <>
        <strong>{t(outgoing ? 'cache_analysis.outbound_segments' : 'cache_analysis.inbound_segments')}</strong>
        <ul className={styles.markerList}>
          {sections.map(({ key, from, to, prefix, kind }) => (
            <li key={key}>
              <code>{key}</code><span>{from} → {to}
                {Math.max(from, to) > 0 && <span className={styles.prefixBar} aria-hidden="true">
                  <span style={{width: `${100 * prefix / Math.max(from, to)}%`}} />
                </span>}
              </span>
              <span>{t(`cache_analysis.section_${kind}`, { prefix, position: prefix + 1, delta: Math.abs(to - from) })}</span>
            </li>
          ))}
        </ul>
        <p className={styles.note}>{t('cache_analysis.compare_hint')}</p>
      </>}
    </div>
  );
}

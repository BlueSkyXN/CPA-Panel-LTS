import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { captureCacheDiagnosticsClient } from '@/services/api/cacheDiagnostics';
import type { CacheInventoryPage, CacheTraceRow, InventoryKind } from '@/types/cacheDiagnostics';
import { cacheFieldSummary, readRate, shortCredentialLabel } from './cacheDiagnostics';
import { cacheTraceRowKey } from './cacheNavigation';
import styles from './CacheAnalysisPage.module.scss';

const kinds: InventoryKind[] = ['session_binding', 'lcp', 'oauth_binding', 'oauth_trajectory'];

function ShortHash({ digest }: { digest: string }) {
  return <code title={digest}>#{digest.slice(0, 10)}</code>;
}

export function CacheInventory({ instance, revision }: { instance: string; revision: number }) {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState<InventoryKind>('session_binding');
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const key = JSON.stringify([instance, revision, reload, kind, offset]);
  const [result, setResult] = useState<{ key: string; page?: CacheInventoryPage; error?: string }>();
  useEffect(() => {
    const client = captureCacheDiagnosticsClient();
    const controller = new AbortController();
    const current = () => client.isCurrent() && !controller.signal.aborted;
    void client.inventory(instance, kind, offset, controller.signal).then((page) => {
      if (current() && page) setResult({ key, page });
    }).catch((error: unknown) => {
      if (current()) setResult({ key, error: error && typeof error === 'object' && 'status' in error && error.status === 409
        ? 'instance_changed' : 'request_failed' });
    });
    return () => controller.abort();
  }, [instance, kind, offset, key]);
  const active = result?.key === key ? result : undefined;
  const page = active?.page;
  const date = (value: string) => new Date(value).toLocaleString(i18n.language);
  return (
    <section className={styles.inventory} data-testid="cache-inventory">
      <p className={styles.note}>{t('cache_analysis.inventory_hint')}</p>
      <div className={styles.focusFilters}>
        {kinds.map((item) => <Button type="button" size="sm" key={item} aria-pressed={kind === item}
          variant={kind === item ? 'primary' : 'secondary'} onClick={() => { setKind(item); setOffset(0); }}>
          {t(`cache_analysis.inventory_${item}`)}
        </Button>)}
        <Button type="button" size="sm" variant="secondary" onClick={() => { setOffset(0); setReload(reload + 1); }}>
          {t('common.refresh')}
        </Button>
      </div>
      {!active && <p role="status">{t('common.loading')}</p>}
      {active?.error && <p role="alert">{t(`cache_analysis.${active.error}`)}</p>}
      {page?.status === 'unsupported' && <p role="status">{t('cache_analysis.index_unsupported')}</p>}
      {page?.status === 'available' && <>
        <p role="status">{t('cache_analysis.inventory_size', { total: page.total, at: date(page.at) })}</p>
        {!page.rows.length ? <p>{t(page.total ? 'cache_analysis.page_changed' : 'cache_analysis.index_empty')}</p> : (
          <div className={styles.tableScroll} tabIndex={0} role="region" aria-label={t(`cache_analysis.inventory_${kind}`)}>
            <table className={styles.records}>
              <thead><tr>
                <th>{t('cache_diagnostics.object')}</th><th>{t('cache_analysis.route')}</th>
                <th>{t('cache_analysis.prefix')}</th><th>{t('cache_analysis.local_expiry')}</th>
              </tr></thead>
              <tbody>{page.rows.map((row, i) => (
                <tr key={row.object_hash + i}>
                  <td data-label={t('cache_diagnostics.object')}><ShortHash digest={row.object_hash} />
                    {row.namespace_hash && <small>{t('cache_analysis.namespace')} <ShortHash digest={row.namespace_hash} /></small>}
                    {row.group_hash && <small>{t('cache_analysis.kind_cache_group')} <ShortHash digest={row.group_hash} /></small>}
                  </td>
                  <td data-label={t('cache_analysis.route')}>{[row.provider, row.model].filter(Boolean).join(' · ') || '—'}
                    {row.auth_index && <small>{t('cache_diagnostics.credential')} · <code>{row.auth_index}</code></small>}
                  </td>
                  <td data-label={t('cache_analysis.prefix')}>{row.prefix_length !== undefined
                    ? t(kind === 'lcp' ? 'cache_analysis.canonical_length' : 'cache_analysis.strict_length', { count: row.prefix_length }) : '—'}</td>
                  <td data-label={t('cache_analysis.local_expiry')}><span data-expired={row.expired}>{row.expired ? t('cache_diagnostics.expired') : t('cache_analysis.unexpired')}</span>
                    <small>{date(row.expires_at)}</small>
                    {row.last_activity && <small>{t('cache_analysis.last_active', { at: date(row.last_activity) })}</small>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {(offset > 0 || page.total > page.limit) && <div className={styles.focusFilters}>
          <Button type="button" size="sm" variant="secondary" disabled={!offset}
            onClick={() => setOffset(Math.max(0, offset - page.limit))}>{t('cache_analysis.prev_page')}</Button>
          {page.rows.length > 0 && <small>{offset + 1}–{offset + page.rows.length} / {page.total}</small>}
          <Button type="button" size="sm" variant="secondary" disabled={offset + page.limit >= page.total}
            onClick={() => setOffset(offset + page.limit)}>{t('cache_analysis.next_page')}</Button>
        </div>}
      </>}
    </section>
  );
}

export function CacheRecords({ rows, onSelect }: { rows: CacheTraceRow[]; onSelect: (row: CacheTraceRow) => void }) {
  const { t, i18n } = useTranslation();
  return (
    <div className={styles.tableScroll} role="region" aria-label={t('cache_analysis.record_list')} tabIndex={0}>
      <table className={styles.records} data-testid="cache-records">
        <thead><tr>
          <th>{t('cache_analysis.request_time')}</th><th>{t('cache_analysis.route')}</th>
          <th>{t('cache_analysis.reference')}</th><th>{t('usage_stats.request_events_total_input_tokens')}</th>
          <th>{t('cache_diagnostics.read')}</th><th>{t('cache_diagnostics.write')}</th>
          <th>{t('cache_analysis.read_share')}</th><th>{t('cache_analysis.match_flow')}</th>
        </tr></thead>
        <tbody>{rows.map((row) => {
          const rate = readRate(row.input_tokens, row.cache_observation?.read);
          const refs = row.cache_route?.references ?? [];
          const time = new Date(row.at).toLocaleTimeString(i18n.language, { hourCycle: 'h23' });
          const id = (row.request_id || row.diagnostics_id)?.slice(-6);
          return (
            <tr key={cacheTraceRowKey(row)}>
              <td data-label={t('cache_analysis.request_time')}><time dateTime={row.at} title={new Date(row.at).toLocaleString(i18n.language)}>{time}</time>
                <small>#{id} · {t('cache_analysis.attempt_count', { count: row.attempt_count ?? row.cache_route?.attempt_count ?? 0 })}</small>
              </td>
              <td data-label={t('cache_analysis.route')}>{row.model}<small>{[row.plugin_id || row.provider, row.auth_index && shortCredentialLabel(row.auth_index)].filter(Boolean).join(' · ')}</small></td>
              <td data-label={t('cache_analysis.reference')}>{refs.length ? refs.map((ref, i) => <small key={i}>{t(`cache_analysis.kind_${ref.kind}`)} <ShortHash digest={ref.digest} /></small>) : '—'}</td>
              <td data-label={t('usage_stats.request_events_total_input_tokens')}>{row.input_tokens?.toLocaleString(i18n.language) ?? '—'}</td>
              <td data-label={t('cache_diagnostics.read')}>{cacheFieldSummary(t, row.cache_observation?.read)}</td>
              <td data-label={t('cache_diagnostics.write')}>{cacheFieldSummary(t, row.cache_observation?.write)}</td>
              <td data-label={t('cache_analysis.read_share')}>{rate === null ? '—' : <>{rate.toLocaleString(i18n.language, { style: 'percent', maximumFractionDigits: 2 })}
                <div className={styles.shareBar} aria-hidden="true"><span style={{ width: `${rate * 100}%` }} /></div></>}</td>
              <td data-label={t('cache_analysis.match_flow')}><Button type="button" size="sm" variant="secondary" aria-label={`${t('cache_analysis.match_flow')} · ${time} #${id}`}
                onClick={() => onSelect(row)}>{t('cache_analysis.inspect')}</Button></td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

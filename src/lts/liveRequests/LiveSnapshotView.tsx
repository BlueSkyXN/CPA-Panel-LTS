import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';
import type { LiveRequest, LiveSnapshot } from '@/services/api/liveRequests';
import { formatDurationMs } from '@/utils/usage/latency';
import { observation, observationSeconds } from './monitor';
import styles from './LiveRequestsPage.module.scss';

const metrics = ['total', 'queued', 'streaming', 'retrying', 'active_accounts'] as const;
const columns = ['route', 'stage', 'account', 'output'] as const;
type Identity = Pick<LiveRequest, 'auth_index' | 'account_ref' | 'provider'>;

function Account({ row }: { row: Identity }) {
  const { t } = useTranslation();
  const ref = row.auth_index || row.account_ref?.slice(0, 12);
  return (
    <span className={styles.identity}>
      <span>{row.provider || t('live_requests.unknown')}</span>
      <code title={row.account_ref}>{ref || '—'}</code>
    </span>
  );
}

function RequestRow({ row }: { row: LiveRequest }) {
  const { t, i18n } = useTranslation();
  const warning = observation(row);
  return (
    <TableRow
      data-testid="live-request"
      data-id={row.id}
      data-stage={row.stage}
      data-bytes={row.bytes}
      data-attempts={row.attempts}
    >
      <TableCell data-label={t('live_requests.columns.route')}>
        <strong>{row.model || t('live_requests.unknown')}</strong>
        {row.upstream_model && row.upstream_model !== row.model && (
          <span>→ {row.upstream_model}</span>
        )}
        <span className={styles.note}>
          {t(`live_requests.operation.${row.operation}`)} ·{' '}
          <code title={row.id}>{row.id.slice(0, 8)}</code>
        </span>
        {row.diagnostics_id && (
          <Link
            to={`/analytics/cache?diagnostics=${row.diagnostics_id}`}
            aria-label={`${t('live_requests.diagnostics')} · ${row.model || t('live_requests.unknown')} · ${row.id.slice(0, 8)}`}
          >
            {t('live_requests.diagnostics')}
          </Link>
        )}
      </TableCell>
      <TableCell data-label={t('live_requests.columns.stage')}>
        <span className={styles.stage}>{t(`live_requests.stage.${row.stage}`)}</span>
        <strong>{formatDurationMs(row.elapsed_ms)}</strong>
        <time
          className={styles.note}
          dateTime={row.started_at}
          title={new Date(row.started_at).toLocaleString(i18n.language)}
        >
          {t('live_requests.start')} {new Date(row.started_at).toLocaleTimeString(i18n.language)}
        </time>
        {warning && (
          <span className={styles.warning}>{t(`live_requests.observation.${warning}`)}</span>
        )}
      </TableCell>
      <TableCell data-label={t('live_requests.columns.account')}>
        {row.account_ref ? (
          <Account row={row} />
        ) : (
          <span className={styles.note}>{t('live_requests.unassigned')}</span>
        )}
        <span>
          {t('live_requests.attempts')} {row.attempts}
        </span>
        {row.account_changed && (
          <span className={styles.change}>{t('live_requests.account_changed')}</span>
        )}
        {row.model_fallback && (
          <span className={styles.change}>{t('live_requests.model_fallback')}</span>
        )}
        {row.model_changed && !row.model_fallback && (
          <span className={styles.change}>{t('live_requests.model_changed')}</span>
        )}
      </TableCell>
      <TableCell data-label={t('live_requests.columns.output')}>
        {row.ttft_ms !== undefined && (
          <span title={t('live_requests.reasoning')}>TTFT {formatDurationMs(row.ttft_ms)}</span>
        )}
        {row.ttfa_ms !== undefined && (
          <span title={t('live_requests.answer')}>TTFA {formatDurationMs(row.ttfa_ms)}</span>
        )}
        {row.operation === 'stream' ? (
          <>
            <strong>{row.bytes.toLocaleString(i18n.language)} B</strong>
            <span>
              {t('live_requests.first_byte')}{' '}
              {formatDurationMs(row.first_byte_ms, { invalidText: '—' })}
            </span>
            <span>
              {t('live_requests.last_activity')}{' '}
              {formatDurationMs(row.last_activity_ms, { invalidText: '—' })}
            </span>
          </>
        ) : row.ttft_ms === undefined && row.ttfa_ms === undefined ? (
          '—'
        ) : null}
      </TableCell>
    </TableRow>
  );
}

export const LiveSnapshotView = memo(function LiveSnapshotView({
  snapshot,
}: {
  snapshot: LiveSnapshot;
}) {
  const { t } = useTranslation();
  return (
    <>
      <dl
        data-testid="live-summary"
        className={styles.summary}
        data-total={snapshot.total}
        data-queued={snapshot.queued}
        data-streaming={snapshot.streaming}
        data-retrying={snapshot.retrying}
        data-active-accounts={snapshot.active_accounts}
      >
        {metrics.map((metric) => (
          <div key={metric}>
            <dt>{t(`live_requests.metrics.${metric}`)}</dt>
            <dd>{snapshot[metric]}</dd>
          </div>
        ))}
      </dl>
      {snapshot.partial && (
        <p data-testid="live-partial" className={styles.warning}>
          {t('live_requests.partial', {
            rows: snapshot.requests.length,
            total: snapshot.total,
            accounts: snapshot.accounts.length,
            active: snapshot.active_accounts,
          })}
        </p>
      )}
      {snapshot.total === 0 ? (
        <p data-testid="live-empty" className={styles.empty}>
          {t('live_requests.empty')}
        </p>
      ) : (
        <div className={styles.content}>
          <section className={styles.requests} data-testid="live-list">
            <h2>{t('live_requests.requests')}</h2>
            {snapshot.requests.some(observation) && (
              <p className={styles.note}>
                {t('live_requests.observation.hint', { seconds: observationSeconds })}
              </p>
            )}
            <Table className={styles.table} aria-label={t('live_requests.requests')}>
              <TableHeader>
                <TableRow>
                  {columns.map((column) => (
                    <TableHead key={column}>{t(`live_requests.columns.${column}`)}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {snapshot.requests.map((row) => (
                  <RequestRow key={row.id} row={row} />
                ))}
              </TableBody>
            </Table>
          </section>
          <section className={styles.accounts} data-testid="live-accounts">
            <h2>{t('live_requests.concurrency')}</h2>
            <p className={styles.note}>{t('live_requests.concurrency_hint')}</p>
            {!snapshot.accounts.length ? (
              <p className={styles.note}>{t('live_requests.no_accounts')}</p>
            ) : (
              <ul>
                {snapshot.accounts.map((account) => (
                  <li
                    key={account.account_ref}
                    data-testid="live-account"
                    data-active={account.active}
                  >
                    <Account row={account} />
                    <strong>{account.active}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </>
  );
});

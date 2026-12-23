import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/Table';
import type { ResourceReport } from '@/services/api/resourceDiagnostics';
import styles from './ResourceDiagnosticsPage.module.scss';

type Account = ResourceReport['accounts'][number];
const metrics = [
  'registered',
  'authorized',
  'eligible',
  'cooling',
  'disabled',
  'reauth_required',
  'unknown',
] as const;
const reasons = [
  'access_denied',
  'model_policy',
  'disabled',
  'cooldown',
  'unavailable',
  'unsupported_protocol',
  'unregistered',
];
const warnings = [
  'dynamic_scheduler',
  'partial',
  'protocol_unknown',
  'auto_unresolved',
  'no_route',
  'flow_unavailable',
];
const prefix = 'resource_diagnostics.view';

function LocalTime({ value }: { value: string }) {
  const { i18n } = useTranslation();
  return <time dateTime={value}>{new Date(value).toLocaleString(i18n.language)}</time>;
}

function Flow({
  flow,
  stage,
}: {
  flow: ResourceReport['request_flow'];
  stage: 'request' | 'attempt';
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const status = !flow
    ? 'unavailable'
    : !flow.enabled
      ? 'disabled'
      : !flow.complete
        ? 'incomplete'
        : flow.can_start
          ? 'ready'
          : 'blocked';
  return (
    <div className={styles.flow}>
      <strong>{t(stage)}</strong>
      <span data-tone={status === 'blocked' ? 'warn' : undefined}>{t(`flow.${status}`)}</span>
      {flow?.enabled && flow.matches.length > 0 && (
        <span>
          {t('matches')} <code>{flow.matches.join(', ')}</code>
        </span>
      )}
      {flow?.enabled && flow.blocking.length > 0 && (
        <span data-tone="warn">
          {t('blocking')} <code>{flow.blocking.join(', ')}</code>
        </span>
      )}
    </div>
  );
}

function Eligibility({
  row,
  scoped,
}: {
  row: Pick<Account, 'authorized' | 'eligible' | 'reason'>;
  scoped: boolean;
}) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const reason = reasons.includes(row.reason) ? row.reason : 'unknown';
  // 未检查的候选仍可能获准，只有明确的拒绝原因才能判定未授权。
  const denied = reason === 'access_denied' || reason === 'model_policy';
  return (
    <>
      {scoped && (row.authorized || denied) && (
        <span>{t(row.authorized ? 'granted' : 'denied')}</span>
      )}
      <span className={styles.badge} data-tone={row.eligible ? 'good' : 'warn'}>
        {row.eligible ? t('eligible') : t(`reason.${reason}`)}
      </span>
    </>
  );
}

function AccountRow({ account, scoped }: { account: Account; scoped: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  return (
    <li className={styles.account}>
      <div className={styles.line}>
        <strong>{account.provider}</strong>
        <span>{account.auth_kind}</span>
        <code title={account.ref}>{account.auth_index || account.ref}</code>
        <Eligibility row={account} scoped={scoped && !account.modelCounts} />
        {account.modelCounts && (
          <span className={styles.counts}>
            <span>
              {t('registered_models')} {account.modelCounts.registered}
            </span>
            {account.modelCounts.registered > 0 && (
              <>
                {scoped && (
                  <span>
                    {t('authorized_models')} {account.modelCounts.authorized}
                  </span>
                )}
                <span>
                  {t('eligible_models')} {account.modelCounts.eligible}
                </span>
              </>
            )}
          </span>
        )}
        {account.reauth_required && <strong data-tone="warn">{t('reauth_hint')}</strong>}
        {account.next_retry_at && (
          <span>
            {t('next_retry_at')} <LocalTime value={account.next_retry_at} />
          </span>
        )}
      </div>
      {!account.modelCounts && account.targets.length === 0 && (
        <p className={styles.note}>{t('no_targets')}</p>
      )}
      {account.targets.map((target) => (
        <div key={target.model} className={styles.target}>
          <div className={styles.line}>
            <span>{t('target')}</span>
            <strong>{target.model}</strong>
            <Eligibility row={target} scoped={scoped} />
          </div>
          <Flow flow={target.flow} stage="attempt" />
        </div>
      ))}
    </li>
  );
}

type Props = {
  headingRef?: React.Ref<HTMLHeadingElement>;
  report: ResourceReport;
  detail: boolean;
  scoped: boolean;
  onInspect: (model: string) => void;
  onPage: (offset: number) => void;
};

export function ResourceReportView({ report, detail, scoped, onInspect, onPage, headingRef }: Props) {
  const { t } = useTranslation(undefined, { keyPrefix: prefix });
  const { offset, limit, total } = report;
  const notices = new Set(
    report.warnings.map((code) => (warnings.includes(code) ? code : 'unknown'))
  );
  if (report.partial) notices.add('partial');
  const incompleteEmpty = notices.has('partial') && total === 0;
  if (incompleteEmpty) notices.delete('no_route');
  const columns = metrics.filter((metric) => scoped || metric !== 'authorized');
  const showAccounts = detail || report.accountView;
  const rows = showAccounts ? report.accounts.length : report.models.length;
  return (
    <section className={styles.results} data-testid="resource-results">
      <div className={styles.line}>
        <h2 ref={headingRef} tabIndex={-1}>
          {t(report.accountView ? 'account_list' : detail ? 'accounts' : 'models')}
          {!incompleteEmpty && ` · ${total}`}
        </h2>
        <span>
          {t('sampled_at')} <LocalTime value={report.sampled_at} />
        </span>
      </div>
      {notices.size > 0 && (
        <div className={styles.notices} role="status">
          {Array.from(notices, (code) => (
            <span key={code}>{t(`warning.${code}`)}</span>
          ))}
        </div>
      )}
      {!incompleteEmpty && report.models.length > 0 && (
        <Table className={styles.models} aria-label={t('models')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('model')}</TableHead>
              {columns.map((field) => (
                <TableHead key={field} alignRight>
                  {t(field)}
                </TableHead>
              ))}
              <TableHead>{t('next_retry_at')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.models.map((row) => (
              <TableRow key={row.model}>
                <TableCell>
                  {detail ? (
                    <strong>{row.model || t('unresolved')}</strong>
                  ) : (
                    <button
                      type="button"
                      className={styles.inspect}
                      onClick={() => onInspect(row.model)}
                    >
                      {row.model}
                    </button>
                  )}
                </TableCell>
                {columns.map((field) => (
                  <TableCell key={field} alignRight data-label={t(field)}>
                    <span
                      data-tone={
                        row[field] === 0
                          ? undefined
                          : field === 'eligible'
                            ? 'good'
                            : field === 'reauth_required' || field === 'cooling'
                              ? 'warn'
                              : undefined
                      }
                    >
                      {row[field]}
                    </span>
                  </TableCell>
                ))}
                <TableCell data-label={t('next_retry_at')}>
                  {row.next_retry_at ? <LocalTime value={row.next_retry_at} /> : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {detail && <Flow flow={report.request_flow} stage="request" />}
      {showAccounts && (
        <ul className={styles.accounts} data-inventory={report.accountView}>
          {report.accounts.map((account) => (
            <AccountRow key={account.ref} account={account} scoped={scoped} />
          ))}
        </ul>
      )}
      {!rows && (offset > 0 || !notices.has('partial')) && (
        <p role="status">
          {t(
            offset
              ? 'empty_page'
              : report.accountView
                ? 'empty_accounts'
                : detail
                  ? 'no_accounts'
                  : 'no_models'
          )}
        </p>
      )}
      {(offset > 0 || total > limit) && (
        <div className={styles.pager}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!offset}
            onClick={() => onPage(Math.max(0, offset - limit))}
          >
            {t('previous')}
          </Button>
          {rows > 0 && (
            <span>
              {offset + 1}–{offset + rows} / {total}
            </span>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={offset + limit >= total}
            onClick={() => onPage(offset + limit)}
          >
            {t('next')}
          </Button>
        </div>
      )}
    </section>
  );
}

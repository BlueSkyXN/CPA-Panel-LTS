import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { AnalyticsLayout, AnalyticsPageHeader } from '@/pages/AnalyticsLayout';
import analyticsStyles from '@/pages/AnalyticsPage.module.scss';
import { ltsExtensionClient } from '@/services/api/client';
import {
  InvalidResourceReport,
  queryResourceDiagnostics,
  resourceProtocols,
  type ResourceQuery,
  type ResourceReport,
} from '@/services/api/resourceDiagnostics';
import { useAuthStore } from '@/stores/useAuthStore';
import { isRecord } from '@/utils/helpers';
import { ResourceAccessEditor } from './ResourceAccessEditor';
import { ResourceReportView } from './ResourceReportView';
import styles from './ResourceDiagnosticsPage.module.scss';

const initialQuery: ResourceQuery = { key_ref: '', model: '', protocol: 'any', offset: 0 };

function errorKey(error: unknown) {
  if (error instanceof InvalidResourceReport) return 'invalid_report';
  if (isRecord(error)) {
    if ([404, 405, 501].includes(Number(error.status))) return 'unsupported';
    if (error.apiCode === 'invalid_key_ref') return 'invalid_key';
    if (error.status === 400) return 'invalid_query';
  }
  return 'failed';
}

type Result = {
  query: ResourceQuery;
  report?: ResourceReport;
  error?: ReturnType<typeof errorKey>;
};
type Catalog = Pick<ResourceReport, 'keys'> & { models: string[] };

export default function ResourceDiagnosticsPage() {
  const generation = useAuthStore(() => ltsExtensionClient.getConnectionGeneration());
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  return (
    <AnalyticsLayout>
      <Workspace key={generation} generation={generation} connected={connected} />
    </AnalyticsLayout>
  );
}

function Workspace({ generation, connected }: { generation: number; connected: boolean }) {
  const { t } = useTranslation(undefined, { keyPrefix: 'resource_diagnostics.view' });
  const { t: shared } = useTranslation();
  const active = usePageTransitionLayer()?.isCurrentLayer ?? true;
  const [tab, setTab] = useState<'initial' | 'access' | 'diagnostics'>('initial');
  const editing = tab === 'access';
  const [draft, setDraft] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [result, setResult] = useState<Result>();
  const focusRequest = useRef<ResourceQuery | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const errorMessage = useRef<HTMLDivElement>(null);
  const invalidateDiagnostics = useCallback(() => {
    // 即使旧请求仍在进行，也要用新的查询标识隔离保存或重新加载之前的结果。
    setQuery((last) => ({ ...last }));
  }, []);
  const [catalog, setCatalog] = useState<Catalog>();
  const [inventoryOffset, setInventoryOffset] = useState(0);
  const accountView = query.view === 'accounts';
  const current = result?.query === query ? result : undefined;
  const changed =
    draft.key_ref !== query.key_ref ||
    draft.protocol !== query.protocol ||
    draft.model.trim() !== query.model;
  const ready = connected && active && !editing;
  const loading = ready && !current;

  useEffect(() => {
    if (!loading || !ltsExtensionClient.isCurrentConnection(generation)) return;
    const controller = new AbortController();
    void queryResourceDiagnostics(query, controller.signal)
      .then((report) => {
        if (!report || controller.signal.aborted) return;
        setResult({ query, report });
        setCatalog((previous) => ({
          keys: report.keys,
          models:
            query.model || query.view === 'accounts'
              ? (previous?.models ?? [])
              : report.models.map((item) => item.model),
        }));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ query, error: errorKey(error) });
      });
    return () => controller.abort();
  }, [generation, loading, query]);

  useEffect(() => {
    if (!current || focusRequest.current !== current.query) return;
    focusRequest.current = null;
    // 请求期间用户可能已转向筛选框。只在原操作控件消失后接回焦点。
    if (ready && !changed && document.activeElement === document.body) {
      (current.error ? errorMessage : heading).current?.focus();
    }
  }, [changed, current, ready]);

  function submit(next: ResourceQuery) {
    const request = { ...next, model: next.model.trim() };
    focusRequest.current = request;
    if (!request.model && !request.view) setInventoryOffset(request.offset);
    else if (draft.key_ref !== query.key_ref || draft.protocol !== query.protocol)
      setInventoryOffset(0);
    setDraft(request);
    setQuery(request);
  }

  const unsupported = current?.error === 'unsupported';
  return (
    <>
      <AnalyticsPageHeader
        title={t('title')}
        description={t(editing ? 'catalog_hint' : 'description')}
        actions={
          <div className={styles.tabs} role="group" aria-label={t('title')}>
            <Button
              type="button"
              size="sm"
              variant={editing ? 'ghost' : 'secondary'}
              aria-pressed={!editing}
              data-testid="resource-diagnostics"
              onClick={() => {
                if (editing) setTab('diagnostics');
              }}
            >
              {t('diagnostics')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={editing ? 'secondary' : 'ghost'}
              aria-pressed={editing}
              data-testid="resource-access"
              disabled={!editing && (!connected || !current?.report)}
              onClick={() => setTab('access')}
            >
              {t('access')}
            </Button>
          </div>
        }
      />
      {tab !== 'initial' && catalog && (
        <div hidden={!editing}>
          <ResourceAccessEditor active={editing} onRulesChanged={invalidateDiagnostics} />
        </div>
      )}
      {!editing && (
        <>
          {!unsupported && (
            <form
              className={`${analyticsStyles.filterPanel} ${styles.filters}`}
              data-accounts={accountView}
              onSubmit={(event) => {
                event.preventDefault();
                submit({ ...draft, offset: changed ? 0 : query.offset });
              }}
            >
              <div className={styles.tabs} role="group" aria-label={t('group_by')}>
                {(['models', 'accounts'] as const).map((mode) => {
                  const selected = accountView === (mode === 'accounts');
                  return (
                    <Button
                      key={mode}
                      type="button"
                      size="sm"
                      variant={selected ? 'secondary' : 'ghost'}
                      data-testid={`resource-${mode}`}
                      aria-pressed={selected}
                      disabled={!connected}
                      onClick={() => {
                        if (!selected)
                          submit({
                            ...draft,
                            model: '',
                            view: mode === 'accounts' ? mode : undefined,
                            offset: 0,
                          });
                      }}
                    >
                      {t(mode === 'accounts' ? 'by_account' : 'by_model')}
                    </Button>
                  );
                })}
              </div>
              <div className="form-group">
                <label htmlFor="resource-key">{t('key')}</label>
                <Select
                  id="resource-key"
                  value={draft.key_ref}
                  ariaLabel={t('key')}
                  options={[
                    { value: '', label: t('global') },
                    ...(catalog?.keys ?? []).map(({ ref, label }) => ({ value: ref, label })),
                  ]}
                  onChange={(key_ref) => setDraft({ ...draft, key_ref })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="resource-protocol">{t('protocol')}</label>
                <Select
                  id="resource-protocol"
                  value={draft.protocol}
                  ariaLabel={t('protocol')}
                  options={resourceProtocols.map((value) => ({
                    value,
                    label: t(`protocols.${value}`),
                  }))}
                  onChange={(value) => {
                    const protocol = resourceProtocols.find((option) => option === value);
                    if (protocol) setDraft({ ...draft, protocol });
                  }}
                />
              </div>
              {!accountView && (
                <>
                  <Input
                    id="resource-model"
                    type="search"
                    label={t('model')}
                    placeholder={t('model_hint')}
                    value={draft.model}
                    list="resource-models"
                    autoComplete="off"
                    maxLength={256}
                    onChange={(event) => setDraft({ ...draft, model: event.target.value })}
                  />
                  <datalist id="resource-models">
                    {catalog?.models.map((model) => (
                      <option key={model} value={model} />
                    ))}
                  </datalist>
                </>
              )}
              <Button
                type="submit"
                data-testid="resource-query"
                disabled={!connected}
                loading={loading && !changed}
              >
                {changed ? t('query') : shared('common.refresh')}
              </Button>
              <div className={styles.hints}>
                <span>
                  {draft.key_ref
                    ? t('key_hint')
                    : t(accountView ? 'global_accounts_hint' : 'global_hint')}
                </span>
                {query.model && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={!connected}
                    onClick={() =>
                      submit({ ...draft, model: '', offset: changed ? 0 : inventoryOffset })
                    }
                  >
                    {t('back')}
                  </Button>
                )}
              </div>
            </form>
          )}
          {!connected ? (
            <p role="status">{shared('common.disconnected')}</p>
          ) : changed && !unsupported ? (
            <p role="status" className={styles.note}>
              {t('pending')}
            </p>
          ) : loading ? (
            <p role="status">{shared('common.loading')}</p>
          ) : current?.error ? (
            <div role="alert" ref={errorMessage} tabIndex={-1} className={styles.line}>
              <span>{t(current.error)}</span>
              {unsupported && (
                <Button type="button" variant="secondary" onClick={() => submit(query)}>
                  {shared('common.retry')}
                </Button>
              )}
              {current.error === 'invalid_key' && (
                <Button type="button" variant="secondary" onClick={() => submit(initialQuery)}>
                  {t('reset_key')}
                </Button>
              )}
            </div>
          ) : (
            current?.report && (
              <ResourceReportView
                headingRef={heading}
                report={current.report}
                detail={Boolean(query.model)}
                scoped={Boolean(query.key_ref)}
                onInspect={(model) => submit({ ...query, model, offset: 0 })}
                onPage={(offset) => submit({ ...query, offset })}
              />
            )
          )}
        </>
      )}
    </>
  );
}

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { AutocompleteInput } from '@/components/ui/AutocompleteInput';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { apiClient } from '@/services/api/client';
import { isConfigRevisionConflict } from '@/services/api/configRevision';
import { loadResourceModels } from '@/services/api/resourceDiagnostics';
import {
  loadResourceAccess,
  normalized,
  ResourceReadbackError,
  resourceKinds,
  saveResourceAccess,
  validResourceName,
  type ResourceKind,
  type ResourceSnapshot,
} from '@/services/api/resourceAccess';
import { registerSessionBusyCheck } from '@/services/connectionSession';
import { useAuthStore, useConfigStore, useNotificationStore } from '@/stores';
import { draftRules, draftValue, keyChoices, type RuleDraft } from './resourceAccessDraft';
import styles from './ResourceAccessEditor.module.scss';

interface Props {
  active: boolean;
  onRulesChanged: () => void;
}

const prefix = 'resource_diagnostics.editor.';

function RuleRow({
  rule,
  keys,
  onChange,
}: {
  rule: RuleDraft;
  keys: ResourceSnapshot['keys'];
  onChange: (next: RuleDraft) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(!rule.original);
  const [search, setSearch] = useState('');
  const choices = expanded && rule.mode === 'allow' ? keyChoices(keys, rule) : [];
  const empty = rule.mode === 'allow' && !rule.refs.length;
  return (
    <div className={styles.row} data-rule={rule.kind}>
      <button
        type="button"
        className={styles.summary}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span>
          {t(prefix + rule.kind)} · <strong>{rule.name}</strong>
        </span>
        <span className={empty || rule.mode === 'deny' ? styles.warning : undefined}>
          {empty
            ? t(prefix + 'incomplete')
            : rule.mode === 'allow'
              ? t(prefix + 'allowed', { total: new Set(rule.refs.map(normalized)).size })
              : t(prefix + rule.mode)}
        </span>
        <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>
      {expanded && (
        <div className={styles.body}>
          <div className={styles.actions} role="group" aria-label={rule.name}>
            {(['allow', 'deny', 'shared'] as const).map((mode) => (
              <Button
                key={mode}
                type="button"
                size="sm"
                data-mode={mode}
                variant={rule.mode === mode ? 'primary' : 'secondary'}
                aria-pressed={rule.mode === mode}
                onClick={() => onChange({ ...rule, mode })}
              >
                {t(prefix + mode)}
              </Button>
            ))}
          </div>
          {rule.mode === 'allow' ? (
            <>
              {choices.length > 8 && (
                <input
                  type="search"
                  className="input"
                  value={search}
                  aria-label={t(prefix + 'search')}
                  placeholder={t(prefix + 'search')}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
              <div className={styles.choices}>
                {choices.map(({ ref, label, checked }) => {
                  const text = label || t(prefix + 'unknown', { id: ref.slice(0, 10) });
                  if (choices.length > 8 && !normalized(text).includes(normalized(search)))
                    return null;
                  return (
                    <SelectionCheckbox
                      key={ref}
                      checked={checked}
                      label={text}
                      onChange={(enabled) =>
                        onChange({
                          ...rule,
                          refs: enabled
                            ? [...rule.refs, ref]
                            : rule.refs.filter((value) => normalized(value) !== ref),
                        })
                      }
                    />
                  );
                })}
              </div>
              {(!keys.length || empty) && (
                <div className={styles.warning} role="status">
                  {t(prefix + (!keys.length ? 'no_keys' : 'choose_keys'))}
                </div>
              )}
            </>
          ) : (
            <div className={styles.hint}>
              {t(prefix + (rule.mode === 'shared' ? 'remove_hint' : 'deny_hint'))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ResourceAccessEditor(props: Props) {
  const generation = useAuthStore(() => apiClient.getConnectionGeneration());
  return <Editor key={generation} {...props} generation={generation} />;
}

function Editor({ active, onRulesChanged, generation }: Props & { generation: number }) {
  const { t } = useTranslation();
  const inputId = useId();
  const currentLayer = usePageTransitionLayer()?.isCurrentLayer ?? true;
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const confirm = useNotificationStore((state) => state.showConfirmation);
  const confirming = useNotificationStore((state) => state.confirmation.isOpen);
  const noticeRef = useRef<HTMLDivElement>(null);
  const focusAfterSave = useRef(false);
  const [models, setModels] = useState<{ names: string[]; partial: boolean }>();
  const [snapshot, setSnapshot] = useState<ResourceSnapshot>();
  const keys = snapshot?.keys ?? [];
  const credentialIds = snapshot?.credentialIds ?? [];
  const [draft, setDraft] = useState<RuleDraft[]>([]);
  const [kind, setKind] = useState<ResourceKind>('models');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<'load' | 'save'>();
  const [notice, setNotice] = useState('');
  const request = useRef(0);
  const value = draftValue(draft);
  const dirty = !!snapshot && JSON.stringify(value) !== JSON.stringify(snapshot.value);
  const blocked = ['conflict', 'unverified', 'save_error', 'load_error', 'unsupported'].includes(
    notice
  );
  const disabled = !connected || !!busy;
  const dialog = {
    title: t('common.unsaved_changes_title'),
    message: t('common.unsaved_changes_message'),
    confirmText: t('common.confirm'),
    cancelText: t('common.cancel'),
  };
  useUnsavedChangesGuard({
    enabled: currentLayer,
    shouldBlock: dirty,
    discardDisabled: !!busy,
    dialog,
  });
  useEffect(() => registerSessionBusyCheck(() => busy === 'save'), [busy]);

  useEffect(() => {
    if (!active || !currentLayer || !connected || !snapshot || kind !== 'models') return;
    const controller = new AbortController();
    void loadResourceModels(controller.signal)
      .then((result) => {
        if (result && !controller.signal.aborted) setModels(result);
      })
      .catch(() => {
        if (!controller.signal.aborted) setModels({ names: [], partial: true });
      });
    return () => controller.abort();
  }, [active, connected, currentLayer, kind, snapshot]);

  useEffect(() => {
    if (confirming || busy || !focusAfterSave.current) return;
    focusAfterSave.current = false;
    if (active && currentLayer && document.activeElement === document.body) noticeRef.current?.focus();
  }, [active, busy, confirming, currentLayer, notice]);

  const restore = useCallback((source: ResourceSnapshot) => {
    setSnapshot(source);
    setDraft(draftRules(source.value));
    setName('');
  }, []);

  const load = useCallback(async () => {
    if (!apiClient.isCurrentConnection(generation)) return;
    const id = ++request.current;
    setBusy('load');
    try {
      const source = await loadResourceAccess();
      if (request.current !== id || !apiClient.isCurrentConnection(generation)) return;
      if (snapshot && source.revision !== snapshot.revision) useConfigStore.getState().clearCache();
      restore(source);
      setNotice('');
      onRulesChanged();
    } catch (error) {
      if (request.current !== id || !apiClient.isCurrentConnection(generation)) return;
      const status = (error as { status?: number })?.status;
      const unsupported = [404, 405, 501].includes(status ?? 0);
      setNotice(unsupported ? 'unsupported' : 'load_error');
      if (isConfigRevisionConflict(error) || unsupported) onRulesChanged();
    } finally {
      if (request.current === id) setBusy(undefined);
    }
  }, [generation, onRulesChanged, restore, snapshot]);

  useEffect(() => {
    if (connected && !snapshot) void load();
  }, [connected, load, snapshot]);
  const invalidate = useCallback(() => {
    request.current++;
  }, []);
  useEffect(() => invalidate, [invalidate]);

  const save = async () => {
    if (!snapshot || !value || !dirty || disabled || blocked) return;
    focusAfterSave.current = true;
    const id = ++request.current;
    setBusy('save');
    try {
      const latest = await saveResourceAccess(snapshot, value);
      if (request.current !== id || !apiClient.isCurrentConnection(generation)) return;
      restore(latest);
      setNotice('saved');
    } catch (error) {
      if (request.current !== id || !apiClient.isCurrentConnection(generation)) return;
      if (isConfigRevisionConflict(error)) setNotice('conflict');
      else if (error instanceof ResourceReadbackError) setNotice('unverified');
      else if ([400, 422].includes((error as { status?: number })?.status ?? 0)) {
        setNotice('invalid');
        return;
      } else setNotice('save_error');
    } finally {
      if (request.current === id) setBusy(undefined);
    }
    useConfigStore.getState().clearCache();
    onRulesChanged();
  };

  const review = () => {
    if (!value || !snapshot) return;
    const labels = new Map(keys.map(({ ref, label }) => [normalized(ref), label]));
    const describe = (refs?: string[]) => {
      if (!refs) return t(prefix + 'shared');
      if (!refs.length) return t(prefix + 'deny');
      return refs
        .map(normalized)
        .map((ref) => labels.get(ref) || t(prefix + 'unknown', { id: ref.slice(0, 10) }))
        .join(' · ');
    };
    confirm({
      title: t(prefix + 'review'),
      message: (
        <div className={styles.preview}>
          {draft.map(({ kind, name, original, mode, refs }) => {
            const next = mode === 'shared' ? undefined : mode === 'deny' ? [] : refs;
            if (JSON.stringify(original?.refs) === JSON.stringify(next)) return null;
            return (
              <div key={kind + '/' + name}>
                <strong>
                  {t(prefix + kind)} · {name}
                </strong>
                <div>
                  {describe(original?.refs)} → {describe(next)}
                </div>
              </div>
            );
          })}
        </div>
      ),
      confirmText: t('common.save'),
      cancelText: t('common.cancel'),
      onConfirm: save,
    });
  };

  const update = (next: RuleDraft[]) => {
    setDraft(next);
    if (!blocked) setNotice('');
  };
  const exists = draft.some(
    (rule) => rule.kind === kind && normalized(rule.name) === normalized(name)
  );
  const valid = validResourceName(kind, name);
  const options =
    kind === 'models' ? (models?.names ?? []) : kind === 'upstream-api-keys' ? credentialIds : [];
  const add = () => {
    if (!valid || exists) return;
    update([{ kind, name: name.trim(), refs: [], mode: 'allow' }, ...draft]);
    setName('');
  };
  return (
    <Card
      className={styles.card}
      title={t(prefix + 'title')}
      extra={
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={busy === 'load'}
          disabled={disabled}
          onClick={() =>
            dirty
              ? confirm({
                  ...dialog,
                  message: t(prefix + 'discard'),
                  variant: 'danger',
                  onConfirm: load,
                })
              : void load()
          }
        >
          {t(prefix + 'reload')}
        </Button>
      }
    >
      <div data-resource-editor="" className={styles.editor}>
        <div className={styles.hint}>{t(prefix + 'hint')}</div>
        {snapshot?.directoryPartial && (
          <div className={styles.warning} role="status">
            {t(prefix + 'directory_partial')}
          </div>
        )}
        {!snapshot && busy && <div role="status">{t('common.loading')}</div>}
        {snapshot && (
          <fieldset className={styles.controls} disabled={disabled}>
            <legend className={styles.legend}>{t(prefix + 'title')}</legend>
            <div className={styles.actions}>
              {resourceKinds.map((type) => (
                <Button
                  key={type}
                  type="button"
                  size="sm"
                  data-kind={type}
                  variant={kind === type ? 'primary' : 'secondary'}
                  aria-pressed={kind === type}
                  onClick={() => {
                    setKind(type);
                    setName('');
                  }}
                >
                  {t(prefix + type)}
                </Button>
              ))}
            </div>
            <div className={styles.add}>
              <AutocompleteInput
                id={inputId}
                label={t(prefix + kind)}
                options={options}
                value={name}
                onChange={setName}
                disabled={disabled}
                placeholder={t(prefix + kind + '_placeholder')}
                hint={kind === 'models' && models?.partial ? t(prefix + 'models_partial') : undefined}
                error={
                  exists
                    ? t(prefix + 'duplicate')
                    : name && !valid
                      ? t(prefix + kind + '_invalid')
                      : undefined
                }
              />
              <Button
                type="button"
                data-add-rule=""
                variant="secondary"
                disabled={!valid || exists}
                onClick={add}
              >
                {t(prefix + 'add')}
              </Button>
            </div>
            {!draft.length && <div className={styles.hint}>{t(prefix + 'empty')}</div>}
            {draft.map((rule, index) => (
              <RuleRow
                key={rule.kind + '/' + rule.name}
                keys={keys}
                rule={rule}
                onChange={(next) =>
                  update(
                    !next.original && next.mode === 'shared'
                      ? draft.filter((item) => item !== rule)
                      : draft.map((item, i) => (i === index ? next : item))
                  )
                }
              />
            ))}
          </fieldset>
        )}
        {notice && (
          <div
            ref={noticeRef}
            tabIndex={-1}
            role={notice === 'saved' ? 'status' : 'alert'}
            className={notice === 'saved' ? styles.hint : styles.warning}
          >
            {t(prefix + notice)}
          </div>
        )}
        {snapshot && (
          <div className={styles.footer}>
            {dirty && (
              <span className={styles.hint}>{t(prefix + (value ? 'dirty' : 'choose_keys'))}</span>
            )}
            <Button
              type="button"
              variant="secondary"
              disabled={!dirty || disabled}
              onClick={() => {
                restore(snapshot);
                if (!blocked) setNotice('');
              }}
            >
              {t(prefix + 'cancel')}
            </Button>
            <Button
              type="button"
              data-save-rules=""
              disabled={!dirty || !value || disabled || blocked}
              loading={busy === 'save'}
              onClick={review}
            >
              {t(prefix + 'save')}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

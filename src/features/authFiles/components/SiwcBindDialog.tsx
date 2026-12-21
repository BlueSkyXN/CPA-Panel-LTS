import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import { IconCheck, IconExternalLink, IconLoader2 } from '@/components/ui/icons';
import { apiClient } from '@/services/api/client';
import { authFilesApi } from '@/services/api/authFiles';
import { captureSiwcBindingApi, type SiwcBindResponse } from '@/services/api/oauth';
import { useAuthStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { createOAuthAttempts } from '@/pages/oauthAttempts';
import { formatDateTimeValue } from '@/utils/format';
import { copyToClipboard } from '@/utils/clipboard';
import {
  createSiwcStart,
  getSiwcBindingStatus,
  isSiwcCallbackValid,
  listSiwcTargets,
} from '../siwcBinding';
import { ProviderIcon } from './ProviderIcon';
import styles from './SiwcBindDialog.module.scss';

type Phase = 'idle' | 'starting' | 'wait' | 'ok' | 'error' | 'unsupported' | 'expired';
type Feedback = 'invalid_callback' | 'callback_failed' | 'submitted' | 'toggle_failed' | '';
type View = 'pick' | 'manage' | 'flow' | 'failed' | 'success';
const COPIED_RESET_MS = 1400;
const CALLBACK_PLACEHOLDER = 'http://127.0.0.1:1455/auth/callback?code=…&state=…';

const splitAuthUrl = (url: string): { host: string; rest: string } => {
  try {
    const parsed = new URL(url);
    return { host: parsed.host, rest: `${parsed.pathname}${parsed.search}${parsed.hash}` };
  } catch {
    return { host: '', rest: url };
  }
};

/** Brand heading: provider glyph, title and a one-line method caption. */
function Heading({ title, caption }: { title: string; caption: string }) {
  return (
    <span className={styles.heading}>
      <ProviderIcon provider="codex" surface="brand" />
      <span className={styles.headingText}>
        <span className={styles.headingTitle}>{title}</span>
        <span className={styles.headingCaption}>{caption}</span>
      </span>
    </span>
  );
}

function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span className={styles.badge} data-status={status}>
      <span className={styles.dot} aria-hidden="true" />
      {label}
    </span>
  );
}

/** The link field's trailing copy control: the glyph becomes a check on success. */
function CopyButton({ label, copied, onCopied }: { label: string; copied: boolean; onCopied: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={styles.copyButton}
      onClick={onCopied}
      aria-label={label}
      title={label}
      data-copied={copied}
    >
      <span className={styles.copyGlyphs} aria-hidden="true">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          width="14"
          height="14"
          className={styles.copyGlyph}
        >
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        <IconCheck size={14} className={styles.checkGlyph} />
      </span>
      {/* aria-live instead of role=status: the flow already announces through its own status regions. */}
      <span className={styles.srOnly} aria-live="polite">
        {copied ? t('siwc.copied') : ''}
      </span>
    </button>
  );
}

/** Credential choice: native radios (keyboard and screen-reader support for free) styled as rows. */
function TargetPicker({
  targets,
  loadFailed,
  fallback,
  value,
  groupName,
  onChange,
}: {
  targets: AuthFileItem[] | null;
  loadFailed: boolean;
  fallback: AuthFileItem;
  value: string;
  groupName: string;
  onChange: (name: string) => void;
}) {
  const { t } = useTranslation();
  const rows = targets ?? (loadFailed ? [fallback] : null);
  let content: ReactNode;
  if (loadFailed) {
    // LTS keeps the credential the dialog was opened for usable even when the list fails.
    content = (
      <>
        <div className={styles.alert} role="alert">
          {t('siwc.load_failed')}
        </div>
        <PickerRows rows={[fallback]} value={value} groupName={groupName} onChange={onChange} />
      </>
    );
  } else if (!rows) {
    content = (
      <div className={styles.options} data-list-rows aria-busy="true" aria-label={t('siwc.loading')}>
        <span className={styles.skeletonRow} />
        <span className={styles.skeletonRow} />
      </div>
    );
  } else if (rows.length === 0) {
    content = <p className={styles.empty}>{t('siwc.no_targets')}</p>;
  } else {
    content = <PickerRows rows={rows} value={value} groupName={groupName} onChange={onChange} />;
  }
  return (
    <fieldset className={styles.picker}>
      <legend className={styles.legend}>{t('siwc.target')}</legend>
      {content}
    </fieldset>
  );
}

function PickerRows({
  rows,
  value,
  groupName,
  onChange,
}: {
  rows: AuthFileItem[];
  value: string;
  groupName: string;
  onChange: (name: string) => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className={styles.options} data-list-rows>
      {rows.map((entry) => {
        const status = getSiwcBindingStatus(entry);
        const expires = entry.siwcExpiresAt
          ? t('siwc.expires', { date: formatDateTimeValue(entry.siwcExpiresAt, i18n.language) })
          : '';
        return (
          <label
            key={entry.name}
            className={styles.option}
            data-checked={value === entry.name || undefined}
          >
            <input
              type="radio"
              className={styles.radioInput}
              name={groupName}
              value={entry.name}
              checked={value === entry.name}
              onChange={() => onChange(entry.name)}
            />
            <span className={styles.radio} aria-hidden="true" />
            <span className={styles.optionText}>
              <span className={styles.optionName} title={entry.name}>
                {entry.name}
              </span>
              {expires && <span className={styles.optionMeta}>{expires}</span>}
            </span>
            <StatusBadge status={status} label={t(`siwc.${status}`)} />
          </label>
        );
      })}
    </div>
  );
}

function Step({ title, titleFor, children }: { title: string; titleFor?: string; children: ReactNode }) {
  return (
    <li className={styles.step}>
      <span className={styles.stepIndex} aria-hidden="true" />
      <div className={styles.stepBody}>
        <div className={styles.stepHead}>
          {titleFor ? (
            <label className={styles.stepTitle} htmlFor={titleFor}>
              {title}
            </label>
          ) : (
            <span className={styles.stepTitle}>{title}</span>
          )}
        </div>
        {children}
      </div>
    </li>
  );
}

export function SiwcBindDialog({
  file,
  onClose,
  onSaved,
}: {
  file: AuthFileItem;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [phase, setPhase] = useState<Phase>('idle');
  const [run, setRun] = useState(0);
  const [session, setSession] = useState<SiwcBindResponse>();
  const [callback, setCallback] = useState('');
  const [feedback, setFeedback] = useState<Feedback>('');
  // The page keeps the file snapshot taken when the dialog opened, so track the
  // binding locally instead of reading siwcBound back from the prop.
  const [bound, setBound] = useState(file.siwcBound === true);
  const [enabled, setEnabled] = useState(file.useSiwc === true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  // Binding target: defaults to the credential the dialog was opened for, but any eligible
  // Codex credential can be picked instead, matching upstream's picker.
  const [targets, setTargets] = useState<AuthFileItem[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [targetName, setTargetName] = useState(file.name);
  // Bumped after a successful bind so the list (and its expiry) is read back.
  const [listRevision, setListRevision] = useState(0);
  const actions = useRef<{ start: () => void; submit: (url: string) => Promise<void> } | null>(
    null
  );
  const copyTimer = useRef<number | null>(null);
  const callbacks = useRef({ onClose, onSaved });
  const toggleId = useId();
  const toggleHintId = useId();
  const inputId = useId();
  const hintId = useId();
  const feedbackId = useId();
  const groupName = useId();
  useEffect(() => {
    callbacks.current = { onClose, onSaved };
  }, [onClose, onSaved]);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    []
  );

  // Refresh the eligible list on open and whenever the flow resets, so statuses stay current.
  useEffect(() => {
    const revision = apiClient.getConnectionRevision();
    let active = true;
    authFilesApi
      .list()
      .then((response) => {
        if (!active || !apiClient.isCurrentConnection(revision)) return;
        setTargets(listSiwcTargets(response.files));
        setLoadFailed(false);
      })
      .catch(() => {
        if (active && apiClient.isCurrentConnection(revision)) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [run, listRevision]);

  useEffect(() => {
    const revision = apiClient.getConnectionRevision();
    const api = captureSiwcBindingApi();
    const attempts = createOAuthAttempts({
      setTimeout: (fn, delay) => window.setTimeout(fn, delay),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    const attempt = attempts.begin(targetName);
    let expiresAt = 0;
    let binding: SiwcBindResponse | undefined;
    const current = () => attempt.isCurrent() && apiClient.isCurrentConnection(revision);
    const poll = () => {
      if (!binding || !current() || attempt.isPolling()) return;
      setPhase('wait');
      attempt.poll<{ status: 'ok' | 'wait' | 'error' | 'expired' }>(
        () =>
          Date.now() >= expiresAt
            ? Promise.resolve({ status: 'expired' as const })
            : api.status(binding!.state, attempt.signal),
        (result) => {
          if (!current()) return false;
          setPhase(result.status);
          if (result.status === 'ok') {
            startup.complete();
            if (targetName === file.name) {
              setBound(true);
              setEnabled(true);
            }
            setListRevision((value) => value + 1);
            callbacks.current.onSaved();
          }
          return result.status === 'wait';
        },
        () => {
          if (current()) setPhase('error');
        },
        2000
      );
    };
    const startup = createSiwcStart({
      start: () => {
        setPhase('starting');
        return api.start(targetName);
      },
      cancel: api.cancel,
      onResult: (result) => {
        if (!current()) return;
        const url = new URL(result.url);
        if (
          result.status !== 'ok' ||
          result.flow !== 'siwc_bind' ||
          !result.state ||
          !['https:', 'http:'].includes(url.protocol) ||
          !(result.expires_in > 0)
        )
          throw new Error('Invalid SIWC session');
        binding = result;
        expiresAt = Date.now() + result.expires_in * 1000;
        setSession(result);
        poll();
      },
      onError: (error) => {
        if (!current()) return;
        setPhase(
          typeof error === 'object' && error !== null && 'status' in error && error.status === 404
            ? 'unsupported'
            : 'error'
        );
      },
    });
    actions.current = {
      start: () => {
        if (current()) void startup.start();
      },
      submit: async (url) => {
        if (!binding || !current()) return;
        if (!isSiwcCallbackValid(url, binding.state)) {
          setFeedback('invalid_callback');
          return;
        }
        setSubmitting(true);
        setFeedback('');
        try {
          await api.callback(url, attempt.signal);
          if (current()) {
            setFeedback('submitted');
            poll();
          }
        } catch {
          if (current()) setFeedback('callback_failed');
        } finally {
          if (current()) setSubmitting(false);
        }
      },
    };
    const unsubscribe = useAuthStore.subscribe(() => {
      if (!apiClient.isCurrentConnection(revision)) {
        attempt.invalidate();
        startup.close();
        callbacks.current.onClose();
      }
    });
    return () => {
      unsubscribe();
      attempt.invalidate();
      startup.close();
      actions.current = null;
    };
  }, [file.name, targetName, run]);

  const toggle = async (value: boolean) => {
    const revision = apiClient.getConnectionRevision();
    setSaving(true);
    setFeedback('');
    try {
      await authFilesApi.patchFields(file.name, { use_siwc: value });
      if (!apiClient.isCurrentConnection(revision)) return;
      const latest = (await authFilesApi.list()).files.find((entry) => entry.name === file.name);
      if (!apiClient.isCurrentConnection(revision)) return;
      if (!latest || latest.useSiwc !== value) throw new Error('SIWC readback mismatch');
      setEnabled(value);
      setListRevision((current) => current + 1);
      callbacks.current.onSaved();
    } catch {
      if (apiClient.isCurrentConnection(revision)) setFeedback('toggle_failed');
    } finally {
      if (apiClient.isCurrentConnection(revision)) setSaving(false);
    }
  };
  const copyLink = async () => {
    if (!session || copied) return;
    if (!(await copyToClipboard(session.url))) return;
    setCopied(true);
    copyTimer.current = window.setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };
  const retry = () => {
    setSession(undefined);
    setCallback('');
    setFeedback('');
    setCopied(false);
    setSubmitting(false);
    setPhase('idle');
    setRun((value) => value + 1);
  };

  // Until the list loads, the credential the dialog was opened for stays a valid target.
  const target =
    targets !== null
      ? targets.find((entry) => entry.name === targetName)
      : targetName === file.name || loadFailed
        ? file
        : undefined;
  // Local binding state wins for the credential the dialog was opened for: the list and the
  // prop are both snapshots that lag behind a bind or toggle that just happened here. The
  // backend's siwcStatus follows use_siwc, so a toggle that the list has not seen yet derives
  // the status locally instead of showing a stale "bound · inactive".
  const summaryTarget =
    target && target.name === file.name
      ? {
          ...target,
          siwcBound: bound || target.siwcBound === true,
          useSiwc: enabled,
          siwcStatus: enabled
            ? target.useSiwc === enabled
              ? target.siwcStatus
              : 'valid'
            : 'off',
        }
      : target;
  const summaryStatus = summaryTarget ? getSiwcBindingStatus(summaryTarget) : 'unbound';
  const expiresAt = summaryTarget?.siwcExpiresAt
    ? t('siwc.expires', { date: formatDateTimeValue(summaryTarget.siwcExpiresAt, i18n.language) })
    : '';
  const inFlow = phase === 'starting' || phase === 'wait';
  const view: View =
    phase === 'ok'
      ? 'success'
      : inFlow
        ? 'flow'
        : phase === 'idle'
          ? bound
            ? 'manage'
            : 'pick'
          : 'failed';
  const callbackError =
    feedback === 'invalid_callback' || feedback === 'callback_failed' ? feedback : '';
  // Unlike upstream, LTS keeps the callback usable after a failed status poll: the session
  // is still valid server-side, so pasting the callback recovers without a restart.
  const callbackDisabled = !session;
  const url = session?.url;
  const urlParts = url ? splitAuthUrl(url) : null;
  const onCallbackChange = (event: ChangeEvent<HTMLInputElement>) => {
    setCallback(event.target.value);
    if (callbackError) setFeedback('');
  };

  const summary = summaryTarget && (
    <div className={styles.summary}>
      <span className={styles.summaryLabel}>{t('siwc.target')}</span>
      <span className={styles.summaryName} title={summaryTarget.name}>
        {summaryTarget.name}
      </span>
      {expiresAt && <span className={styles.summaryMeta}>{expiresAt}</span>}
      <StatusBadge status={summaryStatus} label={t(`siwc.${summaryStatus}`)} />
    </div>
  );

  const steps = session && (
    <ol className={styles.steps}>
      <Step title={t('siwc.step_open')}>
        <div className={styles.urlField} aria-busy={!urlParts}>
          {urlParts ? (
            <span className={styles.urlText} title={url}>
              <span className={styles.urlHost}>{urlParts.host}</span>
              <span className={styles.urlRest}>{urlParts.rest}</span>
            </span>
          ) : (
            <span className={styles.urlSkeleton} aria-label={t('siwc.starting')} />
          )}
          {url && <CopyButton label={t('siwc.copy')} copied={copied} onCopied={() => void copyLink()} />}
        </div>
        <div>
          <Button
            disabled={!url}
            onClick={() => url && window.open(url, '_blank', 'noopener,noreferrer')}
          >
            {t('siwc.open')}
            <IconExternalLink size={14} aria-hidden="true" />
          </Button>
        </div>
      </Step>
      <Step title={t('siwc.callback')} titleFor={inputId}>
        <p className={styles.stepHint} id={hintId}>
          {t('siwc.hint')}
        </p>
        <form
          className={styles.callbackRow}
          onSubmit={(event) => {
            event.preventDefault();
            void actions.current?.submit(callback);
          }}
        >
          <input
            id={inputId}
            className={`input ${styles.callbackInput}`}
            value={callback}
            onChange={onCallbackChange}
            placeholder={CALLBACK_PLACEHOLDER}
            disabled={callbackDisabled}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(callbackError)}
            aria-describedby={feedback ? `${feedbackId} ${hintId}` : hintId}
          />
          <Button
            type="submit"
            variant="secondary"
            loading={submitting}
            disabled={callbackDisabled || !callback.trim()}
          >
            {t('siwc.submit')}
          </Button>
        </form>
        {feedback && feedback !== 'toggle_failed' && (
          <p
            id={feedbackId}
            className={callbackError ? styles.feedbackError : styles.feedbackSuccess}
            role={callbackError ? 'alert' : 'status'}
          >
            {t(`siwc.${feedback}`)}
          </p>
        )}
      </Step>
    </ol>
  );

  return (
    <Modal
      open
      className={styles.dialog}
      title={<Heading title={t('siwc.title')} caption={`Codex · ${t('siwc.caption')}`} />}
      onClose={onClose}
      width={520}
      footer={
        view === 'flow' ? (
          <div className={styles.statusBar} data-tone="waiting">
            <p className={styles.statusText} role="status" aria-live="polite">
              {phase === 'starting' ? (
                <IconLoader2 size={13} className={styles.spinning} aria-hidden="true" />
              ) : (
                <span className={styles.statusDot} aria-hidden="true" />
              )}
              <span className={styles.statusLabel}>
                {t(phase === 'starting' ? 'siwc.starting' : 'siwc.wait')}
              </span>
            </p>
            {/* Closing the dialog cancels the pending session through the effect cleanup. */}
            <Button variant="ghost" onClick={onClose}>
              {t('siwc.cancel')}
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className={styles.view} key={view}>
        {view === 'pick' && (
          <div className={styles.stack}>
            <p className={styles.hint}>{t('siwc.intro')}</p>
            <TargetPicker
              targets={targets}
              loadFailed={loadFailed}
              fallback={file}
              value={target?.name ?? ''}
              groupName={groupName}
              onChange={setTargetName}
            />
            <div>
              <Button disabled={!target} onClick={() => actions.current?.start()}>
                {t('siwc.start')}
              </Button>
            </div>
          </div>
        )}

        {view === 'manage' && (
          <div className={styles.stack}>
            {summary}
            <div className={styles.setting}>
              <div className={styles.settingText}>
                <label className={styles.settingLabel} htmlFor={toggleId}>
                  {t('siwc.enable')}
                </label>
                <span className={styles.settingHint} id={toggleHintId}>
                  {t('siwc.enable_hint')}
                </span>
              </div>
              <ToggleSwitch
                id={toggleId}
                ariaLabel={t('siwc.enable')}
                ariaDescribedBy={toggleHintId}
                checked={enabled}
                onChange={(value) => void toggle(value)}
                disabled={saving}
              />
            </div>
            {feedback === 'toggle_failed' && (
              <p role="alert" className={styles.alert}>
                {t('siwc.toggle_failed')}
              </p>
            )}
            <div className={styles.stack}>
              <p className={styles.hint}>{t('siwc.bound_hint')}</p>
              <div>
                <Button variant="secondary" disabled={saving} onClick={() => actions.current?.start()}>
                  {t('siwc.rebind')}
                </Button>
              </div>
            </div>
          </div>
        )}

        {view === 'flow' && (
          <div className={styles.stack}>
            {summary}
            {steps}
          </div>
        )}

        {view === 'failed' && (
          <div className={styles.stack}>
            {summary}
            <div className={styles.alert} role="status">
              {t(`siwc.${phase}`)}
            </div>
            {steps}
            {phase !== 'unsupported' && (
              <div>
                <Button variant="secondary" onClick={retry}>
                  {t('siwc.retry')}
                </Button>
              </div>
            )}
          </div>
        )}

        {view === 'success' && (
          <div className={styles.result} role="status">
            <svg className={styles.successMark} viewBox="0 0 52 52" aria-hidden="true">
              <circle className={styles.successRing} cx="26" cy="26" r="24" />
              <path className={styles.successCheck} d="M16 27l7 7 14-15" />
            </svg>
            <div className={styles.resultTitle}>{t('siwc.ok')}</div>
            <p className={styles.resultHint}>
              {t('siwc.ok_hint', { name: target?.name ?? file.name })}
            </p>
            <div className={styles.resultActions}>
              <Button onClick={onClose}>{t('siwc.done')}</Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

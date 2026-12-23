import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { validateDevinCallback } from '@/pages/devinOAuth';
import { createOAuthAttempts } from '@/pages/oauthAttempts';
import { apiClient } from '@/services/api/client';
import { captureCredentialRecovery, type OAuthStartResponse } from '@/services/api/oauth';
import { useAuthStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { AuthorizationSteps } from './AuthorizationSteps';
import { ProviderIcon } from './ProviderIcon';
import styles from './CredentialDialog.module.scss';

type Phase = 'starting' | 'waiting' | 'recovered' | 'unloaded' | 'unverified' | 'login_failed';
type Feedback = 'invalid_callback' | 'callback_failed' | 'submitted' | 'sending' | '';

export function CredentialRecoveryDialog({
  file,
  revision,
  onClose,
  onSaved,
}: {
  file: AuthFileItem;
  revision: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>('starting');
  const [session, setSession] = useState<OAuthStartResponse>();
  const [callback, setCallback] = useState('');
  const [feedback, setFeedback] = useState<Feedback>('');
  const [run, setRun] = useState(0);
  const submit = useRef<((value: string) => void) | null>(null);
  const handlers = useRef({ onClose, onSaved });
  useEffect(() => {
    handlers.current = { onClose, onSaved };
  });
  useEffect(() => {
    const current = () =>
      apiClient.isCurrentConnection(revision) && useAuthStore.getState().isAuthenticated;
    if (!current() || !file.name.trim()) {
      handlers.current.onClose();
      return;
    }
    const api = captureCredentialRecovery(file.name, String(file.authIndex ?? '').trim());
    const attempt = createOAuthAttempts(window).begin(file.name);
    let pending = '';
    let timer: number | undefined;
    const cancel = () => {
      window.clearTimeout(timer);
      attempt.invalidate();
      submit.current = null;
      if (pending) void api.cancel(pending).catch(() => {});
      pending = '';
    };
    const active = () => current() && attempt.isCurrent();
    const finish = (result: Phase) => {
      if (!active()) return;
      cancel();
      setPhase(result);
      setSession(undefined);
      setCallback('');
      if (result !== 'login_failed') handlers.current.onSaved();
    };
    const start = async () => {
      try {
        // 保留迟到的 state，让关闭或切换实例后仍能在原连接清理会话。
        const login = await api.start();
        const state = login.state?.trim();
        pending = state || '';
        if (!active()) return cancel();
        if (!state || !login.url || !/^https?:\/\//i.test(login.url)) return finish('login_failed');
        setSession(login);
        setPhase('waiting');
        const ttl = login.expires_in && login.expires_in > 0 ? login.expires_in : 600;
        timer = window.setTimeout(() => finish('login_failed'), ttl * 1000);
        let submitting = false;
        submit.current = async (input) => {
          if (submitting || !active()) return;
          if (validateDevinCallback(input, state)) return setFeedback('invalid_callback');
          submitting = true;
          setFeedback('sending');
          try {
            await api.callback(input.trim(), attempt.signal);
            if (active()) setFeedback('submitted');
          } catch {
            if (active()) setFeedback('callback_failed');
          } finally {
            submitting = false;
          }
        };
        attempt.poll(
          () => api.status(state, attempt.signal),
          (result) => {
            if (!active()) return false;
            if (result.status === 'wait') return true;
            if (result.status === 'ok') pending = '';
            if (result.status !== 'ok' || result.error || result.saved === false)
              finish('login_failed');
            else if (result.adoption_error || result.adopted === false) finish('unloaded');
            else if (result.saved && result.adopted) finish('recovered');
            else finish('unverified');
            return false;
          },
          () => finish('login_failed'),
          2000
        );
      } catch {
        finish('login_failed');
      }
    };
    const unsubscribe = useAuthStore.subscribe(() => {
      if (!current()) {
        cancel();
        handlers.current.onClose();
      }
    });
    attempt.schedule(() => void start(), 0);
    return () => {
      unsubscribe();
      cancel();
    };
  }, [file, revision, run]);

  const provider = String(file.provider || file.type || '');
  return (
    <Modal
      open
      className={styles.dialog}
      width={640}
      onClose={onClose}
      title={
        <span className={styles.title}>
          <ProviderIcon provider={provider} surface="brand" />
          {t('credential_ui.recover')}
        </span>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common.close')}
          </Button>
          {phase === 'login_failed' && (
            <Button
              onClick={() => {
                setPhase('starting');
                setFeedback('');
                setRun((value) => value + 1);
              }}
            >
              {t('common.retry')}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.stack}>
        <div className={styles.inset}>
          <strong>{file.name}</strong>
          <span className={styles.detail}>{t('credential_ui.recovery_hint')}</span>
        </div>
        <div
          role="status"
          className={
            ['login_failed', 'unloaded', 'unverified'].includes(phase)
              ? styles.notice
              : styles.progress
          }
        >
          {phase === 'starting' && <LoadingSpinner size={16} />}
          {t(`credential_ui.${phase}`)}
        </div>
        {session && (
          <AuthorizationSteps
            url={session.url}
            userCode={session.user_code}
            copyLabel={t('siwc.copy')}
            callback={
              session.user_code ||
              ['kimi', 'kimi-ai', 'copilot', 'meta'].includes(provider.toLowerCase())
                ? undefined
                : {
                    value: callback,
                    onChange: (value) => {
                      setFeedback('');
                      setCallback(value);
                    },
                    onSubmit: () => submit.current?.(callback),
                    error:
                      feedback === 'invalid_callback' || feedback === 'callback_failed'
                        ? t(`credential_ui.${feedback}`)
                        : undefined,
                    loading: feedback === 'sending',
                    submitted: feedback === 'submitted',
                  }
            }
          />
        )}
      </div>
    </Modal>
  );
}

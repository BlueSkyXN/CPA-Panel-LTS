import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconRefreshCw, IconShield } from '@/components/ui/icons';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { ProviderIcon } from './ProviderIcon';
import styles from './CredentialDialog.module.scss';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { authFilesApi } from '@/services/api/authFiles';
import { apiClient } from '@/services/api/client';
import { useAuthStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import type { CredentialAction, CredentialActionResult } from '../runtimeActions';

export interface CredentialActionTarget {
  action: CredentialAction;
  files: AuthFileItem[];
  revision: number;
}

export function CredentialActionDialog({
  target,
  onClose,
  onMutated,
}: {
  target: CredentialActionTarget;
  onClose: () => void;
  onMutated: (names?: string[]) => void;
}) {
  const { t } = useTranslation();
  const connectionStatus = useAuthStore((s) => s.connectionStatus);
  const pending = useRef(false);
  const alive = useRef(true);
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [results, setResults] = useState<CredentialActionResult[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const current = () => alive.current && target.revision === apiClient.getConnectionRevision();
  const title = t(`credential_actions.${target.action}`);
  const run = async () => {
    if (pending.current || attempted || !current() || connectionStatus !== 'connected') return;
    pending.current = true;
    setBusy(true);
    setAttempted(true);
    const next: CredentialActionResult[] = [];
    let sent = false;
    try {
      if (target.action === 'refresh-all') {
        sent = true;
        next.push(...(await authFilesApi.requestAllManualRefresh()));
      } else {
        for (const file of target.files) {
          if (!current()) return;
          try {
            sent = true;
            if (target.action === 'cooldown')
              await authFilesApi.resetCooldown(String(file.authIndex ?? '').trim());
            else
              await authFilesApi.requestManualRefresh(
                file.name,
                String(file.authIndex ?? '').trim() || undefined
              );
            next.push({ id: file.name, success: true });
          } catch (cause) {
            const status =
              typeof cause === 'object' &&
              cause !== null &&
              'status' in cause &&
              typeof cause.status === 'number'
                ? cause.status
                : undefined;
            next.push({
              id: file.name,
              success: false,
              status,
              uncertain: status === undefined || status >= 500,
            });
          }
          if (current()) setCompleted(next.length);
        }
      }
      if (current()) setResults(next);
    } catch {
      if (current()) setError(t('credential_actions.unknown_result'));
    } finally {
      if (current() && sent) {
        onMutated(
          target.action === 'refresh-all' ? undefined : target.files.map((file) => file.name)
        );
        try {
          await authFilesApi.list();
        } catch {
          if (current()) setError(t('credential_actions.readback_failed'));
        }
      }
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const connected =
    target.revision === apiClient.getConnectionRevision() && connectionStatus === 'connected';
  const success = results.filter((result) => result.success).length;
  const unknown = results.filter((result) => result.uncertain).length;
  const failed = results.length - success - unknown;
  const actionIcon = target.action === 'cooldown' ? <IconShield /> : <IconRefreshCw />;
  return (
    <Modal
      open
      className={styles.dialog}
      title={
        <span className={styles.title}>
          {actionIcon}
          {title}
        </span>
      }
      onClose={onClose}
      closeDisabled={busy}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {t('common.close')}
          </Button>
          {!attempted && (
            <Button onClick={() => void run()} disabled={!connected}>
              {t('common.confirm')}
            </Button>
          )}
        </>
      }
    >
      <div className={styles.stack}>
        {!connected && <p role="alert">{t('credential_actions.connection_changed')}</p>}
        {connected && !attempted && (
          <>
            <p>
              {t(`credential_actions.${target.action}_confirm`, { count: target.files.length })}
            </p>
            {target.files.length > 0 && (
              <ul className={`${styles.list} ${styles.inset}`}>
                {target.files.map((file) => (
                  <li className={styles.row} key={file.name}>
                    <ProviderIcon provider={String(file.type || file.provider || '')} size="nav" />
                    <code>{file.name}</code>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {connected && busy && (
          <div className={styles.progress} role="status">
            <LoadingSpinner size={16} />
            {t('credential_ui.processing')}
            {target.files.length > 1 && (
              <span>
                {completed} / {target.files.length}
              </span>
            )}
          </div>
        )}
        {error && connected && (
          <div role="alert" className="error-box">
            {error}
          </div>
        )}
        {connected && !busy && results.length > 0 && (
          <>
            <div role="status" className={styles.totals}>
              <span className={styles.badge} data-tone="ok">
                {t('credential_ui.success', { count: success })}
              </span>
              <span className={styles.badge} data-tone="failed">
                {t('credential_ui.failed', { count: failed })}
              </span>
              {unknown > 0 && (
                <span className={styles.badge} data-tone="unknown">
                  {t('credential_ui.unknown', { count: unknown })}
                </span>
              )}
            </div>
            {unknown > 0 && (
              <p className={styles.notice}>{t('credential_actions.unknown_result')}</p>
            )}
            <ul className={styles.list}>
              {[...results]
                .sort((a, b) => Number(a.success) - Number(b.success))
                .map((result, i) => (
                  <li key={`${i}:${result.id}`} className={styles.row}>
                    <code>{result.id}</code>
                    <span
                      className={styles.badge}
                      data-tone={result.success ? 'ok' : result.uncertain ? 'unknown' : 'failed'}
                    >
                      {result.success
                        ? t('credential_actions.success')
                        : result.uncertain
                          ? t('credential_ui.unconfirmed')
                          : t('credential_actions.failed')}
                      {result.status && ` · HTTP ${result.status}`}
                    </span>
                  </li>
                ))}
            </ul>
          </>
        )}
        {attempted && !busy && !results.length && !error && connected && (
          <p role="status">{t('credential_actions.no_results')}</p>
        )}
      </div>
    </Modal>
  );
}

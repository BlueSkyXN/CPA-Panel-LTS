import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { IconExternalLink } from '@/components/ui/icons';
import { copyToClipboard } from '@/utils/clipboard';
import { useNotificationStore } from '@/stores';
import styles from './SiwcBindDialog.module.scss';
import flow from './AuthorizationSteps.module.scss';

const splitAuthUrl = (url: string) => {
  try {
    const parsed = new URL(url);
    return {
      scheme: parsed.protocol + '//',
      host: parsed.host,
      rest: `${parsed.pathname}${parsed.search}${parsed.hash}`,
    };
  } catch {
    return { scheme: '', host: '', rest: url };
  }
};

export function AuthorizationAddress({ url }: { url: string }) {
  const { scheme, host, rest } = splitAuthUrl(url);
  return (
    <span className={styles.urlText} dir="ltr">
      <span className={styles.urlRest}>{scheme}</span>
      <span className={styles.urlHost}>{host}</span>
      <span className={styles.urlRest}>{rest}</span>
    </span>
  );
}

export function Step({
  title,
  titleFor,
  children,
}: {
  title: string;
  titleFor?: string;
  children: ReactNode;
}) {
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

type Callback = {
  value: string;
  xai?: boolean;
  loading?: boolean;
  error?: string;
  submitted?: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
};

export function AuthorizationSteps({
  url,
  userCode,
  copyLabel,
  callback,
}: {
  url: string;
  userCode?: string;
  copyLabel: string;
  callback?: Callback;
}) {
  const { t } = useTranslation();
  const id = useId();
  const notify = useNotificationStore((state) => state.showNotification);
  const { host } = splitAuthUrl(url);
  const canOpen = Boolean(host) && /^https?:\/\//i.test(url);
  const copy = async (value: string) => {
    const copied = await copyToClipboard(value);
    notify(
      t(copied ? 'notification.link_copied' : 'notification.copy_failed'),
      copied ? 'success' : 'error'
    );
  };
  return (
    <ol className={`${styles.steps} ${flow.flow}`}>
      <Step title={t('credential_ui.authorize')}>
        <div className={flow.line}>
          <div className={styles.urlField}>
            <AuthorizationAddress url={url} />
            <Button type="button" size="sm" variant="ghost" onClick={() => void copy(url)}>
              {copyLabel}
            </Button>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!canOpen}
            onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
          >
            {t('credential_ui.open')} <IconExternalLink size={14} aria-hidden="true" />
          </Button>
        </div>
        {userCode && (
          <div className={flow.code}>
            {t('alignment_quota.device_code')} <output>{userCode}</output>
            <Button type="button" size="sm" variant="secondary" onClick={() => void copy(userCode)}>
              {t('auth_login.copilot_user_code_copy')}
            </Button>
          </div>
        )}
      </Step>
      {callback && (
        <Step
          title={t(
            callback.xai ? 'auth_login.xai_callback_label' : 'auth_login.oauth_callback_label'
          )}
          titleFor={id}
        >
          {!callback.xai && (
            <span className={flow.optional}>{t('credential_ui.remote_callback')}</span>
          )}
          <form
            className={flow.line}
            onSubmit={(event) => {
              event.preventDefault();
              if (!callback.loading) callback.onSubmit();
            }}
          >
            <Input
              id={id}
              value={callback.value}
              disabled={callback.loading}
              autoComplete="off"
              spellCheck={false}
              error={callback.error}
              onChange={(event) => callback.onChange(event.target.value)}
              hint={t(
                callback.xai ? 'auth_login.xai_callback_hint' : 'auth_login.oauth_callback_hint'
              )}
              placeholder={t(
                callback.xai
                  ? 'auth_login.xai_callback_placeholder'
                  : 'auth_login.oauth_callback_placeholder'
              )}
            />
            <Button type="submit" size="sm" variant="secondary" loading={callback.loading}>
              {t('auth_login.oauth_callback_button')}
            </Button>
          </form>
          {callback.submitted && (
            <div role="status" className="status-badge success">
              {t('auth_login.oauth_callback_status_success')}
            </div>
          )}
        </Step>
      )}
    </ol>
  );
}

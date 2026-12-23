import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CodexReserveStatus } from '@/types/quota';
import styles from './styles.module.scss';

export function ReserveQuotaLabel({ status, expiresAt }: { status: CodexReserveStatus; expiresAt?: number }) {
  const { t } = useTranslation();
  const [expiredAt, setExpiredAt] = useState(() =>
    expiresAt !== undefined && expiresAt <= Date.now() ? expiresAt : undefined
  );
  const expired = expiresAt !== undefined && expiredAt === expiresAt;
  useEffect(() => {
    if (expiresAt === undefined || expired) return;
    // 到达窗口边界只更新本地标签。较长的窗口可能超过浏览器单次定时上限。
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) setExpiredAt(expiresAt);
      else timer = setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [expiresAt, expired]);

  const current = expired ? 'expired' : status;
  return (
    <span className={styles.reserve} data-reserve-status={current}>
      <span className={styles.codexPlanLabel}>Luna Reserve</span>
      <span className={styles.codexPlanValue}>{t(`codex_luna_reserve.status.${current}`)}</span>
    </span>
  );
}

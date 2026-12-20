import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotificationStore } from '@/stores';
import { IconX } from '@/components/ui/icons';
import type { Notification } from '@/types';

const ANIMATION_DURATION = 300;
const MAX_VISIBLE = 4;

function NotificationItem({ item }: { item: Notification }) {
  const { t } = useTranslation();
  const remove = useNotificationStore((state) => state.removeNotification);
  const remaining = useRef(item.duration ?? 0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [exiting, setExiting] = useState(false);

  // 等提示进入可见队列后再计时。键盘聚焦和鼠标悬停都暂停倒计时。
  useEffect(() => {
    if (exiting) {
      const timer = window.setTimeout(() => remove(item.id), ANIMATION_DURATION);
      return () => window.clearTimeout(timer);
    }
    if (hovered || focused || !item.duration || item.duration < 0) return;
    const start = performance.now();
    const timer = window.setTimeout(() => setExiting(true), Math.max(0, remaining.current));
    return () => {
      window.clearTimeout(timer);
      remaining.current -= performance.now() - start;
    };
  }, [exiting, focused, hovered, item.duration, item.id, remove]);

  return (
    <div
      className={`notification ${item.type} ${exiting ? 'exiting' : 'entering'}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <div className="message" role={item.type === 'error' ? 'alert' : 'status'}>
        {item.message}
      </div>
      <button
        type="button"
        className="close-btn"
        onClick={() => setExiting(true)}
        aria-label={t('common.close')}
      >
        <IconX size={16} />
      </button>
    </div>
  );
}

export function NotificationContainer() {
  const notifications = useNotificationStore((state) => state.notifications);
  if (!notifications.length) return null;
  return (
    <div className="notification-container">
      {notifications.slice(0, MAX_VISIBLE).map((item) => (
        <NotificationItem key={item.id} item={item} />
      ))}
    </div>
  );
}

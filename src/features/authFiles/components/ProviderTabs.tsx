import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconFilterAll, IconPlug } from '@/components/ui/icons';
import { getTypeLabel } from '@/features/authFiles/constants';
import { ProviderIcon } from '@/features/authFiles/components/ProviderIcon';
import styles from './ProviderTabs.module.scss';

export type ProviderTabsProps = {
  types: string[];
  counts: Record<string, number>;
  active: string;
  onChange: (type: string) => void;
};

/** Provider filter tabs shared by quota-oriented credential surfaces. */
export function ProviderTabs({ types, counts, active, onChange }: ProviderTabsProps) {
  const { t } = useTranslation();
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = tabs.current;
    const selected = bar?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!bar || !selected) return;
    // 只调整标签行的横向滚动，保留页面及实例容器的纵向位置。
    const reveal = () => {
      const bounds = bar.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      if (tab.right - bounds.left + bar.scrollLeft <= bar.clientWidth) bar.scrollLeft = 0;
      else if (tab.left < bounds.left) bar.scrollLeft += tab.left - bounds.left;
      else if (tab.right > bounds.right) bar.scrollLeft += tab.right - bounds.right;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [active, types]);

  return (
    <div ref={tabs} className={styles.tabs} role="group" aria-label={t('auth_files.filter_all')}>
      {types.map((type) => {
        const isActive = active === type;
        const label = type === 'all' ? t('auth_files.filter_all') : getTypeLabel(t, type);

        return (
          <button
            key={type}
            type="button"
            className={`${styles.tab} ${isActive ? styles.tabActive : ''}`}
            aria-pressed={isActive}
            onClick={() => onChange(type)}
          >
            {type === 'all' ? (
              <span className={`${styles.tabIconWrap} ${styles.tabAllIconWrap}`}>
                <IconFilterAll className={styles.tabGlyph} size={16} />
              </span>
            ) : type === 'plugin' ? (
              <span className={`${styles.tabIconWrap} ${styles.tabAllIconWrap}`}>
                <IconPlug className={styles.tabGlyph} size={15} />
              </span>
            ) : (
              <ProviderIcon provider={type} size="nav" className={styles.tabIconWrap} />
            )}
            <span className={styles.tabLabel}>{label}</span>
            <span className={styles.tabCount}>{counts[type] ?? 0}</span>
          </button>
        );
      })}
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { TFunction } from 'i18next';
import type { ContextMenuState } from './ModelMappingDiagramTypes';
import styles from './ModelMappingDiagram.module.scss';

interface DiagramContextMenuProps {
  contextMenu: ContextMenuState | null;
  t: TFunction;
  onRequestClose: () => void;
  onAddAlias: () => void;
  onRenameAlias: (alias: string) => void;
  onOpenAliasSettings: (alias: string) => void;
  onDeleteAlias: (alias: string) => void;
  onEditProvider: (provider: string) => void;
  onDeleteProvider: (provider: string) => void;
  onOpenSourceSettings: (sourceId: string) => void;
}

export function DiagramContextMenu({
  contextMenu,
  t,
  onRequestClose,
  onAddAlias,
  onRenameAlias,
  onOpenAliasSettings,
  onDeleteAlias,
  onEditProvider,
  onDeleteProvider,
  onOpenSourceSettings
}: DiagramContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!contextMenu || !menu) return;
    const positionMenu = () => {
      const gap = 8;
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? document.documentElement.clientWidth;
      const height = viewport?.height ?? document.documentElement.clientHeight;
      menu.style.maxWidth = `${Math.max(0, width - gap * 2)}px`;
      menu.style.maxHeight = `${Math.max(0, height - gap * 2)}px`;
      const rect = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(left + gap, Math.min(contextMenu.x, left + width - rect.width - gap))}px`;
      menu.style.top = `${Math.max(top + gap, Math.min(contextMenu.y, top + height - rect.height - gap))}px`;
    };
    positionMenu();
    menu.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', positionMenu);
    window.visualViewport?.addEventListener('resize', positionMenu);
    window.visualViewport?.addEventListener('scroll', positionMenu);
    const observer = new ResizeObserver(positionMenu);
    observer.observe(menu);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', positionMenu);
      window.visualViewport?.removeEventListener('resize', positionMenu);
      window.visualViewport?.removeEventListener('scroll', positionMenu);
      if (menu.contains(document.activeElement) || document.activeElement === document.body) {
        contextMenu.trigger?.focus({ preventScroll: true });
      }
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !contextMenu.trigger?.contains(target)) {
        onRequestClose();
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    return () => document.removeEventListener('pointerdown', handleOutside);
  }, [contextMenu, onRequestClose]);

  if (!contextMenu) return null;

  const { type, data } = contextMenu;
  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab' || event.key === 'Escape') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      contextMenu.trigger?.focus({ preventScroll: true });
      onRequestClose();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      case 'ArrowDown': next = (index + 1) % items.length; break;
      case 'ArrowUp': next = (index + items.length - 1) % items.length; break;
      default: return;
    }
    event.preventDefault();
    items[next]?.focus();
  };

  const items: { label: string; action: () => void; danger?: boolean }[] = [];
  if (type === 'background') {
    items.push({ label: t('oauth_model_alias.diagram_add_alias'), action: onAddAlias });
  } else if (type === 'alias' && data) {
    items.push(
      { label: t('oauth_model_alias.diagram_rename'), action: () => onRenameAlias(data) },
      { label: t('oauth_model_alias.diagram_settings'), action: () => onOpenAliasSettings(data) },
      { label: t('oauth_model_alias.diagram_delete_alias'), action: () => onDeleteAlias(data), danger: true }
    );
  } else if (type === 'provider' && data) {
    items.push(
      { label: t('common.edit'), action: () => onEditProvider(data) },
      { label: t('oauth_model_alias.delete'), action: () => onDeleteProvider(data), danger: true }
    );
  } else if (type === 'source' && data) {
    items.push({ label: t('oauth_model_alias.diagram_settings'), action: () => onOpenSourceSettings(data) });
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={data || t('common.action')}
      className={styles.contextMenu}
      onKeyDown={handleKey}
      onClick={(e) => e.stopPropagation()}
    >
      {items.map(({ label, action, danger }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={danger ? `${styles.menuItem} ${styles.danger}` : styles.menuItem}
          onClick={action}
        >
          {label}
        </button>
      ))}
    </div>,
    document.body
  );
}

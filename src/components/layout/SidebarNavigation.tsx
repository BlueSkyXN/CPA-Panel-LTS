import { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { IconChevronDown } from '@/components/ui/icons';
import type {
  SidebarNavDrawerItem,
  SidebarNavGroup,
  SidebarNavLinkItem,
} from './sidebarNavigationModel';

interface SidebarNavigationProps {
  groups: SidebarNavGroup[];
  collapsed: boolean;
  showLabels: boolean;
  showMeta: boolean;
  ariaLabel: string;
  onNavigate: () => void;
  onRequestExpand: () => void;
}

const isPathActive = (pathname: string, path: string, end = false) =>
  pathname === path || (!end && path !== '/' && pathname.startsWith(`${path}/`));

const isDrawerActive = (pathname: string, item: SidebarNavDrawerItem) =>
  (item.path ? isPathActive(pathname, item.path) : false) ||
  item.children.some((child) => isPathActive(pathname, child.path, child.end));

const getNavTitle = (item: SidebarNavLinkItem | SidebarNavDrawerItem) =>
  [item.label, item.meta].filter(Boolean).join(' — ');

export function SidebarNavigation({
  groups,
  collapsed,
  showLabels,
  showMeta,
  ariaLabel,
  onNavigate,
  onRequestExpand,
}: SidebarNavigationProps) {
  const location = useLocation();
  // 仅保存当前页面手动切换的分组。异步加入的插件入口按当前路径展开。
  const [drawerState, setDrawerState] = useState(() => ({
    pathname: location.pathname,
    overrides: new Map<string, boolean>(),
  }));

  const toggleDrawer = (id: string, isOpen: boolean) => {
    if (collapsed) onRequestExpand();
    setDrawerState((current) => {
      const overrides = new Map(current.pathname === location.pathname ? current.overrides : []);
      overrides.set(id, !isOpen);
      return { pathname: location.pathname, overrides };
    });
  };

  const renderNavLink = (item: SidebarNavLinkItem, className = 'nav-item') => (
    <NavLink
      key={item.path}
      to={item.path}
      end={item.end}
      className={({ isActive }) => `${className} ${isActive ? 'active' : ''}`}
      onClick={onNavigate}
      title={getNavTitle(item)}
      aria-label={item.label}
    >
      <span className="nav-icon">{item.icon}</span>
      {showLabels ? (
        <span className="nav-text">
          <span className="nav-label">{item.label}</span>
          {showMeta && item.meta ? <span className="nav-meta">{item.meta}</span> : null}
        </span>
      ) : null}
      {typeof item.badge === 'number' && item.badge > 0 ? (
        <span className="nav-badge" aria-hidden="true">
          {item.badge > 99 ? '99+' : item.badge}
        </span>
      ) : null}
    </NavLink>
  );

  const renderDrawer = (item: SidebarNavDrawerItem) => {
    const isActive = isDrawerActive(location.pathname, item);
    const override = drawerState.pathname === location.pathname
      ? drawerState.overrides.get(item.id)
      : undefined;
    const isOpen = showLabels && (override ?? isActive);
    const panelID = `sidebar-drawer-${item.id}`;
    const drawerClassName = `nav-drawer ${isActive ? 'active' : ''} ${isOpen ? 'open' : ''}`;

    return (
      <div className={drawerClassName} key={item.id}>
        {item.path ? (
          <div className="nav-drawer-row">
            <NavLink
              to={item.path}
              className={`nav-item nav-drawer-link ${isActive ? 'active' : ''}`}
              onClick={() => {
                if (collapsed) toggleDrawer(item.id, false);
                onNavigate();
              }}
              title={getNavTitle(item)}
              aria-label={item.label}
            >
              <span className="nav-icon">{item.icon}</span>
              {showLabels ? (
                <span className="nav-text">
                  <span className="nav-label">{item.label}</span>
                  {showMeta && item.meta ? <span className="nav-meta">{item.meta}</span> : null}
                </span>
              ) : null}
            </NavLink>
            {showLabels ? (
              <button
                type="button"
                className={`nav-drawer-action ${isOpen ? 'open' : ''}`}
                onClick={() => toggleDrawer(item.id, isOpen)}
                aria-label={item.label}
                aria-expanded={isOpen}
                aria-controls={isOpen ? panelID : undefined}
              >
                <IconChevronDown size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className={`nav-item nav-drawer-toggle ${isActive ? 'active' : ''} ${
              isOpen ? 'open' : ''
            }`}
            onClick={() => toggleDrawer(item.id, isOpen)}
            title={getNavTitle(item)}
            aria-label={item.label}
            aria-expanded={isOpen}
            aria-controls={isOpen ? panelID : undefined}
          >
            <span className="nav-icon">{item.icon}</span>
            {showLabels ? (
              <>
                <span className="nav-text">
                  <span className="nav-label">{item.label}</span>
                  {showMeta && item.meta ? <span className="nav-meta">{item.meta}</span> : null}
                </span>
                <span className="nav-drawer-caret" aria-hidden="true">
                  <IconChevronDown size={14} />
                </span>
              </>
            ) : null}
          </button>
        )}

        {isOpen ? (
          <div id={panelID} className="nav-sub-list">
            {item.children.map((child) => renderNavLink(child, 'nav-item nav-sub-item'))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <nav className="nav-section" aria-label={ariaLabel}>
      {groups.map((group, index) => (
        <section
          className={`nav-group ${group.placement === 'bottom' ? 'nav-group-bottom' : ''}`}
          key={group.id}
          aria-label={group.label}
        >
          {showLabels ? (
            <div className="nav-group-label">{group.label}</div>
          ) : (
            index > 0 && <div className="nav-group-divider" aria-hidden="true" />
          )}
          {group.items.map((item) =>
            item.kind === 'link' ? renderNavLink(item) : renderDrawer(item)
          )}
        </section>
      ))}
    </nav>
  );
}

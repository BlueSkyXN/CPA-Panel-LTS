import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { BlockerFunction, Location } from 'react-router';
import { NavigationType, useBlocker, useLocation } from 'react-router';
import { useNotificationStore } from '@/stores';
import { registerSessionLeaveCheck } from '@/services/connectionSession';

type ConfirmationVariant = 'danger' | 'primary' | 'secondary';

export type UnsavedChangesDialog = {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
  variant?: ConfirmationVariant;
};

export type UseUnsavedChangesGuardOptions = {
  enabled?: boolean;
  shouldBlock: boolean | BlockerFunction;
  /** 保存期间仍拦截导航，但不允许用丢弃确认替换正在处理的对话框。 */
  discardDisabled?: boolean;
  dialog: UnsavedChangesDialog;
};

export function guardDocumentExit(
  target: EventTarget,
  enabled: boolean,
  shouldBlock: UseUnsavedChangesGuardOptions['shouldBlock'],
  currentLocation: Location
) {
  if (!enabled) return;
  // A document exit leaves every app route, even when reloading the same URL.
  // An empty pathname represents no in-app destination for route-aware predicates.
  const dirty =
    typeof shouldBlock === 'function'
      ? shouldBlock({
          currentLocation,
          nextLocation: { pathname: '', search: '', hash: '', state: null, key: '' },
          historyAction: NavigationType.Pop,
        })
      : shouldBlock;
  if (!dirty) return;

  const confirmExit = (event: Event) => {
    event.preventDefault();
    // Legacy browsers also require a non-empty returnValue on BeforeUnloadEvent.
    (event as BeforeUnloadEvent).returnValue = '1';
  };
  target.addEventListener('beforeunload', confirmExit);
  return () => target.removeEventListener('beforeunload', confirmExit);
}

export function handleBlockedNavigation(
  blocker: Extract<ReturnType<typeof useBlocker>, { state: 'blocked' }>,
  dialog: UnsavedChangesDialog,
  discardDisabled = false
) {
  if (discardDisabled) {
    blocker.reset();
    return;
  }
  useNotificationStore.getState().showConfirmation({
    ...dialog,
    variant: dialog.variant ?? 'danger',
    onConfirm: () => blocker.proceed(),
    onCancel: () => blocker.reset(),
  });
}

export function useUnsavedChangesGuard(options: UseUnsavedChangesGuardOptions) {
  const { enabled = true, shouldBlock, dialog, discardDisabled = false } = options;
  const lastBlockedRef = useRef<string>('');
  const allowNextNavigationUntilRef = useRef(0);
  const allowNextNavigationKeyRef = useRef('');
  const location = useLocation();
  useEffect(() => registerSessionLeaveCheck(() => enabled && (typeof shouldBlock === 'boolean' ? shouldBlock : shouldBlock({
    currentLocation: location, nextLocation: { ...location, pathname: '/login' }, historyAction: 'REPLACE' as Parameters<BlockerFunction>[0]['historyAction'],
  }))), [enabled, shouldBlock, location]);

  useEffect(
    () => (typeof window !== 'undefined' ? guardDocumentExit(window, enabled, shouldBlock, location) : undefined),
    [enabled, shouldBlock, location]
  );

  const allowNextNavigation = useCallback(() => {
    // Allow one programmatic navigation after successful save.
    // A short window is used to avoid stale flags lingering when no navigation happens.
    allowNextNavigationUntilRef.current = Date.now() + 2_000;
    allowNextNavigationKeyRef.current = '';
  }, []);

  const allowNavigationTo = useCallback((nextLocationKey: string) => {
    allowNextNavigationUntilRef.current = Date.now() + 2_000;
    allowNextNavigationKeyRef.current = nextLocationKey;
  }, []);

  const shouldBlockFunction = useCallback<BlockerFunction>(
    (args) => {
      if (!enabled) return false;
      const now = Date.now();

      if (allowNextNavigationUntilRef.current > now) {
        const nextKey = `${args.nextLocation.pathname}${args.nextLocation.search}${args.nextLocation.hash}`;
        if (!allowNextNavigationKeyRef.current) {
          allowNextNavigationKeyRef.current = nextKey;
        }
        if (allowNextNavigationKeyRef.current === nextKey) {
          return false;
        }
      } else if (allowNextNavigationUntilRef.current !== 0) {
        allowNextNavigationUntilRef.current = 0;
        allowNextNavigationKeyRef.current = '';
      }

      return typeof shouldBlock === 'function' ? shouldBlock(args) : shouldBlock;
    },
    [enabled, shouldBlock]
  );

  const blocker = useBlocker(shouldBlockFunction);

  useEffect(() => {
    if (allowNextNavigationUntilRef.current === 0) return;
    allowNextNavigationUntilRef.current = 0;
    allowNextNavigationKeyRef.current = '';
  }, [location.key]);

  const blockedKey = useMemo(() => {
    if (blocker.state !== 'blocked' || !blocker.location) return '';
    return `${blocker.location.pathname}${blocker.location.search}${blocker.location.hash}`;
  }, [blocker.location, blocker.state]);

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      lastBlockedRef.current = '';
      return;
    }

    if (!blockedKey || lastBlockedRef.current === blockedKey) {
      return;
    }
    lastBlockedRef.current = discardDisabled ? '' : blockedKey;
    handleBlockedNavigation(blocker, dialog, discardDisabled);
  }, [blockedKey, blocker, dialog, discardDisabled]);

  return { allowNextNavigation, allowNavigationTo };
}

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { Button } from '@/components/ui/Button';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { AnalyticsLayout, AnalyticsPageHeader } from '@/pages/AnalyticsLayout';
import shared from '@/pages/AnalyticsPage.module.scss';
import { ltsExtensionClient } from '@/services/api/client';
import { fetchLiveRequests } from '@/services/api/liveRequests';
import { getConnectionFrameElement } from '@/services/connectionRuntime';
import { useAuthStore } from '@/stores/useAuthStore';
import { LiveSnapshotView } from './LiveSnapshotView';
import { createMonitor, initialState } from './monitor';
import styles from './LiveRequestsPage.module.scss';

export default function LiveRequestsPage() {
  const generation = useAuthStore(() => ltsExtensionClient.getConnectionGeneration());
  return (
    <AnalyticsLayout>
      <Workspace key={generation} generation={generation} />
    </AnalyticsLayout>
  );
}

function Workspace({ generation }: { generation: number }) {
  const { t, i18n } = useTranslation();
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const current = usePageTransitionLayer()?.isCurrentLayer ?? true;
  const [state, setState] = useState(initialState);
  const [monitor] = useState(() =>
    createMonitor((signal) => fetchLiveRequests(generation, signal), setState)
  );

  useEffect(() => {
    if (!connected || !current) return;
    // 切换常驻实例只会改变 iframe 的 data-active，文档自身可能仍然可见。
    const frame = getConnectionFrameElement();
    const update = () =>
      monitor.setVisible(!document.hidden && frame?.getAttribute('data-active') !== 'false');
    const observer = frame ? new MutationObserver(update) : undefined;
    if (frame) observer?.observe(frame, { attributes: true, attributeFilter: ['data-active'] });
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      document.removeEventListener('visibilitychange', update);
      observer?.disconnect();
      monitor.setVisible(false);
    };
  }, [connected, current, monitor]);

  const { visible, paused, loading, snapshot, error } = state;
  const active = connected && current && visible;
  useHeaderRefresh(monitor.refresh, active);
  const status = !connected
    ? 'offline'
    : !active
      ? 'hidden'
      : error
        ? 'stopped'
        : paused
          ? 'paused'
          : !snapshot
            ? 'loading'
            : 'live';
  return (
    <div className={styles.workspace} data-testid="live-requests">
      <AnalyticsPageHeader
        title={t('live_requests.title')}
        description={t('live_requests.description')}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              data-testid="live-toggle"
              aria-pressed={paused}
              disabled={!active || !!error}
              onClick={monitor.toggle}
            >
              {t(paused ? 'live_requests.resume' : 'live_requests.pause')}
            </Button>
            <Button
              type="button"
              data-testid="live-refresh"
              disabled={!active}
              aria-disabled={loading}
              aria-busy={loading}
              onClick={loading ? undefined : monitor.refresh}
            >
              {t('live_requests.refresh')}
            </Button>
          </>
        }
      >
        <div className={shared.statusRow}>
          <span
            className={shared.statusBadge}
            role="status"
            data-testid="live-status"
            data-enabled={status === 'live'}
          >
            {t(`live_requests.status.${status}`)}
          </span>
          {snapshot && connected && (
            <span className={styles.note}>
              {t('live_requests.sampled')}{' '}
              <time dateTime={snapshot.sampled_at}>
                {new Date(snapshot.sampled_at).toLocaleString(i18n.language)}
              </time>
            </span>
          )}
          <details className={shared.scopeNote}>
            <summary>{t('live_requests.scope')}</summary>
            <p>{t('live_requests.measurements')}</p>
          </details>
        </div>
      </AnalyticsPageHeader>
      {connected && error && (
        <div role="alert" data-testid="live-error" className={styles.warning}>
          {t(`live_requests.error.${error}`)}
        </div>
      )}
      {connected && snapshot && <LiveSnapshotView snapshot={snapshot} />}
    </div>
  );
}

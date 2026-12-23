import {
  InvalidLiveSnapshot,
  type LiveRequest,
  type LiveSnapshot,
} from '@/services/api/liveRequests';
import { isRecord } from '@/utils/helpers';

export const observationSeconds = 30;

export function observation(row: LiveRequest) {
  const threshold = observationSeconds * 1000;
  if (row.stage === 'streaming') {
    return row.last_activity_ms !== undefined && row.last_activity_ms >= threshold
      ? 'quiet'
      : undefined;
  }
  // 总耗时覆盖此前的排队和尝试，不能把它当作当前阶段的持续时间。
  return row.elapsed_ms >= threshold ? 'long' : undefined;
}

export type MonitorState = {
  visible: boolean;
  paused: boolean;
  loading: boolean;
  snapshot?: LiveSnapshot;
  error?: 'unsupported' | 'invalid' | 'failed';
};

export const initialState: MonitorState = { visible: false, paused: false, loading: false };

export function createMonitor(
  load: (signal: AbortSignal) => Promise<LiveSnapshot | null>,
  publish: (state: MonitorState) => void
) {
  let state = initialState;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  let restart = false;

  function update(patch: Partial<MonitorState>) {
    state = { ...state, ...patch };
    publish(state);
  }

  function stop() {
    clearTimeout(timer);
    restart = false;
    pending?.abort();
  }

  async function refresh() {
    if (!state.visible) return;
    if (pending) {
      // 中止后立即恢复时，先等旧请求结束再发下一次。
      if (pending.signal.aborted) restart = true;
      return;
    }
    clearTimeout(timer);
    const controller = new AbortController();
    pending = controller;
    update({ loading: true });
    try {
      const snapshot = await load(controller.signal);
      if (controller.signal.aborted || !snapshot) return;
      update({ snapshot, loading: false, error: undefined });
      if (!state.paused && state.visible) timer = setTimeout(refresh, 2000);
    } catch (error) {
      if (controller.signal.aborted) return;
      const unsupported = isRecord(error) && [404, 405, 501].includes(Number(error.status));
      update({
        loading: false,
        snapshot: undefined,
        error: unsupported
          ? 'unsupported'
          : error instanceof InvalidLiveSnapshot
            ? 'invalid'
            : 'failed',
      });
    } finally {
      pending = undefined;
      if (restart) {
        restart = false;
        void refresh();
      }
    }
  }

  function setVisible(visible: boolean) {
    if (state.visible === visible) return;
    if (!visible) stop();
    update({ visible, loading: false });
    if (visible && !state.paused && !state.error) void refresh();
  }

  function toggle() {
    if (state.paused) {
      update({ paused: false });
      if (!state.error) void refresh();
    } else {
      stop();
      update({ paused: true, loading: false });
    }
  }

  return { setVisible, toggle, refresh };
}

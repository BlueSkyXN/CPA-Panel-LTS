export interface OAuthAttempt {
  signal: AbortSignal;
  isCurrent: () => boolean;
  isPolling: () => boolean;
  invalidate: () => void;
  schedule: (callback: () => void, delay: number) => void;
  poll: <T>(
    request: () => Promise<T>,
    onResult: (result: T) => boolean,
    onError: (error: unknown) => void,
    delay: number
  ) => void;
}

interface Scheduler {
  setTimeout: (callback: () => void, delay: number) => number;
  clearTimeout: (timer: number) => void;
}

// Copilot 设备码：auth-url 首包已带 user_code 时直接展示，只有缺失才向插件
// login-info 补查；补查为空不覆盖已有展示，也不会把设备码清空。
export function needsCopilotLoginInfo(startUserCode: string | undefined): boolean {
  return !startUserCode?.trim();
}

export function resolveCopilotUserCode(
  startUserCode: string | undefined,
  infoUserCode: string | undefined
): string | undefined {
  return startUserCode?.trim() || infoUserCode?.trim() || undefined;
}

// 每个 provider 只持有一次尝试和一个定时任务；失效后，已发请求也不能再写回。
export function createOAuthAttempts(scheduler: Scheduler) {
  const attempts = new Map<string, OAuthAttempt>();

  const begin = (provider: string): OAuthAttempt => {
    attempts.get(provider)?.invalidate();
    let timer: number | undefined;
    let polling = false;
    const controller = new AbortController();
    const attempt: OAuthAttempt = {
      signal: controller.signal,
      isCurrent: () => attempts.get(provider) === attempt,
      isPolling: () => polling && attempt.isCurrent(),
      invalidate: () => {
        polling = false;
        controller.abort();
        if (timer !== undefined) scheduler.clearTimeout(timer);
        timer = undefined;
        if (attempt.isCurrent()) attempts.delete(provider);
      },
      schedule: (callback, delay) => {
        if (!attempt.isCurrent()) return;
        if (timer !== undefined) scheduler.clearTimeout(timer);
        timer = scheduler.setTimeout(() => {
          timer = undefined;
          if (attempt.isCurrent()) callback();
        }, delay);
      },
      poll: (request, onResult, onError, delay) => {
        if (!attempt.isCurrent() || polling) return;
        polling = true;
        const tick = async () => {
          try {
            const result = await request();
            if (!attempt.isCurrent()) return;
            if (onResult(result)) attempt.schedule(() => void tick(), delay);
            else polling = false;
          } catch (error: unknown) {
            if (!attempt.isCurrent()) return;
            polling = false;
            onError(error);
          }
        };
        attempt.schedule(() => void tick(), delay);
      },
    };
    attempts.set(provider, attempt);
    return attempt;
  };

  return {
    begin,
    get: (provider: string) => attempts.get(provider),
    invalidateAll: () => {
      for (const attempt of attempts.values()) attempt.invalidate();
    },
  };
}

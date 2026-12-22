import type { CodexRateLimitInfo, CodexReserveStatus, CodexUsagePayload } from '@/types/quota';
import { isRecord } from '@/utils/helpers';
import { codexWindowResetMs } from '@/utils/quota/formatters';
import { normalizeNumberValue, normalizePlanType } from '@/utils/quota/parsers';

export const PREMIUM_CODEX_PLAN_TYPES = new Set(['pro', 'prolite', 'pro-lite', 'pro_lite']);

const windows = (limit?: CodexRateLimitInfo | null) => [
  limit?.primary_window ?? limit?.primaryWindow,
  limit?.secondary_window ?? limit?.secondaryWindow,
];

function personalPlan(value: unknown) {
  const plan = normalizePlanType(value);
  if (plan === 'plus' || plan === 'pro') return plan;
  return plan && PREMIUM_CODEX_PLAN_TYPES.has(plan) ? 'pro_lite' : null;
}

type ReserveSnapshot = {
  reserveStatus: CodexReserveStatus | null;
  reserveExpiresAt?: number;
};

// 只解释本次额度快照，实际派发资格仍由 Core 在请求时核对。
export function codexReserveSnapshot(
  payload: CodexUsagePayload,
  snapshotAt = Date.now(),
  credential?: { planType: string | null; accountId: string | null; userId: string | null }
): ReserveSnapshot {
  const additional = payload.additional_rate_limits ?? payload.additionalRateLimits;
  const banner = payload.rate_limit_upsell?.banner_type === 'luna_reserve';
  const rows = Array.isArray(additional)
    ? additional.filter((row) => (row?.limit_name ?? row?.limitName) === 'gpt-reserve')
    : [];
  if (!rows.length && !banner) return { reserveStatus: null };
  const unknown = { reserveStatus: 'unknown' } as const;
  if (rows.length !== 1) return unknown;
  // 套餐标签可用文件值补全，Reserve 判定需要本次响应中的身份和个人套餐。
  const plan = personalPlan(payload.plan_type ?? payload.planType);
  const account = payload.account_id ?? payload.accountId;
  const user = payload.user_id ?? payload.userId;
  if (!plan || typeof account !== 'string' || !account.trim() || typeof user !== 'string' || !user.trim()) {
    return unknown;
  }
  if (
    credential &&
    (credential.accountId !== account ||
      (credential.userId && credential.userId !== user) ||
      (credential.planType && personalPlan(credential.planType) !== plan))
  ) return unknown;
  const row = rows[0];
  if ((row.metered_feature ?? row.meteredFeature) !== 'base_model_inference') return unknown;
  const ordinary = payload.rate_limit ?? payload.rateLimit;
  const reserve = row.rate_limit ?? row.rateLimit;
  const ordinaryReached = ordinary?.limit_reached ?? ordinary?.limitReached;
  const reached = reserve?.limit_reached ?? reserve?.limitReached;
  if (typeof ordinary?.allowed !== 'boolean') return unknown;
  if (
    ordinaryReached != null &&
    (typeof ordinaryReached !== 'boolean' || ordinaryReached === ordinary.allowed)
  ) return unknown;

  let reserveExpiresAt: number | undefined;
  for (const window of [...windows(ordinary), ...windows(reserve)]) {
    if (window == null) continue;
    if (!isRecord(window)) return unknown;
    const ms = codexWindowResetMs(window, snapshotAt);
    if (ms === null) return unknown;
    if (ms === undefined) continue;
    if (ms <= snapshotAt) return { reserveStatus: 'expired' };
    reserveExpiresAt = Math.min(reserveExpiresAt ?? ms, ms);
  }
  if (ordinary.allowed) return { reserveStatus: 'standby', reserveExpiresAt };
  if (typeof reserve?.allowed !== 'boolean' || typeof reached !== 'boolean' || reached === reserve.allowed) {
    return unknown;
  }
  if (!reserve.allowed) return { reserveStatus: 'exhausted', reserveExpiresAt };
  if (!banner) return unknown;
  for (const window of windows(reserve)) {
    const raw = window?.used_percent ?? window?.usedPercent;
    if (raw == null) continue;
    const used = normalizeNumberValue(raw);
    if (used === null || used >= 100 || used < 0) return unknown;
  }
  return { reserveStatus: 'available', reserveExpiresAt };
}

export function codexReserveStatus(payload: CodexUsagePayload, now?: number): CodexReserveStatus | null {
  return codexReserveSnapshot(payload, now).reserveStatus;
}

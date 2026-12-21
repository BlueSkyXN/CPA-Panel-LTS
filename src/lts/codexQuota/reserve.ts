import type { CodexReserveStatus, CodexUsagePayload } from '@/types/quota';

// Only describe the quota snapshot already returned to the panel. Core checks
// identity and eligibility separately when an inference request is admitted.
export function codexReserveStatus(payload: CodexUsagePayload): CodexReserveStatus | null {
  const additional = payload.additional_rate_limits ?? payload.additionalRateLimits;
  const banner = payload.rate_limit_upsell?.banner_type === 'luna_reserve';
  const rows = Array.isArray(additional)
    ? additional.filter((row) => (row?.limit_name ?? row?.limitName) === 'gpt-reserve')
    : [];
  if (!rows.length && !banner) return null;
  if (rows.length !== 1) return 'unknown';
  const row = rows[0];
  if ((row.metered_feature ?? row.meteredFeature) !== 'base_model_inference') return 'unknown';
  const reserve = row.rate_limit ?? row.rateLimit;
  const reached = reserve?.limit_reached ?? reserve?.limitReached;
  const windows = [
    reserve?.primary_window ?? reserve?.primaryWindow,
    reserve?.secondary_window ?? reserve?.secondaryWindow,
  ];
  if (reached === true || windows.some((w) => Number(w?.used_percent ?? w?.usedPercent) >= 100)) {
    return 'exhausted';
  }
  const ordinary = (payload.rate_limit ?? payload.rateLimit)?.allowed;
  if (ordinary === true) return 'standby';
  if (ordinary === false && banner && reserve?.allowed === true && reached === false) {
    return 'available';
  }
  return 'unknown';
}

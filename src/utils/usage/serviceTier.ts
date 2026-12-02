export type DisplayServiceTier = 'fast' | 'std' | 'ultrafast';
export type ServiceTierFlow = DisplayServiceTier | 'fast_to_std' | 'std_to_fast';

export const SERVICE_TIER_FLOWS: readonly ServiceTierFlow[] = [
  'ultrafast', 'fast', 'std', 'fast_to_std', 'std_to_fast',
];

export function isServiceTierFlow(value: unknown): value is ServiceTierFlow {
  return SERVICE_TIER_FLOWS.some((flow) => flow === value);
}

export type ServiceTierEvidence = 'effective' | 'response' | 'outbound' | 'request' | 'assumed';

export interface ServiceTierValues {
  serviceTier?: unknown;
  requestServiceTier?: unknown;
  outboundServiceTier?: unknown;
  responseServiceTier?: unknown;
  effectiveServiceTier?: unknown;
}

export interface ResolvedServiceTier {
  tier: DisplayServiceTier;
  evidence: ServiceTierEvidence;
  rawRequest: string | null;
  rawOutbound: string | null;
  rawResponse: string | null;
  rawEffective: string | null;
}

// 与请求明细的箭头一致：客户端请求档位 → 按现有证据解析的生效档位。
export function serviceTierFlow(resolved: ResolvedServiceTier): ServiceTierFlow {
  const request = classifyServiceTier(resolved.rawRequest);
  if (request === 'fast' && resolved.tier === 'std') return 'fast_to_std';
  if (request === 'std' && resolved.tier === 'fast') return 'std_to_fast';
  return resolved.tier;
}

export function normalizeServiceTier(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // Go strings.TrimSpace and the Codex translators use the Unicode White_Space property.
  const trimmed = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  return trimmed || null;
}

export function classifyServiceTier(value: unknown, includeUltrafast = true): DisplayServiceTier | null {
  const normalized = normalizeServiceTier(value)?.toLowerCase();
  if (includeUltrafast && normalized === 'ultrafast') return 'ultrafast';
  if (normalized === 'priority' || normalized === 'fast') return 'fast';
  if (normalized === 'standard' || normalized === 'default') return 'std';
  return null;
}

export function resolveServiceTier(values: ServiceTierValues, includeRequestedUltrafast = true): ResolvedServiceTier {
  const rawEffective = normalizeServiceTier(values.effectiveServiceTier);
  const rawResponse = normalizeServiceTier(values.responseServiceTier);
  const rawOutbound = normalizeServiceTier(values.outboundServiceTier);
  const rawRequest =
    normalizeServiceTier(values.requestServiceTier) ?? normalizeServiceTier(values.serviceTier);

  if (includeRequestedUltrafast && rawRequest?.toLowerCase() === 'ultrafast') {
    return { tier: 'ultrafast', evidence: 'request', rawRequest, rawOutbound, rawResponse, rawEffective };
  }
  // Only the client can select the UF accounting class. Other requests keep the FAST/STD evidence order.
  const effectiveTier = classifyServiceTier(rawEffective, false);
  if (effectiveTier) {
    const responseTier = classifyServiceTier(rawResponse, false);
    const outboundTier = classifyServiceTier(rawOutbound, false);
    return {
      tier: effectiveTier,
      evidence:
        responseTier === effectiveTier
          ? 'response'
          : rawResponse === null && outboundTier === effectiveTier
            ? 'outbound'
            : 'effective',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  // A present but unrecognized effective tier is the highest-authority
  // evidence available. Do not let lower-priority response or request values
  // turn a future/unknown tier into a Fast estimate.
  if (rawEffective && rawEffective.toLowerCase() !== 'ultrafast') {
    return {
      tier: 'std',
      evidence: 'assumed',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  const responseTier = classifyServiceTier(rawResponse, false);
  if (responseTier) {
    return {
      tier: responseTier,
      evidence: 'response',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  // A non-empty, unrecognized response is authoritative evidence that the
  // request-side intent cannot safely determine the billed tier.
  if (rawResponse) {
    return {
      tier: 'std',
      evidence: 'assumed',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  const outboundTier = classifyServiceTier(rawOutbound, false);
  if (outboundTier) {
    return {
      tier: outboundTier,
      evidence: 'outbound',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  if (rawOutbound) {
    return {
      tier: 'std',
      evidence: 'assumed',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  const requestTier = classifyServiceTier(rawRequest, false);
  if (requestTier) {
    return {
      tier: requestTier,
      evidence: 'request',
      rawRequest,
      rawOutbound,
      rawResponse,
      rawEffective,
    };
  }

  return {
    tier: 'std',
    evidence: 'assumed',
    rawRequest,
    rawOutbound,
    rawResponse,
    rawEffective,
  };
}

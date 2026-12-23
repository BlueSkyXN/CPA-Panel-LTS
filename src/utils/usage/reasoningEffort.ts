export function normalizeReasoningEffort(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export interface ReasoningObservation {
  version: 1;
  effort?: 'present' | 'absent';
  tokens?: 'present' | 'absent' | 'invalid';
}

// Only a wire observation can distinguish a reported zero from the historical
// compatibility counter. A positive historical counter is useful on its own.
export function readReasoningObservation(
  value: unknown,
  effort: unknown,
  count: unknown
): ReasoningObservation | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const o = value as Record<string, unknown>;
  if (o.version !== 1 || (o.effort === undefined && o.tokens === undefined)) return;
  if (o.effort !== undefined) {
    if (o.effort !== 'absent' && o.effort !== 'present') return;
    if ((o.effort === 'present') !== !!normalizeReasoningEffort(effort)) return;
  }
  if (o.tokens !== undefined) {
    if (o.tokens !== 'absent' && o.tokens !== 'invalid' && o.tokens !== 'present') return;
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return;
    if (o.tokens !== 'present' && count !== 0) return;
  }
  return { version: 1, effort: o.effort, tokens: o.tokens };
}

export function observedReasoningTokens(count: unknown, observation?: ReasoningObservation): number | null {
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
  return count > 0 || observation?.tokens === 'present' ? count : null;
}

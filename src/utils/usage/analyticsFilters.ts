import type { UsageQueryFilter, UsageQueryIdentity } from '@/types/usageQuery';
import type { CredentialInfo } from '@/types/sourceInfo';
import { isRecord } from '@/utils/helpers';
import { normalizeAuthIndex, normalizeUsageSourceId, type UsageDetail } from '@/utils/usage';
import { resolveSourceDisplay, type SourceInfoMap } from '@/utils/sourceResolver';
import { resolveUsageDetailServiceTier } from './pricing/usagePricing';
import { isServiceTierFlow, serviceTierFlow, type ServiceTierFlow } from './serviceTier';
import { normalizeReasoningEffort, readReasoningObservation } from './reasoningEffort';

export interface AnalyticsSourceSelection {
  value: string;
  label: string;
  identities: UsageQueryIdentity[];
}

export interface AnalyticsFilters {
  model?: string;
  source?: AnalyticsSourceSelection;
  tier?: ServiceTierFlow;
  effort?: string;
  effortDefault?: true;
}

export interface AnalyticsFilterOptions {
  models: string[];
  identities: UsageQueryIdentity[];
  efforts?: string[];
  has_default_effort?: boolean;
}

const identityKey = (identity: UsageQueryIdentity) =>
  JSON.stringify([identity.source, identity.auth_index]);

export function normalizedAnalyticsIdentity(identity: UsageQueryIdentity): UsageQueryIdentity {
  return { source: normalizeUsageSourceId(identity.source), auth_index: identity.auth_index };
}

export function buildAnalyticsSources(
  identities: UsageQueryIdentity[],
  sourceInfo: SourceInfoMap,
  authFiles: Map<string, CredentialInfo>
): AnalyticsSourceSelection[] {
  const sources = new Map<string, AnalyticsSourceSelection>();
  for (const raw of identities) {
    const identity = normalizedAnalyticsIdentity(raw);
    const info = resolveSourceDisplay(identity.source, identity.auth_index, sourceInfo, authFiles);
    const value = info.identityKey ?? `source:${identity.source}`;
    const existing = sources.get(value);
    if (existing) {
      if (!existing.identities.some((item) => identityKey(item) === identityKey(identity)))
        existing.identities.push(identity);
    } else {
      sources.set(value, { value, label: info.displayName, identities: [identity] });
    }
  }
  const labels = new Map<string, number>();
  for (const source of sources.values())
    labels.set(source.label, (labels.get(source.label) ?? 0) + 1);
  return [...sources.values()]
    .map((source) => ({
      ...source,
      label:
        (labels.get(source.label) ?? 0) > 1
          ? `${source.label} · ${source.identities.map((id) => id.auth_index || id.source).join(', ')}`
          : source.label,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function analyticsQueryFilter(
  filters: AnalyticsFilters,
  options: AnalyticsFilterOptions = { models: [], identities: [] }
): { filter: UsageQueryFilter; empty: boolean } {
  const filter: UsageQueryFilter = {};
  if (filters.model !== undefined) filter.model = filters.model;
  if (filters.tier !== undefined) filter.tier_flow = filters.tier;
  if (filters.effortDefault) {
    if (!options.has_default_effort) return { filter, empty: true };
    filter.effort_default = true;
  } else if (filters.effort !== undefined) {
    filter.effort = filters.effort.trim().toLowerCase();
    if (filter.effort === '' && options.has_default_effort) filter.effort_default = false;
  }
  if (filters.source) {
    const selected = new Set(filters.source.identities.map(identityKey));
    filter.identities = options.identities.filter((id) =>
      selected.has(identityKey(normalizedAnalyticsIdentity(id)))
    );
    if (!filter.identities.length) return { filter, empty: true };
  }
  return { filter, empty: false };
}

export function matchesAnalyticsFilters(detail: UsageDetail, filters: AnalyticsFilters): boolean {
  if (filters.model !== undefined && detail.__modelName !== filters.model) return false;
  if (filters.tier !== undefined && serviceTierFlow(resolveUsageDetailServiceTier(detail)) !== filters.tier)
    return false;
  if (filters.effortDefault || filters.effort !== undefined) {
    const observation = readReasoningObservation(
      detail.reasoning_observation, detail.reasoning_effort, detail.tokens?.reasoning_tokens
    );
    if (Boolean(filters.effortDefault) !== (observation?.effort === 'absent')) return false;
    if (filters.effort !== undefined &&
        (normalizeReasoningEffort(detail.reasoning_effort)?.toLowerCase() ?? '') !== filters.effort.trim().toLowerCase())
      return false;
  }
  return (
    !filters.source ||
    filters.source.identities.some(
      (id) =>
        id.source === detail.source &&
        id.auth_index === (normalizeAuthIndex(detail.auth_index) ?? '')
    )
  );
}

export function legacyAnalyticsOptions(usage: unknown): AnalyticsFilterOptions {
  const models = new Set<string>();
  const identities = new Map<string, UsageQueryIdentity>();
  const efforts = new Set<string>();
  let hasDefaultEffort = false;
  if (isRecord(usage) && isRecord(usage.apis)) {
    for (const api of Object.values(usage.apis)) {
      if (!isRecord(api) || !isRecord(api.models)) continue;
      for (const [model, data] of Object.entries(api.models)) {
        if (!isRecord(data) || !Array.isArray(data.details)) continue;
        for (const detail of data.details) {
          if (!isRecord(detail) || typeof detail.timestamp !== 'string') continue;
          models.add(model);
          const effort = normalizeReasoningEffort(
            detail.reasoning_effort ?? detail.reasoningEffort ?? detail.ReasoningEffort
          );
          const observation = readReasoningObservation(
            detail.reasoning_observation, effort,
            isRecord(detail.tokens) ? detail.tokens.reasoning_tokens : undefined
          );
          if (observation?.effort === 'absent') hasDefaultEffort = true;
          else efforts.add(effort?.toLowerCase() ?? '');
          const identity = {
            source: typeof detail.source === 'string' ? detail.source : '',
            auth_index:
              normalizeAuthIndex(detail.auth_index ?? detail.authIndex ?? detail.AuthIndex) ?? '',
          };
          identities.set(identityKey(identity), identity);
        }
      }
    }
  }
  return {
    models: [...models].sort(), identities: [...identities.values()], efforts: [...efforts].sort(),
    ...(hasDefaultEffort && { has_default_effort: true }),
  };
}

export function readAnalyticsNavigationState(state: unknown): AnalyticsFilters | null {
  if (!isRecord(state) || !isRecord(state.analyticsFilters)) return null;
  const filters = state.analyticsFilters;
  if (filters.model !== undefined && typeof filters.model !== 'string') return null;
  if (filters.tier !== undefined && !isServiceTierFlow(filters.tier)) return null;
  if (filters.effort !== undefined && typeof filters.effort !== 'string') return null;
  if (filters.effortDefault !== undefined && (filters.effortDefault !== true || filters.effort !== undefined))
    return null;
  if (filters.source !== undefined) {
    const source = filters.source;
    if (
      !isRecord(source) ||
      typeof source.value !== 'string' ||
      typeof source.label !== 'string' ||
      !Array.isArray(source.identities) ||
      source.identities.length === 0 ||
      !source.identities.every(
        (id) => isRecord(id) && typeof id.source === 'string' && typeof id.auth_index === 'string'
      )
    )
      return null;
  }
  return filters as unknown as AnalyticsFilters;
}

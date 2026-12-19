import {
  resolveCacheWriteUnitPrice,
  splitUsageTokensForCost,
  type UsageCostTokenSplit,
  type UsageTokenFields,
} from '../cacheTokens';
import { normalizePersistedModelPrices } from '../modelPrices';
import type { ResolvedServiceTier } from '../serviceTier';
import {
  PRICE_CATALOG,
  PRICE_CURRENCY,
  standardPricingAsOf,
  ultrafastMultiplier,
  type FastPricing,
  type LongContextPricing,
  type PriceCatalogEntry,
  type StandardPricing,
  type TokenRates,
} from './catalog';

export {
  LONG_CONTEXT_INPUT_TOKEN_THRESHOLD,
  OPENAI_CATALOG_AS_OF,
  OPENAI_PRICING_SOURCE_URL,
  PRICE_CATALOG,
  PRICE_CATALOG_AS_OF,
  PRICE_CATALOG_VERSION,
  PRICE_CURRENCY,
  standardPricingAsOf,
  ZAI_CATALOG_AS_OF,
  ZAI_PRICING_SOURCE_URL,
} from './catalog';
export type {
  FastPricing,
  LongContextPricing,
  PriceCatalogEntry,
  ScheduledRateChange,
  StandardPricing,
  TokenRates,
} from './catalog';

/** Pure, storage-free pricing v3 contract. All rates are USD per one million tokens. */
export const PRICE_PROFILE_SCHEMA_VERSION = 3 as const;
export const PRICE_PROFILE_V3 = PRICE_PROFILE_SCHEMA_VERSION;
export const TOKENS_PER_MILLION = 1_000_000;

/** Import ceilings prevent corrupt or nonsensical user profiles from becoming trusted. */
export const MAX_RATE_PER_MILLION = 1_000_000;
export const MAX_FAST_MULTIPLIER = 1_000;
export const MAX_LONG_CONTEXT_THRESHOLD = 10_000_000;

/** Editable custom Fast card. It must select one pricing strategy. */
export type FastOverride = FastPricing;

export interface PriceOverride {
  standard: StandardPricing;
  fast?: FastOverride;
}

export type GptLongContextAssumption = 'auto' | 'shortOnly';

export type FastLongContextAssumption = 'allow' | 'official';

export interface PriceProfileAssumptions {
  historicalPricing: 'current';
  unknownServiceTier: 'standard';
  /**
   * 'auto' keeps the threshold-driven long/short band switch for GPT-series
   * models; 'shortOnly' prices every GPT request against the standard short
   * rates. Provider-branded long bands (for example grok) are never affected.
   */
  gptLongContext: GptLongContextAssumption;
  /**
   * 'allow' (default) estimates Fast/Priority long-context requests with the
   * model's long-context band even when an entry marks the Fast tier as
   * long-context unsupported; 'official' re-applies that per-entry restriction
   * for presets and custom overrides alike.
   */
  fastLongContext: FastLongContextAssumption;
}

/** A profile holds only user intent; immutable preset catalog cards stay external. */
export interface PriceProfileV3 {
  schemaVersion: typeof PRICE_PROFILE_SCHEMA_VERSION;
  currency: typeof PRICE_CURRENCY;
  assumptions: PriceProfileAssumptions;
  aliases: Record<string, string>;
  overrides: Record<string, PriceOverride>;
}

export type CostEstimateStatus = 'priced' | 'unmatched' | 'unsupported';
export type CostEstimateWarning = 'fallbackStandard' | 'requestedEstimate' | 'assumedStandard';
export type ModelMatch = 'custom' | 'preset' | 'alias' | 'none';
export type ContextBand = 'short' | 'long';

export interface CostEstimate {
  amount: number | null;
  status: CostEstimateStatus;
  modelMatch: ModelMatch;
  tier: ResolvedServiceTier;
  contextBand: ContextBand;
  rates: TokenRates | null;
  warnings: CostEstimateWarning[];
  modelName: string;
  resolvedModel: string | null;
  tokenSplit: UsageCostTokenSplit;
}

export interface ResolvedPrice {
  modelName: string;
  resolvedModel: string | null;
  modelMatch: ModelMatch;
  standard: StandardPricing | null;
  fast: FastPricing | FastOverride | null;
  usesCustomOverride: boolean;
}

export interface PriceProfileNormalization {
  profile: PriceProfileV3;
  warnings: string[];
}

export interface PriceProfileImportPreflight extends PriceProfileNormalization {
  valid: boolean;
  errors: string[];
}

export interface PricingCoverageInput {
  modelName: string;
  tokenCount: number;
  estimate: CostEstimate;
  /** 查询分类已累计的请求数；未提供时仍表示单条记录。 */
  requestCount?: number;
}

export interface PricingCoverage {
  totalRequests: number;
  pricedRequests: number;
  unmatchedRequests: number;
  unsupportedRequests: number;
  totalTokens: number;
  pricedTokens: number;
  totalModels: number;
  pricedModels: number;
  estimatedAmount: number;
  assumedTierRequests: number;
  pricedRequestRatio: number;
  pricedTokenRatio: number;
  pricedModelRatio: number;
}

export interface LocalEstimateCoverageDisplay {
  requestPercent: number | null;
  tokenPercent: number | null;
}

export type ApiFastPolicyDisplay =
  | { kind: 'none'; multiplier: null }
  | { kind: 'official-multiplier'; multiplier: number }
  | { kind: 'custom-multiplier'; multiplier: number }
  | { kind: 'explicit-rates'; multiplier: null };

export const isLocalEstimateComplete = (coverage: PricingCoverage): boolean =>
  (coverage.totalRequests > 0 || coverage.totalTokens > 0 || coverage.totalModels > 0) &&
  coverage.pricedRequests === coverage.totalRequests &&
  coverage.pricedTokens === coverage.totalTokens &&
  coverage.pricedModels === coverage.totalModels;

export const hasPricingAnomaly = (
  coverage: PricingCoverage,
  warnings: readonly CostEstimateWarning[] = []
): boolean =>
  coverage.unmatchedRequests > 0 ||
  coverage.unsupportedRequests > 0 ||
  coverage.pricedRequests < coverage.totalRequests ||
  coverage.pricedTokens < coverage.totalTokens ||
  coverage.pricedModels < coverage.totalModels ||
  warnings.includes('fallbackStandard');

export const getLocalEstimateCoverageDisplay = (
  coverage: Pick<
    PricingCoverage,
    'totalRequests' | 'pricedRequests' | 'totalTokens' | 'pricedTokens'
  >
): LocalEstimateCoverageDisplay => ({
  requestPercent:
    coverage.totalRequests > 0 ? (coverage.pricedRequests / coverage.totalRequests) * 100 : null,
  tokenPercent:
    coverage.totalTokens > 0 ? (coverage.pricedTokens / coverage.totalTokens) * 100 : null,
});

export const getApiFastPolicyDisplay = (resolved: ResolvedPrice): ApiFastPolicyDisplay => {
  if (resolved.fast === null) return { kind: 'none', multiplier: null };
  const multiplier = resolved.fast.multiplier;
  if (typeof multiplier !== 'number') return { kind: 'explicit-rates', multiplier: null };
  return {
    kind: resolved.usesCustomOverride ? 'custom-multiplier' : 'official-multiplier',
    multiplier,
  };
};

type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const hasOwn = (record: RecordValue, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const normalizeModelKey = (value: string): string => value.trim().toLowerCase();

const modelNameSuffix = (name: string): string => {
  const slash = name.lastIndexOf('/');
  return slash < 0 ? '' : name.slice(slash + 1).trim();
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isFiniteWithin = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max;

const parseTokenRates = (value: unknown): TokenRates | null => {
  if (!isRecord(value)) return null;
  if (
    !isFiniteWithin(value.input, MAX_RATE_PER_MILLION) ||
    !isFiniteWithin(value.cachedInput, MAX_RATE_PER_MILLION) ||
    !isFiniteWithin(value.output, MAX_RATE_PER_MILLION)
  ) {
    return null;
  }
  if (hasOwn(value, 'cacheWrite') && !isFiniteWithin(value.cacheWrite, MAX_RATE_PER_MILLION)) {
    return null;
  }
  return {
    input: value.input,
    cachedInput: value.cachedInput,
    ...(hasOwn(value, 'cacheWrite') ? { cacheWrite: value.cacheWrite as number } : {}),
    output: value.output,
  };
};

const parseLongContextPricing = (value: unknown): LongContextPricing | null => {
  if (!isRecord(value)) return null;
  if (
    typeof value.thresholdTokens !== 'number' ||
    !Number.isSafeInteger(value.thresholdTokens) ||
    value.thresholdTokens <= 0 ||
    value.thresholdTokens > MAX_LONG_CONTEXT_THRESHOLD ||
    value.basis !== 'inputTokens' ||
    value.appliesTo !== 'entireRequest'
  ) {
    return null;
  }
  const rates = parseTokenRates(value.rates);
  return rates === null
    ? null
    : {
        thresholdTokens: value.thresholdTokens,
        basis: 'inputTokens',
        appliesTo: 'entireRequest',
        rates,
      };
};

const parseStandardPricing = (value: unknown): StandardPricing | null => {
  if (!isRecord(value)) return null;
  const short = parseTokenRates(value.short);
  const long = hasOwn(value, 'long') ? parseLongContextPricing(value.long) : undefined;
  if (short === null || (hasOwn(value, 'long') && long === null)) return null;
  return { short, ...(long === undefined || long === null ? {} : { long }) };
};

const parseFastOverride = (value: unknown): FastOverride | null => {
  if (!isRecord(value) || typeof value.longSupported !== 'boolean') return null;
  const hasShort = hasOwn(value, 'short');
  const hasMultiplier = hasOwn(value, 'multiplier');
  if (hasShort === hasMultiplier) return null;
  if (hasShort) {
    const short = parseTokenRates(value.short);
    const long = hasOwn(value, 'long') ? parseTokenRates(value.long) : undefined;
    if (short === null || long === null) return null;
    return { short, ...(long === undefined ? {} : { long }), longSupported: value.longSupported };
  }
  if (
    hasOwn(value, 'long') ||
    typeof value.multiplier !== 'number' ||
    !Number.isFinite(value.multiplier) ||
    value.multiplier <= 0 ||
    value.multiplier > MAX_FAST_MULTIPLIER
  ) {
    return null;
  }
  return { multiplier: value.multiplier, longSupported: value.longSupported };
};

const parsePriceOverride = (value: unknown): PriceOverride | null => {
  if (!isRecord(value)) return null;
  const standard = parseStandardPricing(value.standard);
  const fast = hasOwn(value, 'fast') ? parseFastOverride(value.fast) : undefined;
  if (
    standard === null ||
    (hasOwn(value, 'fast') && fast === null) ||
    (fast?.long !== undefined && standard.long === undefined)
  ) {
    return null;
  }
  return { standard, ...(fast === undefined || fast === null ? {} : { fast }) };
};

const cloneRates = (rates: TokenRates): TokenRates => ({ ...rates });

const multiplyRates = (rates: TokenRates, multiplier: number): TokenRates => ({
  input: rates.input * multiplier,
  cachedInput: rates.cachedInput * multiplier,
  ...(rates.cacheWrite === undefined ? {} : { cacheWrite: rates.cacheWrite * multiplier }),
  output: rates.output * multiplier,
});

const CATALOG_CANONICAL = new Map(
  PRICE_CATALOG.map((entry) => [normalizeModelKey(entry.canonicalModel), entry])
);
const CATALOG_ALIASES = new Map(
  PRICE_CATALOG.flatMap((entry) =>
    entry.aliases.map((alias) => [normalizeModelKey(alias), entry] as const)
  )
);

export function createDefaultPriceProfileV3(): PriceProfileV3 {
  return {
    schemaVersion: PRICE_PROFILE_SCHEMA_VERSION,
    currency: PRICE_CURRENCY,
    assumptions: {
      historicalPricing: 'current',
      unknownServiceTier: 'standard',
      gptLongContext: 'auto',
      fastLongContext: 'allow',
    },
    aliases: {},
    overrides: {},
  };
}

const exactCatalogEntry = (key: string) => CATALOG_CANONICAL.get(key) ?? CATALOG_ALIASES.get(key);

export function findCatalogEntry(modelName: string): PriceCatalogEntry | null {
  const key = normalizeModelKey(modelName);
  return exactCatalogEntry(key) ?? exactCatalogEntry(modelNameSuffix(key)) ?? null;
}

const haveEquivalentTokenRates = (left: TokenRates, right: TokenRates): boolean =>
  left.input === right.input &&
  left.cachedInput === right.cachedInput &&
  (left.cacheWrite ?? left.input) === (right.cacheWrite ?? right.input) &&
  left.output === right.output;

const isPresetEquivalentLegacyOverride = (modelName: string, override: PriceOverride): boolean => {
  const catalog = exactCatalogEntry(normalizeModelKey(modelName));
  return (
    catalog !== undefined &&
    override.fast === undefined &&
    override.standard.long === undefined &&
    haveEquivalentTokenRates(override.standard.short, standardPricingAsOf(catalog).short)
  );
};

export interface PresetOverrideRecovery {
  profile: PriceProfileV3;
  restoredModels: string[];
}

/**
 * Finds legacy-shaped overrides that duplicate current preset short rates and
 * removes only those entries. Existing v3 profiles call this through an
 * explicit UI action so intentionally pinned custom rates are never discarded
 * silently.
 */
export function restorePresetEquivalentOverrides(profile: PriceProfileV3): PresetOverrideRecovery {
  const restoredModels = Object.entries(profile.overrides)
    .filter(([modelName, override]) => isPresetEquivalentLegacyOverride(modelName, override))
    .map(([modelName]) => modelName);
  if (restoredModels.length === 0) return { profile, restoredModels };

  const overrides = { ...profile.overrides };
  restoredModels.forEach((modelName) => delete overrides[modelName]);
  return { profile: { ...profile, overrides }, restoredModels };
}

const isKnownAliasTarget = (target: string, overrides: Record<string, PriceOverride>): boolean => {
  const key = normalizeModelKey(target);
  return hasOwn(overrides, key) || exactCatalogEntry(key) !== undefined;
};

export function normalizePriceProfileV3(value: unknown): PriceProfileNormalization {
  const fallback = createDefaultPriceProfileV3();
  if (!isRecord(value)) return { profile: fallback, warnings: ['profile-not-object'] };

  const warnings: string[] = [];
  const aliases: Record<string, string> = {};
  const overrides: Record<string, PriceOverride> = {};
  let gptLongContext: GptLongContextAssumption = 'auto';
  let fastLongContext: FastLongContextAssumption = 'allow';

  if (isRecord(value.overrides)) {
    Object.entries(value.overrides).forEach(([modelName, raw]) => {
      const key = normalizeModelKey(modelName);
      const override = parsePriceOverride(raw);
      if (!key || override === null) warnings.push(`override-invalid:${modelName}`);
      else if (overrides[key] !== undefined) warnings.push(`override-conflict:${modelName}`);
      else overrides[key] = override;
    });
  } else {
    warnings.push('overrides-invalid');
  }

  if (isRecord(value.aliases)) {
    Object.entries(value.aliases).forEach(([aliasName, target]) => {
      const key = normalizeModelKey(aliasName);
      if (!key || !isNonEmptyString(target)) warnings.push(`alias-invalid:${aliasName}`);
      else if (aliases[key] !== undefined) warnings.push(`alias-conflict:${aliasName}`);
      else aliases[key] = target.trim();
    });
  } else {
    warnings.push('aliases-invalid');
  }

  if (value.schemaVersion !== PRICE_PROFILE_SCHEMA_VERSION) warnings.push('schema-version-invalid');
  if (value.currency !== PRICE_CURRENCY) warnings.push('currency-invalid');
  if (!isRecord(value.assumptions)) warnings.push('assumptions-invalid');
  else {
    if (value.assumptions.historicalPricing !== 'current')
      warnings.push('historical-pricing-invalid');
    if (value.assumptions.unknownServiceTier !== 'standard') warnings.push('unknown-tier-invalid');
    const rawGptLongContext = value.assumptions.gptLongContext;
    if (rawGptLongContext === 'shortOnly') gptLongContext = 'shortOnly';
    else if (rawGptLongContext !== undefined && rawGptLongContext !== 'auto')
      warnings.push('gpt-long-context-invalid');
    const rawFastLongContext = value.assumptions.fastLongContext;
    if (rawFastLongContext === 'official') fastLongContext = 'official';
    else if (rawFastLongContext !== undefined && rawFastLongContext !== 'allow')
      warnings.push('fast-long-context-invalid');
  }

  return {
    profile: {
      schemaVersion: PRICE_PROFILE_SCHEMA_VERSION,
      currency: PRICE_CURRENCY,
      assumptions: {
        historicalPricing: 'current',
        unknownServiceTier: 'standard',
        gptLongContext,
        fastLongContext,
      },
      aliases,
      overrides,
    },
    warnings,
  };
}

export function preflightPriceProfileImportV3(value: unknown): PriceProfileImportPreflight {
  const normalized = normalizePriceProfileV3(value);
  const errors = [...normalized.warnings];
  if (!isRecord(value)) return { ...normalized, valid: false, errors };

  Object.entries(normalized.profile.aliases).forEach(([alias, target]) => {
    const targetKey = normalizeModelKey(target);
    if (alias === targetKey) errors.push(`alias-self-reference:${alias}`);
    if (normalized.profile.overrides[alias] !== undefined || CATALOG_CANONICAL.has(alias)) {
      errors.push(`alias-conflicts-with-direct-model:${alias}`);
    }
    if (!isKnownAliasTarget(target, normalized.profile.overrides)) {
      errors.push(`alias-target-invalid:${alias}`);
    }
  });

  return { ...normalized, valid: errors.length === 0, errors };
}

/** Normalized object export; the caller owns storage keys and persistence. */
export function exportPriceProfileV3(profile: PriceProfileV3): PriceProfileV3 {
  return normalizePriceProfileV3(profile).profile;
}

export function serializePriceProfileV3(profile: PriceProfileV3): string {
  return JSON.stringify(exportPriceProfileV3(profile));
}

export function importPriceProfileV3(value: unknown): PriceProfileImportPreflight {
  if (typeof value !== 'string') return preflightPriceProfileImportV3(value);
  try {
    return preflightPriceProfileImportV3(JSON.parse(value));
  } catch {
    const normalized = normalizePriceProfileV3(null);
    return { ...normalized, valid: false, errors: ['profile-json-invalid'] };
  }
}

/** Migrates only v2 data, without knowing or owning any v2 localStorage key. */
export function migrateModelPricesV2ToV3(value: unknown): PriceProfileNormalization {
  const profile = createDefaultPriceProfileV3();
  if (!isRecord(value)) return { profile, warnings: ['v2-prices-not-object'] };
  const warnings: string[] = [];
  const normalizedV2 = normalizePersistedModelPrices(value);
  Object.entries(value).forEach(([modelName]) => {
    const price = normalizedV2[modelName];
    const key = normalizeModelKey(modelName);
    if (!key || price === undefined) {
      warnings.push(`v2-price-invalid:${modelName}`);
      return;
    }
    profile.overrides[key] = {
      standard: {
        short: {
          input: price.prompt,
          cachedInput: price.cache,
          ...(price.cacheWrite === undefined ? {} : { cacheWrite: price.cacheWrite }),
          output: price.completion,
        },
      },
    };
  });
  return { profile, warnings };
}

const unmatchedPrice = (modelName: string, resolvedModel: string | null = null): ResolvedPrice => ({
  modelName,
  resolvedModel,
  modelMatch: 'none',
  standard: null,
  fast: null,
  usesCustomOverride: false,
});

const resolveAliasTarget = (
  modelName: string,
  target: string,
  profile: PriceProfileV3
): ResolvedPrice => {
  const targetKey = normalizeModelKey(target);
  const custom = hasOwn(profile.overrides, targetKey) ? profile.overrides[targetKey] : undefined;
  if (custom !== undefined) {
    return {
      modelName,
      resolvedModel: target,
      modelMatch: 'alias',
      standard: custom.standard,
      fast: custom.fast ?? null,
      usesCustomOverride: true,
    };
  }
  const catalog = exactCatalogEntry(targetKey);
  return catalog === undefined
    ? unmatchedPrice(modelName, target)
    : {
        modelName,
        resolvedModel: catalog.canonicalModel,
        modelMatch: 'alias',
        standard: standardPricingAsOf(catalog, priceProfileAsOf(profile)),
        fast: catalog.fast ?? null,
        usesCustomOverride: false,
      };
};

/** 先匹配完整用量模型名，再按最后一个斜杠后的名称查找同一套价格配置。 */
export function resolvePriceProfile(modelName: string, profile: PriceProfileV3): ResolvedPrice {
  const prepared = preparedProfiles.get(profile);
  if (prepared) {
    const cached = prepared.models.get(modelName);
    if (cached) return cached;
    const result = resolveNormalizedPriceProfile(modelName, profile);
    prepared.models.set(modelName, result);
    return result;
  }
  const normalized = normalizePriceProfileV3(profile).profile;
  return resolveNormalizedPriceProfile(modelName, normalized);
}

const preparedProfiles = new WeakMap<PriceProfileV3, { asOf: number; models: Map<string, ResolvedPrice> }>();

export function priceProfileAsOf(profile: PriceProfileV3): number {
  return preparedProfiles.get(profile)?.asOf ?? Date.now();
}

/** 返回独立、不可变的查询配置；配置变更产生新对象，不复用旧解析结果。 */
export function preparePriceProfile(profile: PriceProfileV3, asOf?: number): PriceProfileV3 {
  const prepared = preparedProfiles.get(profile);
  if (prepared && (asOf === undefined || asOf === prepared.asOf)) return profile;
  const normalized = normalizePriceProfileV3(profile).profile;
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  };
  freeze(normalized);
  preparedProfiles.set(normalized, { asOf: asOf ?? Date.now(), models: new Map() });
  return normalized;
}

function resolveNormalizedPriceProfile(modelName: string, normalized: PriceProfileV3): ResolvedPrice {
  const exact = resolveExactPriceProfile(modelName, normalized);
  if (exact) return exact;
  const suffix = modelNameSuffix(modelName);
  const match = suffix ? resolveExactPriceProfile(suffix, normalized) : undefined;
  if (!match) return unmatchedPrice(modelName);
  return { ...match, modelName, modelMatch: match.modelMatch === 'none' ? 'none' : 'alias' };
}

function resolveExactPriceProfile(modelName: string, normalized: PriceProfileV3): ResolvedPrice | undefined {
  const key = normalizeModelKey(modelName);
  const custom = hasOwn(normalized.overrides, key) ? normalized.overrides[key] : undefined;
  if (custom !== undefined) {
    return {
      modelName,
      resolvedModel: modelName,
      modelMatch: 'custom',
      standard: custom.standard,
      fast: custom.fast ?? null,
      usesCustomOverride: true,
    };
  }

  const catalogCanonical = CATALOG_CANONICAL.get(key);
  if (catalogCanonical !== undefined) {
    return {
      modelName,
      resolvedModel: catalogCanonical.canonicalModel,
      modelMatch: 'preset',
      standard: standardPricingAsOf(catalogCanonical, priceProfileAsOf(normalized)),
      fast: catalogCanonical.fast ?? null,
      usesCustomOverride: false,
    };
  }

  if (hasOwn(normalized.aliases, key)) {
    return resolveAliasTarget(modelName, normalized.aliases[key], normalized);
  }
  const catalogAlias = CATALOG_ALIASES.get(key);
  if (catalogAlias !== undefined)
    return resolveAliasTarget(modelName, catalogAlias.canonicalModel, normalized);
  return undefined;
}

export function materializePriceProfiles(
  modelNames: Iterable<string>,
  profile: PriceProfileV3 = createDefaultPriceProfileV3()
): Record<string, ResolvedPrice> {
  const materialized: Record<string, ResolvedPrice> = {};
  for (const modelName of modelNames) {
    if (isNonEmptyString(modelName))
      materialized[modelName] = resolvePriceProfile(modelName, profile);
  }
  return materialized;
}

export const materializePriceProfileV3 = materializePriceProfiles;

const ASSUMED_STANDARD_TIER: ResolvedServiceTier = {
  tier: 'std',
  evidence: 'assumed',
  rawRequest: null,
  rawOutbound: null,
  rawResponse: null,
  rawEffective: null,
};

/**
 * GPT-series names share the OpenAI 272K long-context uplift. The name-based
 * check intentionally covers aliases and custom keys that embed "gpt" so the
 * short-only assumption also reaches overridden GPT models.
 */
export const isGptSeriesModelName = (modelName: string): boolean =>
  normalizeModelKey(modelName).includes('gpt');

const resolveContextBand = (standard: StandardPricing, inputTokens: number): ContextBand =>
  standard.long !== undefined && inputTokens >= standard.long.thresholdTokens ? 'long' : 'short';

const standardRatesForBand = (standard: StandardPricing, band: ContextBand): TokenRates =>
  band === 'long' && standard.long !== undefined ? standard.long.rates : standard.short;

const resolveFastRates = (
  fast: FastPricing | FastOverride,
  standardRates: TokenRates,
  band: ContextBand
): TokenRates =>
  'multiplier' in fast && typeof fast.multiplier === 'number'
    ? multiplyRates(standardRates, fast.multiplier)
    : band === 'long'
      ? (fast.long ?? fast.short)
      : fast.short;

/**
 * The tier is intentionally resolved by serviceTier.ts before this call. Fast
 * request evidence and assumed Standard evidence remain visible in warnings.
 */
export function estimateUsageCost(
  modelName: string,
  tokens: UsageTokenFields,
  profile: PriceProfileV3 = createDefaultPriceProfileV3(),
  tier: ResolvedServiceTier = ASSUMED_STANDARD_TIER
): CostEstimate {
  const resolved = resolvePriceProfile(modelName, profile);
  const split = splitUsageTokensForCost(tokens, resolved.resolvedModel ?? modelName);
  const warnings: CostEstimateWarning[] = [];
  if (tier.tier !== 'std' && tier.evidence === 'request') warnings.push('requestedEstimate');
  if (tier.tier === 'std' && tier.evidence === 'assumed') warnings.push('assumedStandard');

  if (resolved.standard === null) {
    return {
      amount: null,
      status: 'unmatched',
      modelMatch: 'none',
      tier,
      contextBand: 'short',
      rates: null,
      warnings,
      modelName,
      resolvedModel: resolved.resolvedModel,
      tokenSplit: split,
    };
  }

  // The short-only assumption strips the long-context band from GPT-series
  // cards so every GPT request prices against the standard short rates.
  const suppressGptLongBand =
    profile.assumptions.gptLongContext === 'shortOnly' &&
    isGptSeriesModelName(resolved.resolvedModel ?? modelName);
  const effectiveStandard =
    suppressGptLongBand && resolved.standard.long !== undefined
      ? { short: resolved.standard.short }
      : resolved.standard;

  const contextBand = resolveContextBand(effectiveStandard, split.inputTokens);
  const standardRates = standardRatesForBand(effectiveStandard, contextBand);
  let rates = standardRates;
  const ultrafast = tier.tier === 'ultrafast'
    ? findCatalogEntry(resolved.resolvedModel ?? modelName)?.ultrafast
    : undefined;
  if ((tier.tier === 'ultrafast' && !ultrafast) ||
      (tier.tier === 'fast' && resolved.fast === null && !resolved.usesCustomOverride)) {
    return {
      amount: null,
      status: 'unsupported',
      modelMatch: resolved.modelMatch,
      tier,
      contextBand,
      rates: null,
      warnings,
      modelName,
      resolvedModel: resolved.resolvedModel,
      tokenSplit: split,
    };
  }
  if (ultrafast) {
    rates = multiplyRates(standardRates, ultrafastMultiplier(ultrafast, priceProfileAsOf(profile)));
  } else if (tier.tier === 'fast') {
    if (resolved.fast === null) {
      warnings.push('fallbackStandard');
    } else {
      // The Fast long-context restriction defaults to off; the profile policy
      // decides whether each entry's own Fast long-context support is enforced.
      const fastLongRestricted =
        contextBand === 'long' &&
        !resolved.fast.longSupported &&
        profile.assumptions.fastLongContext === 'official';
      if (fastLongRestricted) {
        return {
          amount: null,
          status: 'unsupported',
          modelMatch: resolved.modelMatch,
          tier,
          contextBand,
          rates: null,
          warnings,
          modelName,
          resolvedModel: resolved.resolvedModel,
          tokenSplit: split,
        };
      }
      rates = resolveFastRates(resolved.fast, standardRates, contextBand);
    }
  }

  const cacheWriteRate = resolveCacheWriteUnitPrice(
    resolved.resolvedModel ?? modelName,
    rates.input,
    rates.cachedInput,
    rates.cacheWrite
  );
  const amount =
    (split.promptTokens * rates.input +
      split.cacheReadTokens * rates.cachedInput +
      split.cacheWriteTokens * cacheWriteRate +
      split.outputTokens * rates.output) /
    TOKENS_PER_MILLION;

  return {
    amount: Number.isFinite(amount) ? Math.max(amount, 0) : null,
    status: Number.isFinite(amount) ? 'priced' : 'unmatched',
    modelMatch: Number.isFinite(amount) ? resolved.modelMatch : 'none',
    tier,
    contextBand,
    rates: Number.isFinite(amount) ? cloneRates(rates) : null,
    warnings,
    modelName,
    resolvedModel: resolved.resolvedModel,
    tokenSplit: split,
  };
}

const toTokenCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

const ratio = (part: number, total: number): number => (total === 0 ? 0 : part / total);

export function aggregateCostEstimateCoverage(
  inputs: Iterable<PricingCoverageInput>
): PricingCoverage {
  const modelCoverage = new Map<
    string,
    {
      total: number;
      priced: number;
    }
  >();
  const result: Omit<
    PricingCoverage,
    'totalModels' | 'pricedModels' | 'pricedRequestRatio' | 'pricedTokenRatio' | 'pricedModelRatio'
  > = {
    totalRequests: 0,
    pricedRequests: 0,
    unmatchedRequests: 0,
    unsupportedRequests: 0,
    totalTokens: 0,
    pricedTokens: 0,
    estimatedAmount: 0,
    assumedTierRequests: 0,
  };
  for (const { modelName, tokenCount, estimate, requestCount = 1 } of inputs) {
    result.totalRequests += requestCount;
    const modelKey = normalizeModelKey(modelName);
    let currentModel:
      | {
          total: number;
          priced: number;
        }
      | undefined;
    if (modelKey) {
      currentModel = modelCoverage.get(modelKey) ?? {
        total: 0,
        priced: 0,
      };
      currentModel.total += requestCount;
      modelCoverage.set(modelKey, currentModel);
    }
    const tokens = toTokenCount(tokenCount);
    result.totalTokens += tokens;

    const localAmount = estimate.status === 'priced' ? estimate.amount : null;
    const isLocallyPriced = localAmount !== null;

    if (estimate.tier.evidence === 'assumed' && isLocallyPriced) {
      result.assumedTierRequests += requestCount;
    }
    if (isLocallyPriced) {
      result.pricedRequests += requestCount;
      result.pricedTokens += tokens;
      result.estimatedAmount += localAmount;
      if (currentModel) {
        currentModel.priced += requestCount;
      }
    }
    if (estimate.status === 'unsupported') result.unsupportedRequests += requestCount;
    else if (estimate.status === 'unmatched') result.unmatchedRequests += requestCount;
  }
  const totalModels = modelCoverage.size;
  const modelStates = Array.from(modelCoverage.values());
  const pricedModels = modelStates.filter(
    ({ total, priced }) => total > 0 && priced === total
  ).length;
  return {
    ...result,
    totalModels,
    pricedModels,
    pricedRequestRatio: ratio(result.pricedRequests, result.totalRequests),
    pricedTokenRatio: ratio(result.pricedTokens, result.totalTokens),
    pricedModelRatio: ratio(pricedModels, totalModels),
  };
}

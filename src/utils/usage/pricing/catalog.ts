/** Official provider catalog data is kept separate from the pricing engine and UI. */
export const PRICE_CURRENCY = 'USD' as const;
export const OPENAI_CATALOG_AS_OF = '2026-10-03';
const ULTRAFAST_CATALOG_AS_OF = '2026-12-02';
export const GPT6_ASTRA_CATALOG_AS_OF = ULTRAFAST_CATALOG_AS_OF;
export const ZAI_CATALOG_AS_OF = '2026-12-20';
export const KIMI_CATALOG_AS_OF = '2026-07-28';
export const XAI_CATALOG_AS_OF = '2026-07-23';
export const CODEX_SPARK_CATALOG_AS_OF = '2026-07-25';
export const ANTHROPIC_CATALOG_AS_OF = '2026-07-26';
const NOVEMBER_2026_CATALOG_AS_OF = '2026-11-19';
const DECEMBER_2026_CATALOG_AS_OF = '2026-12-20';
export const PRICE_CATALOG_AS_OF = ULTRAFAST_CATALOG_AS_OF;
export const PRICE_CATALOG_VERSION = `api-${PRICE_CATALOG_AS_OF}`;
export const OPENAI_PRICING_SOURCE_URL = 'https://developers.openai.com/api/docs/pricing';
export const ZAI_PRICING_SOURCE_URL = 'https://docs.z.ai/guides/overview/pricing';
export const KIMI_PRICING_SOURCE_URL = 'https://platform.kimi.ai/docs/pricing/chat';
export const XAI_PRICING_SOURCE_URL = 'https://docs.x.ai/developers/models/grok-4.5';
export const XAI_GROK_46_PRICING_SOURCE_URL = 'https://docs.x.ai/developers/models/grok-4.6';
export const XAI_GROK_46_CATALOG_AS_OF = '2026-08-18';
export const XAI_GROK_43_PRICING_SOURCE_URL = 'https://docs.x.ai/developers/models/grok-4.3';
export const XAI_GROK_43_CATALOG_AS_OF = '2026-10-10';
export const XAI_GROK_47_PRICING_SOURCE_URL = 'https://docs.x.ai/developers/models/grok-4.7';
export const XAI_GROK_47_CATALOG_AS_OF = '2026-10-10';
export const XAI_GROK_47_FAST_PRICING_SOURCE_URL =
  'https://docs.x.ai/developers/pricing#grok-47-fast-pricing-grok-build-only';
export const XAI_GROK_47_FAST_CATALOG_AS_OF = '2026-12-20';
export const DOUBAO_PRICING_SOURCE_URL = 'https://www.volcengine.com/docs/82379/1099320';
export const DOUBAO_CATALOG_AS_OF = '2026-10-10';
export const GEMINI_PRICING_SOURCE_URL = 'https://aistudio.google.com/docs/pricing';
export const GEMINI_CATALOG_AS_OF = NOVEMBER_2026_CATALOG_AS_OF;
export const ANTHROPIC_PRICING_SOURCE_URL =
  'https://platform.claude.com/docs/en/about-claude/pricing';
export const ANTHROPIC_MODEL_IDS_SOURCE_URL =
  'https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions';
const COPILOT_PRICING_SOURCE_URL =
  'https://docs.github.com/zh/copilot/reference/copilot-billing/models-and-pricing';
const OPENAI_FAST_PRICING_SOURCE_URL = 'https://developers.openai.com/api/docs/guides/fast-mode';
const DEEPSEEK_PRICING_SOURCE_URL = 'https://api-docs.deepseek.com/quick_start/pricing';
export const LONG_CONTEXT_INPUT_TOKEN_THRESHOLD = 272_000;
export const XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD = 200_000;

export interface TokenRates {
  input: number;
  cachedInput: number;
  /** Omitted means Auto: use the selected tier's input rate. Explicit 0 is free. */
  cacheWrite?: number;
  output: number;
}

export interface LongContextPricing {
  thresholdTokens: number;
  basis: 'inputTokens';
  appliesTo: 'entireRequest';
  rates: TokenRates;
}

export interface StandardPricing {
  short: TokenRates;
  long?: LongContextPricing;
}

/** Explicit Fast bands share Standard's context threshold; legacy flat cards omit long. */
export type FastPricing =
  | { short: TokenRates; long?: TokenRates; multiplier?: never; longSupported: boolean }
  | { short?: never; long?: never; multiplier: number; longSupported: boolean };

export const ULTRAFAST_PRICING_URL = 'https://developers.openai.com/api/docs/pricing?latest-pricing=ultrafast';

interface UltrafastPricing {
  multiplier: number;
  introductory?: { multiplier: number; endsAt: number };
}

const ultrafastGpt62: UltrafastPricing = {
  multiplier: 6,
  introductory: { multiplier: 3, endsAt: Date.parse('2027-03-01T00:00:00-08:00') },
};

export function ultrafastMultiplier(pricing: UltrafastPricing, now = Date.now()): number {
  return pricing.introductory && now < pricing.introductory.endsAt
    ? pricing.introductory.multiplier
    : pricing.multiplier;
}

/** A dated replacement for the Standard short-context card, such as an expiring promotion. */
export interface ScheduledRateChange {
  rates: TokenRates;
  /** Epoch milliseconds from which `rates` replace `standard.short`. */
  startsAt: number;
}

export interface PriceCatalogEntry {
  canonicalModel: string;
  aliases: readonly string[];
  currency: typeof PRICE_CURRENCY;
  standard: StandardPricing;
  fast?: FastPricing;
  ultrafast?: UltrafastPricing;
  scheduled?: ScheduledRateChange;
  sourceUrl: string;
  pricingNotesUrl?: string;
  asOf: string;
}

/**
 * Resolves the Standard card that is in effect at `now`. A scheduled change swaps only the
 * short card, so long-context, Fast and Ultrafast pricing stay as published.
 */
export function standardPricingAsOf(entry: PriceCatalogEntry, now = Date.now()): StandardPricing {
  const change = entry.scheduled;
  return change && now >= change.startsAt
    ? { ...entry.standard, short: change.rates }
    : entry.standard;
}

const rateCard = (
  input: number,
  cachedInput: number,
  cacheWrite: number | undefined,
  output: number
): TokenRates => ({
  input,
  cachedInput,
  ...(cacheWrite === undefined ? {} : { cacheWrite }),
  output,
});

const longCard = (
  rates: TokenRates,
  // The engine threshold is inclusive, while every official OpenAI model page
  // words the uplift as strictly above 272K input tokens, so 272001 is the
  // first long-context request.
  thresholdTokens = LONG_CONTEXT_INPUT_TOKEN_THRESHOLD + 1
): LongContextPricing => ({
  thresholdTokens,
  basis: 'inputTokens',
  appliesTo: 'entireRequest',
  rates,
});

const modelPricingNotesUrl = (model: string): string =>
  `https://developers.openai.com/api/docs/models/${model}`;

const kimiPricingSourceUrl = (model: 'k3' | 'k27-code'): string =>
  `${KIMI_PRICING_SOURCE_URL}-${model}`;

const kimiModelNotesUrl = (model: 'k3' | 'k2-7-code'): string =>
  `https://platform.kimi.ai/docs/guide/kimi-${model}-quickstart`;
/** Kimi Code 文档的型号表写明了 k3 与 k3-256k 的额度消耗比例。 */
const KIMI_CODE_DOCS_URL = 'https://www.kimi.com/code/docs/en/';

/**
 * Official provider rate cards, each carrying its own verification date and source.
 * OpenAI model notes define the 272K long-context uplift when their aggregate table omits it.
 */
export const PRICE_CATALOG: readonly PriceCatalogEntry[] = [
  // GPT-6.3 Astra 与 GPT-6.2 Astra 同价；缓存写入采用 OpenAI 的 30 分钟价格，
  // 官方 Ultrafast 价表未列出本模型，因此不提供 UF 倍率。
  {
    canonicalModel: 'gpt-6.3-astra',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(8, 0.4, 10, 40),
      long: longCard(rateCard(16, 0.8, 20, 60)),
    },
    fast: {
      short: rateCard(16, 0.8, 20, 80),
      long: rateCard(32, 1.6, 40, 120),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: OPENAI_FAST_PRICING_SOURCE_URL,
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  // GPT-6.2 缓存写入采用 OpenAI 的 30 分钟价格。
  {
    canonicalModel: 'gpt-6.2-astra',
    aliases: ['gpt-6.2-astra[1m]'],
    currency: 'USD',
    standard: {
      short: rateCard(8, 0.4, 10, 40),
      long: longCard(rateCard(16, 0.8, 20, 60)),
    },
    fast: {
      short: rateCard(16, 0.8, 20, 80),
      long: rateCard(32, 1.6, 40, 120),
      longSupported: true,
    },
    ultrafast: ultrafastGpt62,
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: OPENAI_FAST_PRICING_SOURCE_URL,
    asOf: ULTRAFAST_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-6.2-sol',
    aliases: ['gpt-6.2-sol[1m]'],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.1, 2.5, 10),
      long: longCard(rateCard(4, 0.2, 5, 15)),
    },
    fast: {
      short: rateCard(4, 0.2, 5, 20),
      long: rateCard(8, 0.4, 10, 30),
      longSupported: true,
    },
    ultrafast: ultrafastGpt62,
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: OPENAI_FAST_PRICING_SOURCE_URL,
    asOf: ULTRAFAST_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-6-astra',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(10, 1, 12.5, 50),
      long: longCard(rateCard(20, 2, 25, 75)),
    },
    fast: {
      short: rateCard(20, 2, 25, 100),
      long: rateCard(40, 4, 50, 150),
      longSupported: true,
    },
    ultrafast: { multiplier: 6 },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-6-astra'),
    asOf: GPT6_ASTRA_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-6.1-terra',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(1, 0.05, 1.25, 5),
      long: longCard(rateCard(2, 0.1, 2.5, 7.5)),
    },
    fast: {
      short: rateCard(2, 0.1, 2.5, 10),
      long: rateCard(4, 0.2, 5, 15),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-6.1-terra'),
    asOf: '2026-11-07',
  },
  {
    canonicalModel: 'gpt-6.1-sol',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.1, 2.5, 10),
      long: longCard(rateCard(4, 0.2, 5, 15)),
    },
    fast: {
      short: rateCard(4, 0.2, 5, 20),
      long: rateCard(8, 0.4, 10, 30),
      longSupported: true,
    },
    ultrafast: { multiplier: 6 },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    asOf: ULTRAFAST_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-6-sol',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.2, 2.5, 10),
      long: longCard(rateCard(4, 0.4, 5, 15)),
    },
    fast: {
      short: rateCard(4, 0.4, 5, 20),
      long: rateCard(8, 0.8, 10, 30),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-6-sol'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-6-luna',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(0.1, 0.01, 0.125, 0.5),
      long: longCard(rateCard(0.2, 0.02, 0.25, 0.75)),
    },
    fast: {
      short: rateCard(0.2, 0.02, 0.25, 1),
      long: rateCard(0.4, 0.04, 0.5, 1.5),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-6-luna'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.6-sol',
    // gpt-5.6 与 gpt-daybreak-blue-latest 均为官方别名（Daybreak 已标注弃用，
    // 快照版本指向本模型）；目录别名复用本条目的价格与 canonical override。
    aliases: ['gpt-5.6', 'gpt-daybreak-blue-latest'],
    currency: 'USD',
    // OpenAI 常规价；持续至 2026-11-21 的促销价（$4 / $0.40 / $5 / $20）已结束。
    standard: { short: rateCard(5, 0.5, 6.25, 30), long: longCard(rateCard(10, 1, 12.5, 45)) },
    fast: {
      short: rateCard(10, 1, 12.5, 60),
      long: rateCard(20, 2, 25, 90),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-5.6-sol'),
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.6-terra',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.2, 2.5, 12),
      long: longCard(rateCard(4, 0.4, 5, 18)),
    },
    fast: {
      short: rateCard(4, 0.4, 5, 24),
      long: rateCard(8, 0.8, 10, 36),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-5.6-terra'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.6-luna',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(0.2, 0.02, 0.25, 1.2),
      long: longCard(rateCard(0.4, 0.04, 0.5, 1.8)),
    },
    fast: {
      short: rateCard(0.4, 0.04, 0.5, 2.4),
      long: rateCard(0.8, 0.08, 1, 3.6),
      longSupported: true,
    },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-5.6-luna'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.5',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(5, 0.5, undefined, 30),
      long: longCard(rateCard(10, 1, undefined, 45)),
    },
    fast: { multiplier: 2.5, longSupported: false },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-5.5'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.4',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2.5, 0.25, undefined, 15),
      long: longCard(rateCard(5, 0.5, undefined, 22.5)),
    },
    fast: { multiplier: 2, longSupported: false },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    pricingNotesUrl: modelPricingNotesUrl('gpt-5.4'),
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.4-mini',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(0.75, 0.075, undefined, 4.5) },
    fast: { multiplier: 2, longSupported: false },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    asOf: OPENAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.3-codex',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(1.75, 0.175, undefined, 14) },
    sourceUrl: COPILOT_PRICING_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gpt-5.3-codex-spark',
    aliases: [],
    currency: 'USD',
    // This model is free. Use explicit zeroes so none of the token categories
    // fall back to Auto pricing (including cache writes).
    standard: { short: rateCard(0, 0, 0, 0) },
    sourceUrl: OPENAI_PRICING_SOURCE_URL,
    asOf: CODEX_SPARK_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-haiku-4-5-20251001',
    aliases: ['claude-haiku-4-5'],
    currency: 'USD',
    // Anthropic cacheWrite values use the requested 5-minute rate; 1-hour caching is out of scope.
    standard: { short: rateCard(1, 0.1, 1.25, 5) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-haiku-5-5',
    aliases: ['claude-haiku-5.5', 'anthropic/claude-haiku-5-5', 'anthropic/claude-haiku-5.5'],
    currency: 'USD',
    standard: {
      short: rateCard(0.1, 0.01, 0.125, 0.5),
      long: longCard(rateCard(0.5, 0.05, 0.625, 2.5), 100_001),
    },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-sonnet-4-5-20250929',
    aliases: ['claude-sonnet-4-5'],
    currency: 'USD',
    standard: { short: rateCard(3, 0.3, 3.75, 15) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-sonnet-4-6',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(3, 0.3, 3.75, 15) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-sonnet-5',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(2, 0.2, 2.5, 10) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-sonnet-5-5',
    aliases: ['claude-sonnet-5.5', 'anthropic/claude-sonnet-5-5', 'anthropic/claude-sonnet-5.5'],
    currency: 'USD',
    standard: { short: rateCard(2, 0.1, 2.5, 10) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-4-5-20251101',
    aliases: ['claude-opus-4-5'],
    currency: 'USD',
    standard: { short: rateCard(5, 0.5, 6.25, 25) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-4-6',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(5, 0.5, 6.25, 25) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-4-7',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(5, 0.5, 6.25, 25) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-4-8',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(5, 0.5, 6.25, 25) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-5',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(5, 0.5, 6.25, 25) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-opus-5-5',
    aliases: ['claude-opus-5.5', 'anthropic/claude-opus-5-5', 'anthropic/claude-opus-5.5'],
    currency: 'USD',
    standard: { short: rateCard(4, 0.2, 5, 20) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    // AgentLedger 日志用独立的 -fast 型号名记录 Anthropic speed=fast。
    canonicalModel: 'claude-opus-5-5-fast',
    aliases: ['claude-opus-5.5-fast'],
    currency: 'USD',
    standard: { short: rateCard(8, 0.4, 10, 40) },
    sourceUrl: `${ANTHROPIC_PRICING_SOURCE_URL}#fast-mode-pricing`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-fable-5',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(10, 1, 12.5, 50) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: ANTHROPIC_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-fable-5-1',
    aliases: ['claude-fable-5.1'],
    currency: 'USD',
    standard: { short: rateCard(10, 0.25, 12.5, 50) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'claude-fable-5-2',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(8, 0.2, 10, 40) },
    sourceUrl: ANTHROPIC_PRICING_SOURCE_URL,
    pricingNotesUrl: ANTHROPIC_MODEL_IDS_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'glm-5.2',
    aliases: [],
    currency: 'USD',
    // Z.AI 把建立缓存的新内容按标准输入价计费，未公布缓存写入单价，保持 Auto；
    // 价目表的 Cached Input Storage（存储费）限时免费不属于缓存写入。
    standard: { short: rateCard(1.4, 0.26, undefined, 4.4) },
    sourceUrl: ZAI_PRICING_SOURCE_URL,
    pricingNotesUrl: 'https://docs.z.ai/guides/llm/glm-5.2',
    asOf: ZAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'glm-5.3',
    aliases: ['glm-5.3-1m'],
    currency: 'USD',
    // 用户确认的原价；Z.AI 把建立缓存的新内容按标准输入价计费，未公布缓存写入单价，保持 Auto。
    standard: { short: rateCard(1.4, 0.26, undefined, 4.4) },
    sourceUrl: ZAI_PRICING_SOURCE_URL,
    asOf: '2026-09-03',
  },
  {
    canonicalModel: 'glm-5.3-flash',
    aliases: ['ox-alpha', 'glm-5.3-flash-1m'],
    currency: 'USD',
    // 用户确认采用五折促销前的原价；ox-alpha 为同价别名。
    standard: { short: rateCard(0.15, 0.03, undefined, 0.5) },
    sourceUrl: ZAI_PRICING_SOURCE_URL,
    asOf: '2026-09-03',
  },
  {
    canonicalModel: 'glm-5.3-flashx',
    aliases: ['glm-5.3-flashx-legal'],
    currency: 'USD',
    // Z.AI 官方价目：FlashX 约为 Flash 的 2.5 倍，输入 $0.37 是页面原文而非四舍五入。
    // 缓存存储限时免费，未公布缓存写入单价，保持 Auto 继承输入价。
    standard: { short: rateCard(0.37, 0.075, undefined, 1.25) },
    sourceUrl: ZAI_PRICING_SOURCE_URL,
    asOf: '2026-11-07',
  },
  {
    canonicalModel: 'glm-5.4',
    aliases: ['glm-5.4-1m'],
    currency: 'USD',
    // 官方 USD 价目与 GLM-5.3 同价，1M 上下文不单独计价；缓存存储限时免费，
    // 未公布缓存写入单价，保持 Auto 继承输入价。
    standard: { short: rateCard(1.4, 0.26, undefined, 4.4) },
    sourceUrl: ZAI_PRICING_SOURCE_URL,
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  // Kimi keeps one flat rate per model id. Do not add long-context bands for the
  // same Kimi model; reduced-context SKUs such as kimi-k3-256k are separate models.
  // K3 cache writes are billed by TTL: the default 5m tier equals the Input rate (Auto),
  // while the 1h tier is 2× Input and is not encoded.
  {
    canonicalModel: 'kimi-k3.1-pro',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(2, 0.2, 2, 10) },
    sourceUrl: KIMI_PRICING_SOURCE_URL,
    pricingNotesUrl: 'https://platform.kimi.ai/docs/guide/kimi-k3.1-pro-quickstart',
    asOf: '2026-11-12',
  },
  {
    canonicalModel: 'kimi-k3',
    aliases: ['k3'],
    currency: 'USD',
    standard: { short: rateCard(3, 0.3, undefined, 15) },
    sourceUrl: kimiPricingSourceUrl('k3'),
    pricingNotesUrl: kimiModelNotesUrl('k3'),
    asOf: KIMI_CATALOG_AS_OF,
  },
  {
    // Kimi Code Plan 的 256K 版本，不是 k3 的上下文档位。官方说明 k3（1M）消耗的额度
    // 约为 k3-256k 的两倍，且不支持视频输入，因此按 kimi-k3 官方 API 价的一半估算。
    canonicalModel: 'kimi-k3-256k',
    aliases: ['k3-256k'],
    currency: 'USD',
    standard: { short: rateCard(1.5, 0.15, undefined, 7.5) },
    sourceUrl: KIMI_CODE_DOCS_URL,
    pricingNotesUrl: kimiPricingSourceUrl('k3'),
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'kimi-k2.7-code',
    aliases: ['kimi-for-coding'],
    currency: 'USD',
    standard: { short: rateCard(0.95, 0.19, undefined, 4) },
    sourceUrl: kimiPricingSourceUrl('k27-code'),
    pricingNotesUrl: kimiModelNotesUrl('k2-7-code'),
    asOf: KIMI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'kimi-k2.7-code-highspeed',
    aliases: ['kimi-for-coding-highspee', 'kimi-for-coding-highspeed'],
    currency: 'USD',
    standard: { short: rateCard(1.9, 0.38, undefined, 8) },
    sourceUrl: kimiPricingSourceUrl('k27-code'),
    pricingNotesUrl: kimiModelNotesUrl('k2-7-code'),
    asOf: KIMI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'grok-4.5',
    aliases: ['grok-4.5-latest', 'grok-build-latest'],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.3, undefined, 6),
      long: longCard(rateCard(4, 0.6, undefined, 12), XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD),
    },
    sourceUrl: XAI_PRICING_SOURCE_URL,
    asOf: XAI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'grok-4.6',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.5, undefined, 6),
      long: longCard(rateCard(4, 1, undefined, 12), XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD),
    },
    sourceUrl: XAI_GROK_46_PRICING_SOURCE_URL,
    asOf: XAI_GROK_46_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'grok-4.3',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(1.25, 0.2, undefined, 2.5),
      long: longCard(rateCard(2.5, 0.4, undefined, 5), XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD),
    },
    sourceUrl: XAI_GROK_43_PRICING_SOURCE_URL,
    asOf: XAI_GROK_43_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'grok-4.7',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.5, undefined, 6),
      long: longCard(rateCard(4, 1, undefined, 12), XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD),
    },
    sourceUrl: XAI_GROK_47_PRICING_SOURCE_URL,
    asOf: XAI_GROK_47_CATALOG_AS_OF,
  },
  {
    // Cursor / Grok Build 的独立产品价格；不表示公共 API 的 Priority 档。
    // 官方措辞是提示词达到 200K 即按长上下文计费，门槛与其他 Grok 型号一样含边界。
    canonicalModel: 'grok-4.7-fast',
    aliases: ['grok-4.7-build-fast'],
    currency: 'USD',
    standard: {
      short: rateCard(4, 1, undefined, 12),
      long: longCard(rateCard(6, 1.5, undefined, 18), XAI_LONG_CONTEXT_INPUT_TOKEN_THRESHOLD),
    },
    sourceUrl: XAI_GROK_47_FAST_PRICING_SOURCE_URL,
    asOf: XAI_GROK_47_FAST_CATALOG_AS_OF,
  },
  // Gemini 4 Carbon 和 Argon 按 Google 公布的常规标准价估算。
  {
    canonicalModel: 'gemini-4-carbon',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(4, 0.2, undefined, 20) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-4-carbon`,
    asOf: GEMINI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-4-argon',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(4, 0.2, undefined, 20) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-4-argon`,
    asOf: GEMINI_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-4-hydrogen',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(1.5, 0.075, undefined, 7.5) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-4-hydrogen`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-4-neon',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(3, 0.15, undefined, 15) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-4-neon`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-3.8-flash',
    aliases: [],
    currency: 'USD',
    // Google 促销价有效至 2026-12-31，2027-01-01 起恢复常规价 $1.50 / $0.15 / $7.50；
    // 官方未注明切换时区，按 UTC 零点生效。
    standard: { short: rateCard(0.75, 0.075, undefined, 3.75) },
    scheduled: {
      rates: rateCard(1.5, 0.15, undefined, 7.5),
      startsAt: Date.parse('2027-01-01T00:00:00Z'),
    },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-3.8-flash`,
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-3.5-flash-lite',
    aliases: [],
    currency: 'USD',
    // 采用标准档文本费率，输出含 thinking；官方无长上下文分档，
    // 缓存存储按小时另计，无法从用量事件还原。
    standard: { short: rateCard(0.3, 0.03, undefined, 2.5) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-3.5-flash-lite`,
    asOf: DECEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-3.1-pro-preview',
    aliases: ['gemini-3.1-pro', 'gemini-3.1-pro-preview-customtools'],
    currency: 'USD',
    standard: {
      short: rateCard(2, 0.2, undefined, 12),
      long: longCard(rateCard(4, 0.4, undefined, 18), 200_001),
    },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-3.1-pro-preview`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-3-flash-preview',
    aliases: ['gemini-3-flash'],
    currency: 'USD',
    // 采用文本费率，音频输入和缓存存储按供应商单独计价。
    standard: { short: rateCard(0.5, 0.05, undefined, 3) },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-3-flash-preview`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'gemini-2.5-pro',
    aliases: [],
    currency: 'USD',
    standard: {
      short: rateCard(1.25, 0.125, undefined, 10),
      long: longCard(rateCard(2.5, 0.25, undefined, 15), 200_001),
    },
    sourceUrl: `${GEMINI_PRICING_SOURCE_URL}#gemini-2.5-pro`,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  // DeepSeek 用服务商的峰时费率估算。tx- 前缀是网关路由到同一模型的型号名，
  // 与 AgentLedger 价格表同步；单独定价的 origin- 网关档位不纳入目录。
  {
    canonicalModel: 'deepseek-flash',
    aliases: [
      'deepseek-v4.1-flash',
      'deepseek-v4-flash',
      'deepseek-v4-flash-vision-exp',
      'tx-deepseek-v4-1-flash',
    ],
    currency: 'USD',
    standard: { short: rateCard(0.3, 0.006, undefined, 1.2) },
    sourceUrl: DEEPSEEK_PRICING_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'deepseek-v4-pro',
    aliases: ['tx-deepseek-v4-pro'],
    currency: 'USD',
    standard: { short: rateCard(1.32, 0.044, undefined, 3.96) },
    sourceUrl: DEEPSEEK_PRICING_SOURCE_URL,
    asOf: NOVEMBER_2026_CATALOG_AS_OF,
  },
  {
    canonicalModel: 'hy4-preview',
    aliases: ['tencent/hy4-preview'],
    currency: 'USD',
    // AgentLedger 记录的 OpenRouter Tencent Cloud 渠道报价。
    standard: { short: rateCard(0.834, 0.042, undefined, 2.501) },
    sourceUrl: 'https://openrouter.ai/tencent/hy4-preview',
    asOf: '2026-10-09',
  },
  {
    canonicalModel: 'longcat-2.0',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(0.3, 0.006, undefined, 1.2) },
    sourceUrl: 'https://longcat.chat/platform/docs/zh/pricing/longcat-2.0',
    asOf: '2026-10-09',
  },
  {
    // 火山方舟在线推理标准档每百万 token 为 ¥6 / ¥1.2 / ¥30，按 6.8 换算为美元。
    canonicalModel: 'doubao-seed-2.1-pro',
    aliases: [],
    currency: 'USD',
    standard: { short: rateCard(0.882, 0.176, undefined, 4.412) },
    sourceUrl: DOUBAO_PRICING_SOURCE_URL,
    asOf: DOUBAO_CATALOG_AS_OF,
  },
];

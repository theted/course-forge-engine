// Claude API prices: one table for the engine's spend caps (course-forge-engine/claude) and for
// drills that price usage.
//
//   import { MODELS, costUsd } from 'course-forge-engine/pricing';
//   costUsd('claude-sonnet-5-6', reply.usage)                 // what one response cost, in USD
//   costUsd('claude-haiku-5-5', usage, { batch: true })       // through the Message Batches API
//
// Every number was checked on 2026-12-28 against https://platform.claude.com/docs/en/about-claude/pricing
// (model pricing table, "Model pricing" notes, "Batch processing", "Long context pricing") and
// https://platform.claude.com/docs/en/build-with-claude/prompt-caching ("Cache limitations": minimum
// cacheable prompt length). Re-check them there, and update PRICES_VERIFIED, when a drill depends
// on a new number.
//
// Not modelled: fast mode (Opus 5.6, Opus 5.5 and Fable 5.2 run at 2x the input and output price), data
// residency (inference_geo "us" is 1.1x), server tools, and models older than the 5.5 generation.

export const PRICING_SOURCE = 'https://platform.claude.com/docs/en/about-claude/pricing';
export const PRICES_VERIFIED = '2026-12-28';

/**
 * The current models, and the 5.5 models that courses still use, by API id. Per model:
 *   input, output     US dollars per million tokens
 *   cacheRead         a cache hit's price as a multiple of the input price (0.1 is 10%)
 *   longPrompt        a higher price tier: { above: tokens, input, output } applies when a request's
 *                     prompt (input + cache writes + cache reads) is over `above` tokens
 *   minCache          the shortest prompt prefix that can be cached, in tokens
 *   effort            the effort parameter's default
 *   tier              fable, opus, sonnet or haiku
 * Object.keys(MODELS) lists the model ids.
 */
export const MODELS = {
  'claude-fable-5-2': { tier: 'fable', input: 8, output: 40, cacheRead: 0.025, minCache: 512, effort: 'high' },
  'claude-opus-5-6': { tier: 'opus', input: 4, output: 20, cacheRead: 0.05, minCache: 512, effort: 'medium' },
  'claude-sonnet-5-6': { tier: 'sonnet', input: 2, output: 10, cacheRead: 0.05, minCache: 512, effort: 'medium' },
  'claude-opus-5-5': { tier: 'opus', input: 4, output: 20, cacheRead: 0.05, minCache: 512, effort: 'medium' },
  'claude-sonnet-5-5': { tier: 'sonnet', input: 2, output: 10, cacheRead: 0.05, minCache: 512, effort: 'high' },
  'claude-haiku-5-5': { tier: 'haiku', input: 0.1, output: 0.5, cacheRead: 0.1, minCache: 512, effort: 'medium', longPrompt: { above: 100_000, input: 0.5, output: 2.5 } },
};

/** Cache write prices as multiples of the input price, by cache lifetime (ttl "5m" or "1h"). */
export const CACHE_WRITE = { '5m': 1.25, '1h': 2 };
/** The Message Batches API's price multiple: 50% off input and output, and it stacks with caching. */
export const BATCH_DISCOUNT = 0.5;

const priceOf = model => {
  const m = MODELS[model];
  if (!m) throw new Error(`no price for model ${JSON.stringify(model)}: known are ${Object.keys(MODELS).join(', ')}`);
  return m;
};

/**
 * The prompt's size for long-context pricing: every input token, cache reads and writes included
 * ("prompt length counts all input tokens, including cache reads and writes").
 */
export const promptTokens = (usage = {}) =>
  (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);

/** The { input, output } prices per million tokens for a request with a prompt of `prompt` tokens. */
export const priceTier = (model, prompt = 0) => {
  const m = priceOf(model);
  return m.longPrompt && prompt > m.longPrompt.above ? { input: m.longPrompt.input, output: m.longPrompt.output } : { input: m.input, output: m.output };
};

// What costParts and costUsd both need: the model's prices, the tier the prompt falls in (per
// request when `requests` responses are summed), the batch multiplier and the cache-write split.
const billing = (model, usage, { batch = usage?.service_tier === 'batch', requests = 1 } = {}) => {
  const split = usage.cache_creation;
  return {
    m: priceOf(model),
    tier: priceTier(model, promptTokens(usage) / Math.max(1, requests)),
    b: batch ? BATCH_DISCOUNT : 1,
    write5m: split ? (split.ephemeral_5m_input_tokens ?? 0) : (usage.cache_creation_input_tokens ?? 0),
    write1h: split ? (split.ephemeral_1h_input_tokens ?? 0) : 0,
  };
};

/**
 * What one response cost, split into parts, from its usage block (the API's field names):
 * { inputUsd, cacheWriteUsd, cacheReadUsd, outputUsd, costUsd }. Cache writes are 5-minute writes
 * unless usage.cache_creation splits them by lifetime (ephemeral_5m_input_tokens,
 * ephemeral_1h_input_tokens). The batch price applies with { batch: true } or when
 * usage.service_tier is "batch". Throws on an unknown model, so a typo can't price at zero.
 * `requests` (default 1) says the usage sums that many requests: the long-prompt tier then follows
 * the average prompt per request, not the total (a day of Haiku traffic isn't one long prompt).
 */
export const costParts = (model, usage = {}, opts) => {
  const { m, tier, b, write5m, write1h } = billing(model, usage, opts);
  const parts = {
    inputUsd: ((usage.input_tokens ?? 0) * tier.input * b) / 1e6,
    cacheWriteUsd: ((write5m * CACHE_WRITE['5m'] + write1h * CACHE_WRITE['1h']) * tier.input * b) / 1e6,
    cacheReadUsd: ((usage.cache_read_input_tokens ?? 0) * tier.input * m.cacheRead * b) / 1e6,
    outputUsd: ((usage.output_tokens ?? 0) * tier.output * b) / 1e6,
  };
  return { ...parts, costUsd: parts.inputUsd + parts.cacheWriteUsd + parts.cacheReadUsd + parts.outputUsd };
};

/**
 * What one response (or `requests` responses, summed) cost in US dollars. The same total as
 * costParts(), computed by summing token-dollars first and dividing once, so round numbers stay
 * exact (100K + 1M Haiku tokens is $0.51); costParts' sum of parts can differ in the last bit.
 */
export const costUsd = (model, usage = {}, opts) => {
  const { m, tier, b, write5m, write1h } = billing(model, usage, opts);
  const input = (usage.input_tokens ?? 0) + write5m * CACHE_WRITE['5m'] + write1h * CACHE_WRITE['1h'] + (usage.cache_read_input_tokens ?? 0) * m.cacheRead;
  const usd = (input * tier.input + (usage.output_tokens ?? 0) * tier.output) / 1e6;
  return usd * b;
};

// course-forge-engine/pricing: one price table for the spend caps and for drills. The numbers are
// the pricing page's (https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-17).
import assert from 'node:assert/strict';
import test from 'node:test';
import { BATCH_DISCOUNT, CACHE_WRITE, MODELS, PRICES_VERIFIED, costParts, costUsd, priceTier, promptTokens } from '../lib/pricing.mjs';
import { PRICES } from '../lib/claude.mjs';
import { approx } from '../lib/util.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);

test('the table holds the current models, and the 5.5 ones, at the pricing page\'s prices', () => {
  assert.deepEqual(Object.keys(MODELS), ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
  const perMTok = id => {
    const m = MODELS[id];
    return [m.input, m.input * CACHE_WRITE['5m'], m.input * CACHE_WRITE['1h'], m.input * m.cacheRead, m.output].map(x => Math.round(x * 1000) / 1000);
  };
  // Base input, 5-minute write, 1-hour write, cache hit, output (USD per million tokens).
  assert.deepEqual(perMTok('claude-fable-5-2'), [8, 10, 16, 0.2, 40]);
  for (const id of ['claude-opus-5-6', 'claude-opus-5-5']) assert.deepEqual(perMTok(id), [4, 5, 8, 0.2, 20]);
  for (const id of ['claude-sonnet-5-6', 'claude-sonnet-5-5']) assert.deepEqual(perMTok(id), [2, 2.5, 4, 0.1, 10]);
  assert.equal(MODELS['claude-sonnet-5-6'].effort, 'medium', 'Sonnet 5.5 defaults to high, 5.6 to medium');
  assert.deepEqual(perMTok('claude-haiku-5-5'), [0.1, 0.125, 0.2, 0.01, 0.5]);
  assert.deepEqual(MODELS['claude-haiku-5-5'].longPrompt, { above: 100_000, input: 0.5, output: 2.5 });
  assert.equal(BATCH_DISCOUNT, 0.5);
  assert.match(PRICES_VERIFIED, /^\d{4}-\d\d-\d\d$/);
  for (const m of Object.values(MODELS)) assert.equal(m.minCache, 512);
});

test('the engine\'s spend caps use the same table, for the models a drill may call', () => {
  assert.deepEqual(PRICES, { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-6': [2, 10], 'claude-opus-5-6': [4, 20], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20] });
});

test('costUsd prices input, cache writes by lifetime, cache reads and output', () => {
  assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 12);
  close(costUsd('claude-sonnet-5-5', { input_tokens: 0, cache_creation_input_tokens: 1e6, output_tokens: 0 }), 2.5);
  close(costUsd('claude-sonnet-5-5', { input_tokens: 0, cache_creation_input_tokens: 1e6, cache_creation: { ephemeral_5m_input_tokens: 4e5, ephemeral_1h_input_tokens: 6e5 }, output_tokens: 0 }), 0.4 * 2.5 + 0.6 * 4);
  close(costUsd('claude-opus-5-5', { input_tokens: 0, cache_read_input_tokens: 1e6, output_tokens: 0 }), 0.2);
  close(costUsd('claude-fable-5-2', { input_tokens: 0, cache_read_input_tokens: 1e6, output_tokens: 0 }), 0.2);
  assert.equal(costUsd('claude-haiku-5-5', {}), 0);
  assert.throws(() => costUsd('claude-haiku-4-5', {}), /no price for model "claude-haiku-4-5"/);
});

test('batch halves everything (with the batch option or usage.service_tier "batch"), caching included', () => {
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 3000, output_tokens: 400 };
  const full = costUsd('claude-sonnet-5-5', usage);
  close(costUsd('claude-sonnet-5-5', usage, { batch: true }), full / 2);
  close(costUsd('claude-sonnet-5-5', { ...usage, service_tier: 'batch' }), full / 2);
  close(costUsd('claude-sonnet-5-5', { ...usage, service_tier: 'batch' }, { batch: false }), full);
});

test('Haiku 5.5 prompts over 100K tokens, cache reads and writes counted, bill at the long-context price', () => {
  assert.equal(promptTokens({ input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30 }), 60);
  assert.deepEqual(priceTier('claude-haiku-5-5', 100_000), { input: 0.1, output: 0.5 });
  assert.deepEqual(priceTier('claude-haiku-5-5', 100_001), { input: 0.5, output: 2.5 });
  assert.deepEqual(priceTier('claude-sonnet-5-5', 900_000), { input: 2, output: 10 }, 'other models have one price at any length');
  close(costUsd('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1000 }), (100_000 * 0.1 + 1000 * 0.5) / 1e6);
  // 1,000 uncached + 99,500 read from cache = 100,500 prompt tokens: every part at the long price.
  close(costUsd('claude-haiku-5-5', { input_tokens: 1000, cache_read_input_tokens: 99_500, output_tokens: 1000 }), (1000 * 0.5 + 99_500 * 0.05 + 1000 * 2.5) / 1e6);
});

test('costParts splits a cost the way a bill does, and adds up to costUsd', () => {
  const usage = { input_tokens: 1000, cache_creation_input_tokens: 2000, cache_read_input_tokens: 3000, output_tokens: 400 };
  const p = costParts('claude-opus-5-5', usage);
  close(p.inputUsd, 1000 * 4 / 1e6);
  close(p.cacheWriteUsd, 2000 * 5 / 1e6);
  close(p.cacheReadUsd, 3000 * 0.2 / 1e6);
  close(p.outputUsd, 400 * 20 / 1e6);
  close(p.costUsd, costUsd('claude-opus-5-5', usage));
  close(costParts('claude-opus-5-5', usage, { batch: true }).costUsd, p.costUsd / 2);
});

test('requests: summed usage picks the long-prompt tier by the prompt per request', () => {
  const day = { input_tokens: 3_000_000, output_tokens: 300_000 }; // 100 requests of 30K tokens
  assert.ok(approx(costUsd('claude-haiku-5-5', day, { requests: 100 }), (3_000_000 * 0.1 + 300_000 * 0.5) / 1e6));
  assert.ok(approx(costUsd('claude-haiku-5-5', day), (3_000_000 * 0.5 + 300_000 * 2.5) / 1e6), 'without it the sum counts as one long prompt');
  assert.ok(approx(costParts('claude-haiku-5-5', day, { requests: 100 }).costUsd, costUsd('claude-haiku-5-5', day, { requests: 100 })));
});

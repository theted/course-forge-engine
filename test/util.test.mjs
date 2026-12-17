// course-forge-engine/util: pure helpers that import anywhere, without WORK or COURSE_ROOT.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ENGINE } from './helpers.mjs';
import {
  approx, confusion, estimateTokens, fakeClock, frontmatter, kappa, nearestRank, parseYaml, percentile, readJsonl, seeded, sentences, show,
  weightedPercentile, within,
} from '../lib/util.mjs';

test('util imports in a plain script: no WORK, no COURSE_ROOT, no exit (a fixture generator can use it)', async () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['WORK', 'COURSE_ROOT'].includes(k)));
  const code = `import { seeded } from ${JSON.stringify(join(ENGINE, 'lib/util.mjs'))}; console.log(seeded(7)().toFixed(6));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { env });
  assert.match(stdout, /^0\.\d{6}\n$/);
});

test('seeded() repeats the same sequence for the same seed (the mulberry32 the courses inlined)', () => {
  const a = seeded(42), b = seeded(42), c = seeded(43);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  assert.ok(first.every(x => x >= 0 && x < 1));
  // Pinned values: fixtures generated before the move must not change.
  assert.equal(seeded(1)().toFixed(10), '0.6270739406');
  assert.equal(seeded()().toFixed(10), '0.6270739406', 'the default seed is 1');
});

test('percentile is nearest-rank; weightedPercentile weighs values; both ignore non-numbers', () => {
  assert.equal(percentile([4, 1, 3, 2], 50), 2);
  assert.equal(percentile([1, 2, 3, 4], 75), 3);
  assert.equal(percentile([1, 2, 3, 4], 100), 4);
  assert.equal(percentile([1, 2, 3, 4], 0), 1, 'p0 is the smallest value');
  assert.equal(percentile([5, NaN, 'x', null, 1], 99), 5);
  assert.ok(Number.isNaN(percentile([], 50)));
  assert.equal(nearestRank, percentile);
  const input = [3, 1, 2];
  percentile(input, 50);
  assert.deepEqual(input, [3, 1, 2], 'the input is not sorted in place');
  assert.equal(weightedPercentile([[10, 1], [20, 3]], 50), 20);
  assert.equal(weightedPercentile([[10, 3], [20, 1]], 50), 10);
  assert.equal(weightedPercentile([[10, 3], [20, 1]], 75), 10, 'exactly 75% of the weight is at or below 10');
  assert.equal(weightedPercentile([[10, 0], [NaN, 4], [7, 2]], 99), 7);
  assert.ok(Number.isNaN(weightedPercentile([[1, 0]], 50)));
});

test('approx compares within 0.5% (or an absolute floor) and refuses non-numbers', () => {
  assert.ok(approx(100, 100.4));
  assert.ok(!approx(100, 101));
  assert.ok(approx(0, 1e-10));
  assert.ok(approx(1, 1.05, { rel: 0.1 }));
  assert.ok(!approx(NaN, NaN));
  assert.ok(!approx('1', 1));
});

test('confusion counts a binary decision; kappa measures agreement beyond chance', () => {
  const rows = [[true, true], [true, false], [false, true], [false, false], [false, false]];
  const c = confusion(rows, { actual: r => r[0], predicted: r => r[1] });
  assert.deepEqual({ tp: c.tp, fp: c.fp, fn: c.fn, tn: c.tn }, { tp: 1, fp: 1, fn: 1, tn: 2 });
  assert.equal(c.precision, 0.5);
  assert.equal(c.recall, 0.5);
  assert.equal(c.fpr, 1 / 3);
  assert.equal(c.accuracy, 0.6);
  assert.ok(Number.isNaN(confusion([[false, false]], { actual: r => r[0], predicted: r => r[1] }).precision), 'no positive predictions: precision is NaN');

  assert.equal(kappa([['a', 'a'], ['b', 'b']]).kappa, 1);
  assert.equal(kappa([['a', 'a'], ['a', 'a']]).kappa, 0, 'chance agreement 1 (one label everywhere): kappa 0, not NaN');
  const skewed = Array.from({ length: 20 }, (_, i) => ({ judge: 'candidate', label: i < 17 ? 'candidate' : 'baseline' }));
  const k = kappa(skewed, { a: r => r.judge, b: r => r.label });
  assert.equal(k.observed, 0.85);
  assert.equal(k.kappa, 0, 'always the same answer: high raw agreement, kappa 0');
  assert.ok(Number.isNaN(kappa([]).kappa));
});

test('show, sentences and estimateTokens', () => {
  assert.equal(show({ a: 1 }), '{"a":1}');
  assert.equal(show('x'.repeat(200)).length, 161);
  assert.ok(show('x'.repeat(200)).endsWith('…'));
  assert.equal(show(undefined), 'undefined');
  assert.equal(show([1, 2, 3], 3), '[1,…');
  assert.equal(sentences('Refund it. Then email the customer, e.g. today. Ok.'), 1);
  assert.equal(sentences('Look up the order first. Then refund the amount owed.'), 2);
  assert.equal(sentences(undefined), 0);
  assert.equal(estimateTokens('abcdefgh'), 2);
  assert.equal(estimateTokens({ a: 1 }), 2);
});

test('frontmatter() never throws: meta, body, and the YAML error in one line', () => {
  assert.deepEqual(frontmatter('---\nname: x\n---\nBody\n'), { meta: { name: 'x' }, body: 'Body\n', error: null });
  assert.deepEqual(frontmatter('No frontmatter'), { meta: {}, body: 'No frontmatter', error: null });
  const broken = frontmatter('---\npaths: *.md\n---\nBody');
  assert.equal(broken.meta, null);
  assert.equal(broken.body, 'Body');
  assert.match(broken.error, /\S/);
  assert.ok(!broken.error.includes('\n'));
  assert.deepEqual(parseYaml('a: [1, 2]'), { a: [1, 2] }, 'the YAML parser is re-exported');
});

test('readJsonl reads relative to WORK (or cwd), skips blank lines and names the bad line', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'util-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'a.jsonl'), '{"n":1}\n\n{"n":2}\n');
  await writeFile(join(dir, 'bad.jsonl'), '{"n":1}\n{oops\n');
  assert.deepEqual(await readJsonl(join(dir, 'a.jsonl')), [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(await readJsonl('a.jsonl', { base: dir }), [{ n: 1 }, { n: 2 }]);
  await assert.rejects(readJsonl('bad.jsonl', { base: dir }), /bad\.jsonl line 2 is not JSON/);
  await assert.rejects(readJsonl('none.jsonl', { base: dir }), /none\.jsonl is missing/);
});

test('within() rejects with what hung; fakeClock records waits without waiting', async () => {
  assert.equal(await within(1000, Promise.resolve(7), 'x'), 7);
  assert.equal(await within(1000, 8, 'a plain value'), 8);
  await assert.rejects(within(20, new Promise(() => {}), 'callClaude()'), /callClaude\(\) did not finish within 0\.02 s/);
  const clock = fakeClock(100);
  await clock.sleep(250);
  await clock.sleep(0);
  clock.advance(50);
  assert.equal(clock.now(), 400);
  assert.deepEqual(clock.sleeps, [250, 0]);
  await assert.rejects(clock.sleep(-1), /must be a number of milliseconds/);
  await assert.rejects(clock.sleep(NaN), /must be a number/);
});

// Pure helpers for checkers, fixture generators and scripts: numbers, text, statistics, files.
//
//   import { seeded, percentile, approx, show } from 'course-forge-engine/util';
//
// Nothing here reads WORK or COURSE_ROOT when it is imported, and nothing imports
// course-forge-engine/assert (which exits without them), so a fixture generator run from setup.sh
// or by hand can import this module too. Errors are plain Errors: inside check() their message is
// the FAIL line's hint, as with fail().
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export { parseYaml, stringifyYaml };

// ── Chance and time ─────────────────────────────────────────────────────────────────────────────

/**
 * A seeded random number generator (mulberry32): seeded(42)() returns the same sequence of numbers
 * in [0, 1) on every run and machine, so generated fixtures and shuffles are reproducible.
 */
export const seeded = (seed = 1) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * A clock the learner's code receives instead of Date.now and setTimeout. sleep(ms) records the
 * wait, moves the clock on and resolves at once, so backoff schedules are checked without waiting.
 * Returns { now(), sleep(ms), advance(ms), sleeps }: sleeps lists every requested wait in ms.
 */
export const fakeClock = (start = 0) => {
  let t = start;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async ms => {
      if (!(Number.isFinite(ms) && ms >= 0)) throw new Error(`sleep() was asked to wait ${ms} ms: a wait must be a number of milliseconds ≥ 0`);
      sleeps.push(ms);
      t += ms;
    },
    advance: ms => { t += ms; },
    sleeps,
  };
};

/**
 * Resolves `promise`, or rejects after `ms` with a message that says what hung:
 *   await within(5000, mod.callClaude(client), 'callClaude()')
 */
export const within = (ms, promise, what = 'it') => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms / 1000} s: does something wait forever (a real sleep, an unresolved promise)?`)), ms);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
};

// ── Numbers ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The nearest-rank percentile: the smallest value with at least p% of the values at or below it
 * (p in 0-100). Non-numbers are ignored; NaN when nothing is left. percentile([1, 2, 3, 4], 50) is 2.
 */
export const percentile = (values, p) => {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1];
};
/** The same as percentile(): the nearest-rank method. */
export const nearestRank = percentile;

/**
 * The nearest-rank percentile of weighted values: rows are [value, weight] pairs (a value seen
 * `weight` times). Rows with a non-number value or a weight of 0 or less are ignored; NaN when none
 * are left.
 */
export const weightedPercentile = (rows, p) => {
  const sorted = rows.filter(([v, w]) => Number.isFinite(v) && w > 0).sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((n, [, w]) => n + w, 0);
  if (!total) return NaN;
  let seen = 0;
  for (const [v, w] of sorted) {
    seen += w;
    if (seen >= (p / 100) * total - 1e-9) return v;
  }
  return sorted.at(-1)[0];
};

/**
 * Whether two numbers agree within a relative tolerance (default 0.5%) or an absolute one (default
 * 1e-9), whichever is larger. False for anything that isn't a finite number.
 */
export const approx = (a, b, { rel = 0.005, abs = 1e-9 } = {}) =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));

/**
 * Counts of a binary decision against the truth. actual(row) and predicted(row) return booleans
 * (true = positive: blocked, flagged, a bug). Returns { tp, fp, fn, tn, precision, recall, fpr,
 * fnr, accuracy }; a rate whose denominator is 0 is NaN.
 */
export const confusion = (rows, { actual, predicted }) => {
  const c = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const row of rows) {
    const a = Boolean(actual(row)), p = Boolean(predicted(row));
    c[a ? (p ? 'tp' : 'fn') : (p ? 'fp' : 'tn')]++;
  }
  const div = (n, d) => (d ? n / d : NaN);
  return {
    ...c,
    precision: div(c.tp, c.tp + c.fp),
    recall: div(c.tp, c.tp + c.fn),
    fpr: div(c.fp, c.fp + c.tn),
    fnr: div(c.fn, c.fn + c.tp),
    accuracy: div(c.tp + c.tn, rows.length),
  };
};

/**
 * Cohen's kappa: how far two raters (a judge and the human labels, say) agree beyond chance, from
 * -1 to 1. a(row) and b(row) return each rater's label (any value compared with ===; default
 * row[0] and row[1]). Returns { kappa, observed, expected }: when chance agreement is already 1
 * (both raters always give the same single label) kappa is 0; with no rows everything is NaN.
 */
export const kappa = (rows, { a = row => row[0], b = row => row[1] } = {}) => {
  const n = rows.length;
  if (!n) return { kappa: NaN, observed: NaN, expected: NaN };
  const pairs = rows.map(r => [a(r), b(r)]);
  const labels = [...new Set(pairs.flat())];
  const observed = pairs.filter(([x, y]) => x === y).length / n;
  const expected = labels.reduce((s, k) => s + (pairs.filter(([x]) => x === k).length / n) * (pairs.filter(([, y]) => y === k).length / n), 0);
  return { kappa: expected === 1 ? 0 : (observed - expected) / (1 - expected), observed, expected };
};

// ── Text ────────────────────────────────────────────────────────────────────────────────────────

/** Short JSON for FAIL hints: show({ a: 1 }) is '{"a":1}', cut to `max` characters with "…". */
export const show = (value, max = 160) => {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** Sentences of at least three words, so "e.g." or "ORD-10432." don't count as sentences of their own. */
export const sentences = text => String(text ?? '')
  .split(/(?<=[.!?])\s+/)
  .filter(s => s.trim().split(/\s+/).length >= 3).length;

/**
 * A rough token count: about 4 characters per token for English text and JSON (a value that isn't
 * a string is measured as JSON). Good enough for budgets and thresholds in fixtures; real counts
 * come from the token counting endpoint, and tokenizers differ between models.
 */
export const estimateTokens = value => {
  const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return Math.ceil(s.length / 4);
};

/**
 * Splits YAML frontmatter from a Markdown text without throwing: { meta, body, error }. meta is {}
 * when there is no frontmatter, null when its YAML doesn't parse (error says why, in one line).
 */
export const frontmatter = text => {
  const s = String(text ?? '');
  const m = s.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return { meta: {}, body: s, error: null };
  try {
    const meta = parseYaml(m[1]);
    return { meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {}, body: s.slice(m[0].length), error: null };
  } catch (e) {
    return { meta: null, body: s.slice(m[0].length), error: e.message.split('\n')[0] };
  }
};

// ── Files ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Reads a JSON Lines file into an array (blank lines skipped). A relative path is read from `base`,
 * by default WORK when it is set (inside a checker), else the current directory. Throws with the
 * file and line number when a line isn't JSON, and with "is missing" when there is no such file.
 */
export const readJsonl = async (path, { base = process.env.WORK || process.cwd() } = {}) => {
  const file = isAbsolute(path) ? path : resolve(base, path);
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`${path} is missing`);
    throw e;
  }
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    try {
      out.push(JSON.parse(line));
    } catch (e) {
      throw new Error(`${path} line ${i + 1} is not JSON: ${e.message}`);
    }
  });
  return out;
};

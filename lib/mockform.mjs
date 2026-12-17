// Mock exam forms: fixed, seeded draws from the held-out mock pool, so mock A is the same exam every
// time and for everyone. Each form splits its questions across domains by exam weight (largest
// remainder), then across each domain's task statements, and prefers questions no earlier form used.
import { seeded, shuffle } from '../study/public/practice.mjs';

/** Splits `total` into whole parts proportional to `weights`, by largest remainder. */
export const apportion = (total, weights) => {
  const sum = weights.reduce((a, b) => a + b, 0);
  const exact = weights.map(w => (sum ? (total * w) / sum : 0));
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    parts[i]++;
    left--;
  }
  return parts;
};

// Round-robin over task statements (in a seeded order), so a domain's share covers its tasks evenly.
const spread = (candidates, need, random) => {
  const byTask = new Map();
  for (const q of candidates) {
    if (!byTask.has(q.task)) byTask.set(q.task, []);
    byTask.get(q.task).push(q);
  }
  const queues = shuffle([...byTask.keys()].sort(), random).map(t => byTask.get(t));
  const out = [];
  while (out.length < need && queues.some(q => q.length))
    for (const queue of queues) if (queue.length && out.length < need) out.push(queue.shift());
  return out;
};

/**
 * Assembles every questions mock in course.yaml order. Returns {forms: Map id → {id, title, minutes,
 * items: [question ids], scenarios: [ids], reused}, problems: [...]}. A mock whose pool is too small
 * has no form, and a problem says what is missing.
 */
export const assembleForms = (course, bank) => {
  const forms = new Map();
  const problems = [];
  const used = new Set();
  const pool = [...bank.questions.values()].filter(q => q.pool === 'mock').sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const mock of course.mocks.filter(m => m.kind === 'questions')) {
    const count = mock.questions ?? course.exam.questions;
    const minutes = mock.minutes ?? Math.max(1, Math.round((course.exam.minutes * count) / course.exam.questions));
    const random = seeded(`${course.slug}/${mock.id}/${mock.form ?? ''}`);
    let candidates = pool;
    let scenarios = [];
    if (course.exam.scenarios) {
      const available = [...new Set(pool.map(q => q.scenario).filter(Boolean))].sort();
      if (available.length < course.exam.scenarios.perExam)
        problems.push(`${mock.id}: the exam draws ${course.exam.scenarios.perExam} scenarios, but the mock pool has questions for ${available.length}`);
      scenarios = shuffle(available, random).slice(0, course.exam.scenarios.perExam);
      candidates = pool.filter(q => !q.scenario || scenarios.includes(q.scenario));
    }
    const shares = apportion(count, course.domains.map(d => d.weight));
    const items = [];
    let short = false;
    course.domains.forEach((d, i) => {
      const inDomain = candidates.filter(q => q.domain === d.id);
      if (inDomain.length < shares[i]) {
        problems.push(`${mock.id}: domain ${d.id} needs ${shares[i]} mock-pool questions, the pool has ${inDomain.length}`);
        short = true;
        return;
      }
      const fresh = shuffle(inDomain.filter(q => !used.has(q.id)), random);
      const seen = shuffle(inDomain.filter(q => used.has(q.id)), random);
      // Fresh questions first; reuse only what the fresh ones can't cover.
      const picked = spread(fresh, shares[i], random);
      if (picked.length < shares[i]) picked.push(...spread(seen, shares[i] - picked.length, random));
      items.push(...picked);
    });
    if (short) continue;
    const reused = items.filter(q => used.has(q.id)).length;
    for (const q of items) used.add(q.id);
    // Scenario questions stay together, as on the exam; the rest are shuffled.
    const ordered = scenarios.length
      ? [...scenarios.flatMap(s => shuffle(items.filter(q => q.scenario === s), random)), ...shuffle(items.filter(q => !q.scenario), random)]
      : shuffle(items, random);
    forms.set(mock.id, { id: mock.id, title: mock.title, minutes, items: ordered.map(q => q.id), scenarios, reused });
  }
  return { forms, problems };
};

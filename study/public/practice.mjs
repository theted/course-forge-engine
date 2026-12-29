// Question practice, shared by the browser and bin/course: spaced review (Leitner boxes) computed from
// an append-only log of answers, readiness per exam domain, and mock exam scoring. No imports and no
// I/O: callers bring the events and questions.
//
// An event is one answer: {eid, qid, qhash, ts, correct, mode, guess?}. eid is unique, so logs from
// several places (this browser, another phone, the terminal) merge without double counting. qhash is
// the question's wording when it was answered: after an edit the old answers no longer count. guess is
// there, and true, when the learner said the answer was a guess.

const DAY = 86_400_000;
/** Days until a question in box 0..4 is due again. A new question is box 0, due now. */
export const GAPS = [0, 1, 3, 7, 16];
const MODES = new Set(['practice', 'mock']);

export const validEvent = (e) => {
  return Boolean(e) && typeof e === 'object' && typeof e.eid === 'string' && e.eid.length >= 8 && e.eid.length <= 64
    && typeof e.qid === 'string' && typeof e.qhash === 'string' && typeof e.correct === 'boolean'
    && typeof e.ts === 'string' && !Number.isNaN(Date.parse(e.ts)) && MODES.has(e.mode)
    && (e.guess === undefined || typeof e.guess === 'boolean');
};

/** Merges logs by eid, oldest first; malformed entries are dropped. */
export const mergeEvents = (...lists) => {
  const byId = new Map();
  for (const list of lists) for (const e of Array.isArray(list) ? list : []) if (validEvent(e) && !byId.has(e.eid)) byId.set(e.eid, e);
  return [...byId.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || (a.eid < b.eid ? -1 : 1));
};

export const newEvent = (q, correct, mode = 'practice', now = new Date(), { guess = false } = {}) => {
  return { eid: globalThis.crypto.randomUUID(), qid: q.id, qhash: q.hash, ts: now.toISOString(), correct, mode, ...(guess ? { guess: true } : {}) };
};

/**
 * Box, due time and tallies per question. A correct answer moves a due question up one box; a
 * correct answer before it is due changes nothing (reviewing early proves less); a miss always
 * sends it back to box 1, due tomorrow, and so does a right answer that was a guess: it is `guessed`
 * until it is answered right without one. Questions never answered are box 0.
 */
export const reviewState = (events, questions) => {
  const states = new Map();
  for (const q of questions) states.set(q.id, { box: 0, due: 0, last: null, seen: 0, right: 0, lastCorrect: null, guessed: false });
  const hashes = new Map([...questions].map(q => [q.id, q.hash]));
  for (const e of events) {
    const s = states.get(e.qid);
    if (!s || hashes.get(e.qid) !== e.qhash) continue;
    const at = Date.parse(e.ts);
    s.seen++;
    if (e.correct) s.right++;
    s.lastCorrect = e.correct;
    s.guessed = e.correct && e.guess === true;
    if (!e.correct || s.guessed) {
      s.box = 1;
      s.due = at + GAPS[1] * DAY;
    } else if (at >= s.due) {
      s.box = Math.min(s.box + 1, GAPS.length - 1);
      s.due = at + GAPS[s.box] * DAY;
    }
    s.last = at;
  }
  return states;
};

export const isDue = (state, now = Date.now()) => state.due <= now;

/** Whether the learner knows this one: right on the last try, and not by guessing. */
export const isKnown = (state) => state.lastCorrect === true && !state.guessed;

/**
 * What a list of questions looks like to the learner. `due` counts questions seen before whose review
 * has come round; the never-seen ones are `fresh`, not due. `missed` were wrong on the last try.
 */
export const tally = (questions, states, now = Date.now()) => {
  const t = { total: 0, seen: 0, fresh: 0, due: 0, known: 0, guessed: 0, missed: 0 };
  for (const q of questions) {
    const s = states.get(q.id);
    t.total++;
    if (!s?.seen) {
      t.fresh++;
      continue;
    }
    t.seen++;
    if (isDue(s, now)) t.due++;
    if (isKnown(s)) t.known++;
    else if (s.guessed) t.guessed++;
    else t.missed++;
  }
  return t;
};

/** A tally for each value of `keyOf(question)`: per lesson, task statement or module. */
export const tallyBy = (questions, states, keyOf, now = Date.now()) => {
  const groups = new Map();
  for (const q of questions) {
    const key = keyOf(q);
    if (key === null || key === undefined) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(q);
  }
  return new Map([...groups].map(([key, list]) => [key, tally(list, states, now)]));
};

// ---- Where a session's questions come from ----
// A scope is a short string: "" (the whole bank), "domain:d1", "task:1.2", "module:3" or
// "lesson:docs/10-x.md". Pages link to one with practiceHref(), and the practice page reads it back.
const SCOPES = new Set(['domain', 'task', 'module', 'lesson']);

export const inScope = (scope, q) => {
  if (!scope) return true;
  const i = scope.indexOf(':');
  return String(q[scope.slice(0, i)] ?? '') === scope.slice(i + 1);
};

/** Which questions a session takes: whatever is most useful, or one kind only. */
export const KINDS = ['mixed', 'due', 'missed', 'new'];

/** The practice page, set to a scope and kind; `go` starts the session at once. */
export const practiceHref = ({ scope = '', kind = 'mixed', count = null, go = false } = {}) => {
  const params = new URLSearchParams();
  const i = scope.indexOf(':');
  if (i > 0) params.set(scope.slice(0, i), scope.slice(i + 1));
  if (kind !== 'mixed') params.set('kind', kind);
  if (count) params.set('count', String(count));
  if (go) params.set('go', '1');
  const query = params.toString();
  return `/practice${query ? `?${query}` : ''}`;
};

/** How many questions a session can take, and the learner's last choice (what the browser kept), or 10. */
export const SESSION_SIZES = [5, 10, 20];
export const sessionSize = (kept) => (SESSION_SIZES.includes(kept) ? kept : 10);

/** The other way round. Unknown values are dropped, so an old link still opens the page. */
export const readPracticeQuery = (search) => {
  const params = new URLSearchParams(search);
  const type = [...SCOPES].find((s) => params.get(s));
  const count = Number(params.get('count'));
  return {
    scope: type ? `${type}:${params.get(type)}` : '',
    kind: KINDS.includes(params.get('kind')) ? params.get('kind') : 'mixed',
    count: Number.isInteger(count) && count > 0 && count <= 100 ? count : null,
    go: params.get('go') === '1',
  };
};

// ---- Picking up where you left off ----
// A session or a mock attempt is kept in the browser as {v, ts, items: [[id, hash]], ...state}.
const HOUR = 3_600_000;
export const bookmark = (items, state, now = Date.now()) => ({ ...state, v: 1, ts: now, items: items.map((q) => [q.id, q.hash]) });

/** The kept state with its questions, or null: too old, damaged, or a question has changed since. */
export const reopen = (saved, byId, { now = Date.now(), maxAge = 12 * HOUR } = {}) => {
  if (!saved || typeof saved !== 'object' || saved.v !== 1 || !Array.isArray(saved.items) || !saved.items.length) return null;
  if (!(now - saved.ts <= maxAge)) return null;
  const items = saved.items.map((pair) => {
    const q = Array.isArray(pair) ? byId.get(pair[0]) : null;
    return q && q.hash === pair[1] ? q : null;
  });
  return items.includes(null) ? null : { ...saved, items };
};

/**
 * The questions review draws from: the practice pool, plus mock-pool questions once a mock has shown
 * them. Until then they stay held out, so a first mock attempt meets them cold.
 */
export const reviewPool = (questions, states) => [...questions].filter(q => q.pool === 'practice' || states.get(q.id)?.seen > 0);

/** Whether the chosen option ids are exactly the correct ones. */
export const isCorrect = (q, chosen) => {
  const right = q.options.filter(o => o.correct).map(o => o.id).sort();
  const picked = [...new Set(chosen)].sort();
  return right.length === picked.length && right.every((id, i) => id === picked[i]);
};

/**
 * Readiness per domain from the last answer to each question: how much of the domain has been seen
 * and how much of that was right (a guess isn't). `recommend` is the domain where practice gains the
 * most: the largest weight × what is not yet known. A hands-on exam may publish no weights; its
 * domains then count the same.
 */
export const readiness = (domains, questions, states) => {
  const rows = domains.map(d => {
    const qs = [...questions].filter(q => q.domain === d.id);
    const { total, seen, known: right, guessed } = tally(qs, states);
    const accuracy = seen ? right / seen : 0;
    const coverage = total ? seen / total : 0;
    return { id: d.id, name: d.name, weight: d.weight, total, seen, right, guessed, accuracy, gap: (d.weight ?? 1) * (1 - accuracy * coverage) };
  });
  const candidates = rows.filter(r => r.total);
  const recommend = candidates.length ? candidates.reduce((a, b) => (b.gap > a.gap ? b : a)).id : null;
  return { rows, recommend };
};

/**
 * The last `days` days of practice, oldest first, each with how many answers it holds, and the run
 * of days in a row up to today. A run still stands if today has no answers yet: it ends when a
 * whole day is missed. Days are the learner's own (local time).
 */
export const activity = (events, { now = Date.now(), days = 14 } = {}) => {
  const stamp = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  };
  const counts = new Map();
  for (const e of events) {
    const key = stamp(Date.parse(e.ts));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // Noon, stepped back a calendar day at a time, is safe across clock changes.
  const noon = new Date(now);
  noon.setHours(12, 0, 0, 0);
  const back = (n) => {
    const d = new Date(noon);
    d.setDate(d.getDate() - n);
    return d.getTime();
  };
  const row = Array.from({ length: days }, (_, i) => {
    const ts = back(days - 1 - i);
    return { ts, count: counts.get(stamp(ts)) ?? 0 };
  });
  let streak = 0;
  for (let n = counts.has(stamp(back(0))) ? 0 : 1; counts.has(stamp(back(n))); n++) streak++;
  return { days: row, streak, active: row.filter((d) => d.count).length, today: row.at(-1).count > 0 };
};

/** The exam's scaled score for a raw share, through its passing mark: an estimate, not the vendor's formula. */
export const scaledScore = (exam, raw) => {
  const { score, scale } = exam.passing;
  if (!score || !scale) return null;
  const [low, high] = scale;
  const pass = exam.passing.raw;
  const value = raw <= pass ? low + (score - low) * (raw / pass) : score + (high - score) * ((raw - pass) / (1 - pass));
  return Math.round(value);
};

/**
 * Scores a mock attempt. `items` are the form's questions (with options, domain, task, and an
 * optional lesson URL); `answers` maps a question id to the chosen option ids.
 */
export const scoreForm = ({ exam, domains, tasks }, items, answers) => {
  const byDomain = new Map(domains.map(d => [d.id, { id: d.id, name: d.name, weight: d.weight, correct: 0, total: 0 }]));
  const byTask = new Map();
  const missed = [];
  let correct = 0;
  for (const q of items) {
    const ok = isCorrect(q, answers[q.id] ?? []);
    if (ok) correct++;
    else missed.push(q.id);
    const d = byDomain.get(q.domain);
    if (d) {
      d.total++;
      if (ok) d.correct++;
    }
    const t = byTask.get(q.task) ?? { task: q.task, text: tasks[q.task] ?? '', correct: 0, total: 0, lessons: [] };
    t.total++;
    if (ok) t.correct++;
    else if (q.lessonUrl && !t.lessons.some(l => l.url === q.lessonUrl)) t.lessons.push({ url: q.lessonUrl, label: q.lessonLabel ?? q.lessonUrl });
    byTask.set(q.task, t);
  }
  const raw = items.length ? correct / items.length : 0;
  const weakest = [...byTask.values()]
    .filter(t => t.correct < t.total)
    .sort((a, b) => a.correct / a.total - b.correct / b.total || (b.total - b.correct) - (a.total - a.correct) || (a.task < b.task ? -1 : 1));
  return {
    total: items.length, correct, raw, passed: raw >= exam.passing.raw, scaled: scaledScore(exam, raw),
    domains: [...byDomain.values()].filter(d => d.total), weakest, missed,
  };
};

/** A repeatable random sequence from a text seed (FNV-1a into mulberry32). */
export const seeded = (seed) => {
  let h = 0x811c9dc5;
  for (const ch of String(seed)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let a = h;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const shuffle = (list, random = Math.random) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/** Takes `count` from a list, one from each domain in turn; within a domain the list's order stands. */
const inTurn = (list, count) => {
  const queues = new Map();
  for (const q of list) {
    if (!queues.has(q.domain)) queues.set(q.domain, []);
    queues.get(q.domain).push(q);
  }
  const out = [];
  while (out.length < Math.min(count, list.length))
    for (const queue of queues.values()) if (queue.length && out.length < count) out.push(queue.shift());
  return out;
};

/**
 * A practice set: the reviews that have waited longest first, then new questions and then the rest,
 * from every domain in turn. What is chosen is then asked in turns too, so one topic never fills a
 * session's first half. `filter` narrows by domain, task or lesson; `kind` keeps only the reviews
 * that are due, the ones last missed or guessed, or the new ones.
 */
export const practiceSet = (questions, states, { count = 10, now = Date.now(), kind = 'mixed', filter = () => true, random = Math.random } = {}) => {
  const ofKind = {
    mixed: () => true,
    due: (s) => s.seen > 0 && isDue(s, now),
    missed: (s) => s.seen > 0 && !isKnown(s),
    new: (s) => s.seen === 0,
  }[kind];
  const pool = [...questions].filter(q => filter(q) && ofKind(states.get(q.id)));
  const mixed = shuffle(pool, random);
  const seen = mixed.filter(q => states.get(q.id).seen > 0);
  const due = seen.filter(q => isDue(states.get(q.id), now)).sort((a, b) => states.get(a.id).due - states.get(b.id).due).slice(0, count);
  const fresh = inTurn(mixed.filter(q => states.get(q.id).seen === 0), count - due.length);
  const rest = inTurn(seen.filter(q => !isDue(states.get(q.id), now)), count - due.length - fresh.length);
  return inTurn([...due, ...fresh, ...rest], count);
};

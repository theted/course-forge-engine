import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { loadCourse } from '../lib/course.mjs';
import { apportion, assembleForms } from '../lib/mockform.mjs';
import { loadQuestions } from '../lib/questions.mjs';
import { addReviews, readReviews } from '../lib/reviews.mjs';
import {
  GAPS, isCorrect, isDue, mergeEvents, newEvent, practiceSet, readiness, reviewPool, reviewState, scaledScore, scoreForm, seeded, shuffle,
} from '../study/public/practice.mjs';
import { demoCourse } from './helpers.mjs';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T09:00:00Z');
const at = days => new Date(T0 + days * DAY);
const q = (id, domain = 'd1', extra = {}) => ({ id, hash: `h-${id}`, domain, task: domain === 'd1' ? '1.1' : '2.1', pool: 'practice', select: 1,
  options: [{ id: 'a', correct: true }, { id: 'b', correct: false }, { id: 'c', correct: false }, { id: 'd', correct: false }], ...extra });
const answer = (question, correct, days, mode = 'practice') => newEvent(question, correct, mode, at(days));

test('Leitner boxes: a right answer when due moves up, early review proves nothing, a miss goes back to box 1', () => {
  const a = q('a');
  const box = events => reviewState(events, [a]).get('a');
  assert.deepEqual(box([]), { box: 0, due: 0, last: null, seen: 0, right: 0, lastCorrect: null, guessed: false });
  assert.ok(isDue(box([]), T0));
  const e1 = answer(a, true, 0);
  assert.equal(box([e1]).box, 1);
  assert.equal(box([e1]).due, T0 + GAPS[1] * DAY);
  // Right again an hour later: not due yet, so still box 1.
  const early = answer(a, true, 0.04);
  assert.equal(box([e1, early]).box, 1);
  assert.equal(box([e1, early]).seen, 2);
  const e2 = answer(a, true, 1);
  assert.equal(box([e1, e2]).box, 2);
  assert.equal(box([e1, e2]).due, T0 + (1 + GAPS[2]) * DAY);
  const miss = answer(a, false, 2);
  assert.deepEqual([box([e1, e2, miss]).box, box([e1, e2, miss]).due], [1, T0 + 3 * DAY]);
  // The top box holds: right answers when due keep it at 16 days.
  const climb = [0, 1, 4, 11, 27, 43].map(d => answer(a, true, d));
  assert.equal(box(climb).box, GAPS.length - 1);
  assert.equal(box(climb).due, T0 + (43 + 16) * DAY);
  // A reworded question starts over: old answers carry the old hash.
  assert.equal(reviewState([e1, e2], [{ ...a, hash: 'h-new' }]).get('a').box, 0);
  // Answers for questions that no longer exist are ignored.
  assert.equal(reviewState([answer(q('gone'), true, 0)], [a]).get('a').seen, 0);
});

test('logs merge by event id, oldest first, and drop malformed entries', () => {
  const a = q('a');
  const one = answer(a, true, 1), two = answer(a, false, 0);
  const merged = mergeEvents([one, two], [one, { eid: 'short', qid: 'a' }, null, 'x'], undefined);
  assert.deepEqual(merged.map(e => e.eid), [two.eid, one.eid]);
  assert.equal(mergeEvents([{ ...one, mode: 'cheat' }]).length, 0);
  assert.equal(mergeEvents([{ ...one, ts: 'yesterday' }]).length, 0);
});

test('an answer is right only when it picks exactly the right options', () => {
  const multi = q('m', 'd1', { select: 2, options: [{ id: 'a', correct: true }, { id: 'b', correct: true }, { id: 'c', correct: false }] });
  assert.ok(isCorrect(multi, ['b', 'a']));
  assert.ok(!isCorrect(multi, ['a']));
  assert.ok(!isCorrect(multi, ['a', 'b', 'c']));
  assert.ok(isCorrect(q('s'), ['a', 'a']));
  assert.ok(!isCorrect(q('s'), []));
});

test('a practice set puts due questions first and mixes domains', () => {
  const qs = [q('a1'), q('a2'), q('a3'), q('a4'), q('b1', 'd2'), q('b2', 'd2')];
  const events = [answer(qs[0], false, 0), answer(qs[1], true, 0), answer(qs[4], false, 0)];
  const states = reviewState(events, qs);
  const now = T0 + 1.5 * DAY;
  // a1 and b1 were missed (due after a day); a2 was right (due after a day too, box 1).
  const set = practiceSet(qs, states, { count: 4, now, random: seeded('x') });
  assert.equal(set.length, 4);
  assert.deepEqual(new Set(set.slice(0, 2).map(x => x.domain)), new Set(['d1', 'd2']), 'interleaved');
  assert.ok(set.filter(x => states.get(x.id).seen).length >= 3, 'answered-and-due first');
  assert.deepEqual(practiceSet(qs, states, { count: 10, filter: x => x.domain === 'd2', now }).map(x => x.domain), ['d2', 'd2']);
});

test('every due review is in a practice set before any new question, whatever its domain', () => {
  // Seven due in one domain, none in the other two: new questions must not push them out.
  const old = Array.from({ length: 7 }, (_, i) => q(`a${i}`));
  const fresh = ['d2', 'd3'].flatMap(d => Array.from({ length: 9 }, (_, i) => q(`${d}-${i}`, d)));
  const states = reviewState(old.map(x => answer(x, false, 0)), [...old, ...fresh]);
  const set = practiceSet([...fresh, ...old], states, { count: 10, now: T0 + 2 * DAY, random: seeded('y') });
  assert.equal(set.length, 10);
  assert.equal(set.filter(x => x.domain === 'd1').length, 7);
  assert.deepEqual(new Set(set.slice(0, 3).map(x => x.domain)), new Set(['d1', 'd2', 'd3']), 'and they are still asked in turns');
});

test('mock questions join review only after a mock has shown them', () => {
  const p = q('p'), m = q('m', 'd1', { pool: 'mock' });
  assert.deepEqual(reviewPool([p, m], reviewState([], [p, m])).map(x => x.id), ['p']);
  assert.deepEqual(reviewPool([p, m], reviewState([answer(m, false, 0, 'mock')], [p, m])).map(x => x.id), ['p', 'm']);
});

test('readiness weighs what is unknown by the domain\'s share of the exam', () => {
  const domains = [{ id: 'd1', name: 'Tools', weight: 60 }, { id: 'd2', name: 'Shell', weight: 40 }];
  const qs = [q('a1'), q('a2'), q('b1', 'd2'), q('b2', 'd2')];
  let r = readiness(domains, qs, reviewState([], qs));
  assert.equal(r.recommend, 'd1');
  const known = [answer(qs[0], true, 0), answer(qs[1], true, 0)];
  r = readiness(domains, qs, reviewState(known, qs));
  assert.deepEqual(r.rows[0], { id: 'd1', name: 'Tools', weight: 60, total: 2, seen: 2, right: 2, guessed: 0, accuracy: 1, gap: 0 });
  assert.equal(r.recommend, 'd2');
});

test('mock scoring: per domain, weakest tasks with lessons, and a scaled estimate through the pass mark', () => {
  const exam = { passing: { raw: 0.72, score: 720, scale: [100, 1000] } };
  assert.equal(scaledScore(exam, 0), 100);
  assert.equal(scaledScore(exam, 0.72), 720);
  assert.equal(scaledScore(exam, 1), 1000);
  assert.equal(scaledScore(exam, 0.36), 410);
  assert.equal(scaledScore({ passing: { raw: 0.7, score: null, scale: null } }, 0.5), null);
  const domains = [{ id: 'd1', name: 'Tools', weight: 60 }, { id: 'd2', name: 'Shell', weight: 40 }];
  const items = [q('a1'), q('a2', 'd1', { task: '1.2', lessonUrl: '/read/docs/10.md#x', lessonLabel: '10' }), q('b1', 'd2')];
  const report = scoreForm({ exam, domains, tasks: { '1.1': 'Tools', '1.2': 'Schemas', '2.1': 'Shell' } }, items, { a1: ['a'], a2: ['b'] });
  assert.equal(report.correct, 1);
  assert.equal(report.passed, false);
  assert.deepEqual(report.missed, ['a2', 'b1']);
  assert.deepEqual(report.domains.map(d => [d.id, d.correct, d.total]), [['d1', 1, 2], ['d2', 0, 1]]);
  assert.deepEqual(report.weakest.map(t => [t.task, t.correct, t.total]), [['1.2', 0, 1], ['2.1', 0, 1]]);
  assert.deepEqual(report.weakest[0].lessons, [{ url: '/read/docs/10.md#x', label: '10' }]);
});

test('seeded shuffles repeat; largest remainder splits by weight exactly', () => {
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], seeded('form-a')), shuffle([1, 2, 3, 4, 5], seeded('form-a')));
  assert.notDeepEqual(shuffle([1, 2, 3, 4, 5, 6, 7, 8], seeded('form-a')), shuffle([1, 2, 3, 4, 5, 6, 7, 8], seeded('form-b')));
  assert.deepEqual(apportion(5, [60, 40]), [3, 2]);
  // CCAR-F-shaped: 60 questions over five domains.
  assert.deepEqual(apportion(60, [27, 18, 15, 20, 20]), [16, 11, 9, 12, 12]);
  assert.deepEqual(apportion(7, [1, 1, 1]), [3, 2, 2]);
  assert.deepEqual(apportion(0, [50, 50]), [0, 0]);
});

test('mock forms: fixed per seed, weighted, spread across tasks, fresh before reused, and short pools reported', async t => {
  const course = await loadCourse(await demoCourse(t));
  const bank = await loadQuestions(course);
  const { forms, problems } = assembleForms(course, bank);
  assert.deepEqual(problems, []);
  const b = forms.get('mock-b');
  assert.equal(b.items.length, 5);
  assert.equal(b.minutes, 8);
  assert.deepEqual(assembleForms(course, bank).forms.get('mock-b').items, b.items, 'the same form every time');
  const picked = b.items.map(id => bank.questions.get(id));
  assert.ok(picked.every(x => x.pool === 'mock'));
  assert.deepEqual([picked.filter(x => x.domain === 'd1').length, picked.filter(x => x.domain === 'd2').length], [3, 2]);
  assert.ok(picked.some(x => x.task === '1.1') && picked.some(x => x.task === '1.2'), 'domain 1 covers both of its tasks');
  // A second form prefers questions the first didn't use, and says how many it had to repeat.
  const two = { ...course, mocks: [...course.mocks, { id: 'mock-c', title: 'C', kind: 'questions', drills: [], form: 'C', minutes: null, questions: 5 }] };
  const c = assembleForms(two, bank).forms.get('mock-c');
  const overlap = c.items.filter(id => b.items.includes(id)).length;
  assert.equal(c.reused, overlap);
  assert.equal(overlap, 3, '7 mock questions for two 5-question forms: 3 must repeat');
  // Too few for the weights: no form, and a problem naming the domain.
  const big = { ...course, mocks: course.mocks.map(m => (m.id === 'mock-b' ? { ...m, questions: 20 } : m)) };
  assert.deepEqual(assembleForms(big, bank).problems, ['mock-b: domain d1 needs 12 mock-pool questions, the pool has 4', 'mock-b: domain d2 needs 8 mock-pool questions, the pool has 3']);
  // Scenario exams draw a subset of scenarios; questions outside them are left out.
  const withScenario = { ...bank, questions: new Map([...bank.questions].map(([id, x]) => [id, x.pool === 'mock' && x.domain === 'd1' ? { ...x, scenario: 'weather-bot' } : x])) };
  const scen = { ...course, exam: { ...course.exam, scenarios: { pool: 2, perExam: 1 } } };
  const form = assembleForms(scen, withScenario).forms.get('mock-b');
  assert.deepEqual(form.scenarios, ['weather-bot']);
  assert.match(assembleForms(scen, withScenario).problems.join(), /^$/);
  const twoNeeded = { ...scen, exam: { ...scen.exam, scenarios: { pool: 2, perExam: 2 } } };
  assert.match(assembleForms(twoNeeded, withScenario).problems.join(), /draws 2 scenarios, but the mock pool has questions for 1/);
});

test('the answer log appends only new events, skips bad lines, and /dev/null keeps nothing', async t => {
  const root = await demoCourse(t);
  const file = join(root, 'log', 'reviews.jsonl');
  const a = q('a');
  const e1 = answer(a, true, 0), e2 = answer(a, false, 1);
  assert.deepEqual(await readReviews(file), { events: [], bad: 0 });
  assert.equal(await addReviews(file, [e1, e2]), 2);
  assert.equal(await addReviews(file, [e2, e1]), 0);
  await writeFile(file, (await readFile(file, 'utf8')) + 'not json\n{"eid":"x"}\n');
  const read = await readReviews(file);
  assert.deepEqual(read.events.map(e => e.eid), [e1.eid, e2.eid]);
  assert.equal(read.bad, 2);
  assert.equal(await addReviews('/dev/null', [e1]), 0);
});

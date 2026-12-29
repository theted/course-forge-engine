// What the practice page builds on: guesses, counts a learner can act on, where a session's questions
// come from, links into the page, and picking up where you left off.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bookmark, GAPS, inScope, isKnown, KINDS, newEvent, practiceHref, practiceSet, readiness, readPracticeQuery, reopen, reviewState, seeded, tally, tallyBy, validEvent,
} from '../study/public/practice.mjs';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T09:00:00Z');
const at = days => new Date(T0 + days * DAY);
const q = (id, extra = {}) => ({ id, hash: `h-${id}`, domain: 'd1', task: '1.1', module: '1', lesson: 'docs/10-a.md', pool: 'practice', ...extra });
const answer = (question, correct, days, options) => newEvent(question, correct, 'practice', at(days), options);

test('a right guess comes back tomorrow and is not known until it is right without guessing', () => {
  const a = q('a');
  const state = events => reviewState(events, [a]).get('a');
  // Two real answers put it in box 2; a guess when it is due sends it back.
  const climb = [answer(a, true, 0), answer(a, true, 1)];
  const guessed = state([...climb, answer(a, true, 4, { guess: true })]);
  assert.deepEqual([guessed.box, guessed.due, guessed.guessed, guessed.lastCorrect], [1, T0 + (4 + GAPS[1]) * DAY, true, true]);
  assert.equal(isKnown(guessed), false);
  const later = state([...climb, answer(a, true, 4, { guess: true }), answer(a, true, 5)]);
  assert.deepEqual([later.box, isKnown(later)], [2, true]);
  // A wrong guess is a miss like any other.
  const wrong = state([answer(a, false, 0, { guess: true })]);
  assert.deepEqual([wrong.guessed, isKnown(wrong)], [false, false]);
});

test('an event carries guess only when it was one, and nothing but a boolean is accepted', () => {
  assert.equal('guess' in newEvent(q('a'), true), false);
  assert.equal(newEvent(q('a'), true, 'practice', at(0), { guess: true }).guess, true);
  assert.ok(validEvent(answer(q('a'), true, 0, { guess: true })));
  assert.equal(validEvent({ ...answer(q('a'), true, 0), guess: 'yes' }), false);
});

test('a tally counts reviews that are due apart from questions never seen', () => {
  const qs = ['known', 'missed', 'guessed', 'new1', 'new2'].map(id => q(id));
  const events = [answer(qs[0], true, 0), answer(qs[0], true, 1), answer(qs[1], false, 0), answer(qs[2], true, 0, { guess: true })];
  const states = reviewState(events, qs);
  assert.deepEqual(tally(qs, states, T0 + 1.5 * DAY), { total: 5, seen: 3, fresh: 2, due: 2, known: 1, guessed: 1, missed: 1 });
  assert.equal(tally(qs, states, T0 + 0.5 * DAY).due, 0);
  assert.deepEqual(tally([], states), { total: 0, seen: 0, fresh: 0, due: 0, known: 0, guessed: 0, missed: 0 });
});

test('tallies per lesson leave out questions without one', () => {
  const qs = [q('a'), q('b', { lesson: 'docs/11-b.md' }), q('c', { lesson: null }), q('d')];
  const by = tallyBy(qs, reviewState([answer(qs[0], true, 0)], qs), x => x.lesson, T0);
  assert.deepEqual([...by].map(([k, t]) => [k, t.total, t.known]), [['docs/10-a.md', 2, 1], ['docs/11-b.md', 1, 0]]);
});

test('a session can hold only reviews that are due, only misses and guesses, or only new questions', () => {
  const qs = ['known', 'missed', 'guessed', 'new'].map(id => q(id));
  const events = [answer(qs[0], true, 0), answer(qs[1], false, 1), answer(qs[2], true, 1, { guess: true })];
  const states = reviewState(events, qs);
  const ids = (kind, days) => practiceSet(qs, states, { kind, now: T0 + days * DAY, random: seeded('s') }).map(x => x.id).sort();
  assert.deepEqual(ids('due', 1.5), ['known']);
  assert.deepEqual(ids('due', 3), ['guessed', 'known', 'missed']);
  assert.deepEqual(ids('missed', 1.5), ['guessed', 'missed'], 'misses can be practised before they are due');
  assert.deepEqual(ids('new', 1.5), ['new']);
  assert.equal(ids('mixed', 1.5).length, 4);
});

test('scopes: the whole bank, a domain, a task statement, a module or a lesson', () => {
  const a = q('a');
  for (const scope of ['', 'domain:d1', 'task:1.1', 'module:1', 'lesson:docs/10-a.md']) assert.ok(inScope(scope, a), scope);
  for (const scope of ['domain:d2', 'task:1.2', 'module:2', 'lesson:docs/11-b.md', 'planet:mars']) assert.ok(!inScope(scope, a), scope);
  assert.ok(!inScope('lesson:docs/10-a.md', q('b', { lesson: null })));
});

test('a link to the practice page reads back as it was written, and nonsense is dropped', () => {
  assert.equal(practiceHref(), '/practice');
  for (const kind of KINDS) {
    const wanted = { scope: 'lesson:docs/10-a & b.md', kind, count: 7, go: true };
    const href = practiceHref(wanted);
    assert.deepEqual(readPracticeQuery(href.slice(href.indexOf('?'))), wanted);
  }
  assert.deepEqual(readPracticeQuery('?domain=d1'), { scope: 'domain:d1', kind: 'mixed', count: null, go: false });
  assert.deepEqual(readPracticeQuery('?kind=cheat&count=-3&go=yes'), { scope: '', kind: 'mixed', count: null, go: false });
  assert.equal(readPracticeQuery('?count=5000').count, null);
});

test('a kept session opens again with its questions, unless it is old or a question has changed', () => {
  const qs = [q('a'), q('b')];
  const byId = new Map(qs.map(x => [x.id, x]));
  const saved = JSON.parse(JSON.stringify(bookmark(qs, { results: [true] }, T0)));
  const open = reopen(saved, byId, { now: T0 + 3_600_000 });
  assert.deepEqual(open.items, qs);
  assert.deepEqual(open.results, [true]);
  assert.equal(reopen(saved, byId, { now: T0 + DAY }), null, 'too old');
  assert.equal(reopen(saved, new Map([['a', qs[0]], ['b', { ...qs[1], hash: 'reworded' }]]), { now: T0 }), null);
  assert.equal(reopen(saved, new Map([['a', qs[0]]]), { now: T0 }), null, 'a question is gone');
  for (const broken of [null, 'x', {}, { v: 1, ts: T0, items: [] }, { v: 1, items: [['a', 'h-a']] }, { v: 2, ts: T0, items: [['a', 'h-a']] }, { v: 1, ts: T0, items: ['a'] }])
    assert.equal(reopen(broken, byId, { now: T0 }), null, JSON.stringify(broken));
});

test('readiness counts a guess as seen but not right, and works without published weights', () => {
  const domains = [{ id: 'd1', name: 'Images', weight: null }, { id: 'd2', name: 'Pods', weight: null }];
  const qs = [q('a'), q('b'), q('c', { domain: 'd2' })];
  const { rows, recommend } = readiness(domains, qs, reviewState([answer(qs[0], true, 0), answer(qs[1], true, 0, { guess: true })], qs));
  assert.deepEqual([rows[0].seen, rows[0].right, rows[0].guessed, rows[0].accuracy], [2, 1, 1, 0.5]);
  assert.equal(recommend, 'd2');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { activity } from '../study/public/practice.mjs';

// Local noon on a fixed day, so the test reads the same in every time zone.
const noon = new Date(2026, 11, 17, 12).getTime();
const DAY = 86_400_000;
const answers = (...daysAgo) => daysAgo.map((n, i) => ({ eid: `e-${i}`, ts: new Date(noon - n * DAY).toISOString() }));

test('practice activity: the last 14 days and the run of days in a row', () => {
  const none = activity([], { now: noon });
  assert.equal(none.days.length, 14);
  assert.deepEqual([none.streak, none.active, none.today], [0, 0, false]);

  const run = activity(answers(0, 0, 1, 2, 5), { now: noon });
  assert.deepEqual([run.streak, run.active, run.today], [3, 4, true]);
  assert.deepEqual(run.days.slice(-3).map(d => d.count), [1, 1, 2]);

  // Today without answers yet doesn't break a run; a whole missed day does.
  assert.deepEqual(activity(answers(1, 2), { now: noon }).streak, 2);
  assert.deepEqual(activity(answers(2, 3), { now: noon }).streak, 0);
  // Older than the window: counted for nothing shown, but part of a long run.
  assert.equal(activity(answers(...Array.from({ length: 20 }, (_, i) => i)), { now: noon }).streak, 20);
});

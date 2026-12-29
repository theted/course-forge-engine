import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { loadCourse } from '../lib/course.mjs';
import { assembleForms } from '../lib/mockform.mjs';
import { loadQuestions } from '../lib/questions.mjs';
import { mockCommand } from '../lib/quiz.mjs';
import { readReviews } from '../lib/reviews.mjs';
import { cli, demoCourse } from './helpers.mjs';

const setup = async t => {
  const root = await demoCourse(t);
  const env = { COURSE_PROGRESS: join(root, 'progress.tsv'), COURSE_REVIEWS: join(root, 'reviews.jsonl') };
  const course = await loadCourse(root);
  return { root, env, course, bank: await loadQuestions(course) };
};
// The letter of each right option, in authored order (what --in-order shows).
const letters = q => q.options.map((o, i) => (o.correct ? String.fromCharCode(65 + i) : null)).filter(Boolean).join(',');

test('quiz asks, explains every option, and logs each answer as it goes', async t => {
  const { root, env } = await setup(t);
  // In order, two per domain interleaved: d1-additional-properties (C), d2-arg-count (A), ...
  const run = cli(root, ['quiz', '--in-order', '--n', '3'], env, 'c\nb\nx\n\nq\n');
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Question 1 of 3 · Tool design · task 1\.2 · new/);
  assert.match(run.stdout, /Correct\.\n  {3}A\) required only demands/);
  assert.match(run.stdout, /✓ C\) By default any property not named/);
  assert.match(run.stdout, /Question 2 of 3 · Shell automation/);
  assert.match(run.stdout, /Not quite: the answer is A\./);
  assert.match(run.stdout, /Read: docs\/20-shell-scripts\.md#20-scripts-that-fail-well/);
  assert.match(run.stdout, /Answer with one letter from A to D\./);
  assert.match(run.stdout, /Skipped: it comes back in a later round\./);
  assert.match(run.stdout, /2 answered, 1 right\. 0 due for review now, 7 not seen yet\./);
  const { events } = await readReviews(env.COURSE_REVIEWS);
  assert.deepEqual(events.map(e => [e.qid, e.correct, e.mode]), [['d1-additional-properties', true, 'practice'], ['d2-arg-count', false, 'practice']]);
  // Scoped to a domain, new ones only: what was just answered is left out.
  const fresh = cli(root, ['quiz', 'd1', '--new', '--in-order', '--n', '20'], env, '');
  assert.doesNotMatch(fresh.stdout, /additional properties/i);
  assert.match(fresh.stdout, /· Tool design ·/);
  assert.doesNotMatch(fresh.stdout, /· Shell automation ·/);
  // Nothing answered today is due today; the one missed can be won back at once.
  assert.match(cli(root, ['quiz', '--due'], env, '').stdout, /Nothing is due\./);
  assert.match(cli(root, ['quiz', '--missed'], env, '').stdout, /Question 1 of 1 · Shell automation/);
  assert.match(cli(root, ['quiz', '--due', '--new'], env).stderr, /--due and --new: choose one/);
  // A lesson's number asks that lesson's questions.
  const lesson = cli(root, ['quiz', '20', '--n', '20'], env, '');
  assert.match(lesson.stdout, /Question 1 of 3 · Shell automation/);
  assert.match(cli(root, ['quiz', 'd7'], env).stderr, /d7 is neither a domain \(d1, d2\) nor a task statement/);
});

test('a letter with a question mark is a guess: right counts, but it comes back like a miss', async t => {
  const { root, env } = await setup(t);
  const run = cli(root, ['quiz', '--in-order', '--n', '2'], env, 'c?\nb ?\n');
  assert.match(run.stdout, /Correct\.[\s\S]*A right guess comes back tomorrow, like a miss\./);
  const { events } = await readReviews(env.COURSE_REVIEWS);
  assert.deepEqual(events.map(e => [e.correct, e.guess]), [[true, true], [false, true]]);
  assert.match(cli(root, ['reviews'], env).stdout, /0 due for review now, 2 to win back, 7 of 9 not seen yet\./);
});

test('a passing mock records progress, every question goes to review, and a failing one exits 1', async t => {
  const { root, env, course, bank } = await setup(t);
  const form = assembleForms(course, bank).forms.get('mock-b');
  const right = form.items.map(id => letters(bank.questions.get(id))).join('\n') + '\n';
  const pass = cli(root, ['mock', 'mock-b', '--in-order'], env, right);
  assert.equal(pass.code, 0, pass.stdout + pass.stderr);
  assert.match(pass.stdout, /Mock exam B: 5 questions in 8 minutes/);
  assert.match(pass.stdout, /Score: 5 of 5 \(100%\)\. Estimated scaled score: 1000 \(pass mark 720\)\. Passed\./);
  assert.match(pass.stdout, /d1 Tool design \(60%\): 3 of 3/);
  assert.match(pass.stdout, /Recorded mock-b as passed\./);
  assert.match(await readFile(env.COURSE_PROGRESS, 'utf8'), /^mock-b\tpass\t/m);
  const fail = cli(root, ['mock', 'mock-b', '--in-order'], env, '\n\n\n\n\n');
  assert.equal(fail.code, 1);
  assert.match(fail.stdout, /Score: 0 of 5 \(0%\)\. Estimated scaled score: 100 \(pass mark 720\)\. Not passed yet\./);
  assert.match(fail.stdout, /Weakest task statements:/);
  assert.match(fail.stdout, /What you missed:/);
  const { events } = await readReviews(env.COURSE_REVIEWS);
  assert.equal(events.filter(e => e.mode === 'mock').length, 10);
  // Mock questions met in a mock join review (missed, so due tomorrow); the 9 practice questions are still new.
  assert.match(cli(root, ['reviews'], env).stdout, /0 due for review now, 5 to win back, 9 of 14 not seen yet \(including mock questions you have met\)\./);
  assert.match(cli(root, ['mock', 'mock-z'], env).stderr, /usage: bin\/course mock ID, one of: mock-b/);
});

test('reviews export and import move answers between machines without double counting', async t => {
  const { root, env } = await setup(t);
  cli(root, ['quiz', '--in-order', '--n', '2'], env, 'c\na\n');
  const exported = join(root, 'answers.json');
  assert.match(cli(root, ['reviews', 'export', exported], env).stdout, /Wrote 2 answers/);
  const data = JSON.parse(await readFile(exported, 'utf8'));
  assert.equal(data.course, 'demo');
  const other = { ...env, COURSE_REVIEWS: join(root, 'other.jsonl') };
  assert.match(cli(root, ['reviews', 'import', exported], other).stdout, /Imported 2 new answers/);
  assert.match(cli(root, ['reviews', 'import', exported], other).stdout, /Imported 0 new answers/);
  await writeFile(exported, JSON.stringify({ ...data, course: 'ex188' }));
  assert.match(cli(root, ['reviews', 'import', exported], other).stderr, /an export for "ex188", not demo/);
  const status = cli(root, ['reviews'], env).stdout;
  assert.match(status, /2 answers in /);
  assert.match(status, /d1 {3}Tool design +60% of the exam {3}1 of 6 seen, 1 right on the last try/);
  assert.match(status, /Practise next: d/);
});

// Runs mockCommand in-process with a scripted stdin and a fake clock; returns what it printed.
const runMock = async (t, { script, clock = { value: 0 } }) => {
  const { root, env, course, bank } = await setup(t);
  const saved = { p: process.env.COURSE_PROGRESS, r: process.env.COURSE_REVIEWS };
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of [['COURSE_PROGRESS', saved.p], ['COURSE_REVIEWS', saved.r]]) value === undefined ? delete process.env[key] : (process.env[key] = value);
  });
  const printed = [];
  t.mock.method(console, 'log', (...a) => printed.push(a.join(' ')));
  t.mock.method(process.stdout, 'write', chunk => { printed.push(String(chunk)); return true; });
  const input = new PassThrough();
  const form = assembleForms(course, bank).forms.get('mock-b');
  const right = form.items.map(id => letters(bank.questions.get(id)));
  const done = mockCommand(course, ['mock-b', '--in-order'], { input, now: () => clock.value });
  // Waits until the mock is asking its next question (the n-th prompt).
  const tick = async (n = 1) => {
    while (printed.filter(l => /Enter to skip, q to stop/.test(l)).length < n) await new Promise(resolve => setImmediate(resolve));
  };
  await script({ input, right, clock, tick, minutes: form.minutes });
  const code = await done;
  return { code, out: printed.join('\n'), env, course };
};
const exists = path => access(path).then(() => true, () => false);

test('an answer typed after the deadline is discarded, and the mock still submits', async t => {
  const r = await runMock(t, {
    script: async ({ input, right, clock, tick, minutes }) => {
      await tick();
      clock.value = minutes * 60_000 + 1; // the learner sat on question 1 until after time was up
      input.write(`${right[0]}\n`);
    },
  });
  assert.match(r.out, /Time is up\. That answer came too late/);
  assert.match(r.out, /Score: 0 of 5/);
  const { events } = await readReviews(r.env.COURSE_REVIEWS);
  // Question 1 is a miss; the four that were never reached are not.
  assert.deepEqual(events.map(e => e.correct), [false]);
});

test('the mock submits at the deadline without waiting for an answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const r = await runMock(t, {
    script: async ({ clock, tick, minutes }) => {
      await tick();
      clock.value = minutes * 60_000;
      t.mock.timers.tick(minutes * 60_000);
    },
  });
  assert.match(r.out, /Time is up/);
  assert.match(r.out, /Score: 0 of 5/);
});

test('quitting a mock asks: abandon records nothing, submit scores the answered ones', async t => {
  const abandoned = await runMock(t, {
    script: async ({ input, right }) => input.end(`${right[0]}\n${right[1]}\nq\na\n`),
  });
  assert.equal(abandoned.code, 1);
  assert.match(abandoned.out, /Stopped with 2 of 5 answered/);
  assert.match(abandoned.out, /Abandoned: nothing was scored or recorded\./);
  assert.doesNotMatch(abandoned.out, /Score:/);
  assert.equal(await exists(abandoned.env.COURSE_REVIEWS), false);
  assert.equal(await exists(abandoned.env.COURSE_PROGRESS), false);
  // Ctrl-D (the input ends) submits: only an explicit `a` abandons.
  const eof = await runMock(t, { script: async ({ input, right }) => input.end(`${right[0]}\n`) });
  assert.doesNotMatch(eof.out, /Abandoned/);
  assert.match(eof.out, /Score: 1 of 5/);
  const submitted = await runMock(t, {
    script: async ({ input, right }) => input.end(`${right[0]}\n${right[1]}\nq\ns\n`),
  });
  assert.match(submitted.out, /Score: 2 of 5/);
  // The two answers and the question on screen when it was stopped; the two after it were never shown.
  assert.deepEqual((await readReviews(submitted.env.COURSE_REVIEWS)).events.filter(e => e.mode === 'mock').map(e => e.correct).sort(), [false, true, true]);
});

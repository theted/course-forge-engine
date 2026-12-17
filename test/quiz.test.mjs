import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { loadCourse } from '../lib/course.mjs';
import { assembleForms } from '../lib/mockform.mjs';
import { loadQuestions } from '../lib/questions.mjs';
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
  assert.match(run.stdout, /Skipped: it stays due\./);
  assert.match(run.stdout, /2 answered, 1 right\./);
  const { events } = await readReviews(env.COURSE_REVIEWS);
  assert.deepEqual(events.map(e => [e.qid, e.correct, e.mode]), [['d1-additional-properties', true, 'practice'], ['d2-arg-count', false, 'practice']]);
  // Scoped and due-only: what was just answered is not due again today.
  const due = cli(root, ['quiz', 'd1', '--due', '--in-order', '--n', '20'], env, '');
  assert.doesNotMatch(due.stdout, /additional properties/i);
  assert.match(due.stdout, /· Tool design ·/);
  assert.doesNotMatch(due.stdout, /· Shell automation ·/);
  assert.match(cli(root, ['quiz', 'd7'], env).stderr, /d7 is neither a domain \(d1, d2\) nor a task statement/);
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
  // Mock questions met in a mock join review (missed, so due tomorrow); the 9 unseen practice questions are due now.
  assert.match(cli(root, ['reviews'], env).stdout, /9 of 14 questions in review are due now \(including mock questions you have met\)/);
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

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadCourse, parseCourse } from '../lib/course.mjs';
import { mergeRecords, progressSnapshot, readProgress, recordProgress, removeProgress } from '../lib/progress.mjs';
import { cli, DEMO, demoCourse } from './helpers.mjs';

const course = parseCourse(await readFile(join(DEMO, 'course.yaml'), 'utf8'));
const withEnvs = parseCourse((await readFile(join(DEMO, 'course.yaml'), 'utf8')) + '\nenvironments: [host, lab, exam]\n');

test('snapshot agrees with the CLI for partials, twins and mock exams', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'progress.tsv');
  const text = '01\tpass\t2026-11-28\n01\tpartial\t2026-11-29\n03\tpass\t2026-11-30\nmock-a\tpass\t2026-12-01\n';
  await writeFile(file, text);
  // The CLI and the study app read the record merged, best line per task: the pass outranks the later partial.
  assert.equal(progressSnapshot(course, text).records['01'].status, 'partial');
  const snapshot = progressSnapshot(course, mergeRecords(course, text));
  assert.deepEqual(snapshot, {
    records: {
      '01': { status: 'pass', date: '2026-11-28', env: 'host' },
      '03': { status: 'pass', date: '2026-11-30', env: 'host' },
      'mock-a': { status: 'pass', date: '2026-12-01', env: 'host' },
    },
    done: 2, total: 4, next: '02',
  });
  const status = cli(dir, ['progress'], { COURSE_PROGRESS: file }).stdout;
  assert.ok(status.includes(`${snapshot.done} of ${snapshot.total} core drills and mock exams passed`));
  assert.match(status, /\[x\] 01\s+[^\n]+2026-11-28/);
  assert.match(status, /\[x\] 03\s+[^\n]+\(optional twin\)\s+2026-11-30/);
  assert.match(status, /\[x\] mock-a\s+[^\n]+2026-12-01/);
  assert.ok(cli(dir, ['progress', 'next'], { COURSE_PROGRESS: file }).stdout.startsWith(`Next: ${snapshot.next},`));
});

test('an unknown task id is skipped with a warning, not fatal, and stays in the file', async () => {
  const text = '01\tpass\t2024-02-29\n99\tpass\t2026-03-01\n__proto__\tpass\t2026-03-01\n';
  const snap = progressSnapshot(course, text);
  assert.equal(snap.records['01'].status, 'pass');
  assert.deepEqual(snap.unknown, ['99', '__proto__']);
  assert.match(snap.warning, /99, __proto__/);
  assert.equal(Object.hasOwn(snap.records, '99'), false);
  const dir = await mkdtemp(join(tmpdir(), 'cfe02-'));
  const file = join(dir, 'progress.tsv');
  await writeFile(file, text);
  await recordProgress(course, file, '02', 'pass', { env: course.environments[0], date: '2026-03-02' });
  assert.match(await readFile(file, 'utf8'), /^99\tpass\t2026-03-01$/m);
  await rm(dir, { recursive: true });
});

test('malformed progress identifies the bad row rather than reporting an empty or completed course', () => {
  for (const bad of [
    '02\tpass', '02\tpass\t2026-03-01\thost\textra', '02\tskip\t2026-03-01',
    '02\tpass\t', '02\tpass\t2026-02-29', '02\tpass\tyesterday',
    '02\tpass\t2026-03-01\tmars',
  ]) {
    assert.throws(() => progressSnapshot(course, `01\tpass\t2024-02-29\n${bad}`),
      { name: 'SyntaxError', message: /progress.*line 2/i }, bad);
  }
});

test('merged records keep the best result per task, ranking environments in course order', () => {
  const lab = '01\tpass\t2026-12-08\tlab\n02\tpartial\t2026-12-08\texam\n';
  const host = '01\tpass\t2026-11-30\thost\n02\tpass\t2026-12-01\thost\n';
  const merged = progressSnapshot(withEnvs, mergeRecords(withEnvs, lab, host));
  assert.deepEqual(merged.records['01'], { status: 'pass', date: '2026-12-08', env: 'lab' });
  // A pass anywhere beats a partial in a stronger environment.
  assert.deepEqual(merged.records['02'], { status: 'pass', date: '2026-12-01', env: 'host' });
  assert.throws(() => progressSnapshot(course, mergeRecords(course, lab)), { name: 'SyntaxError', message: /environment/ });
});

test('recording never downgrades, and /dev/null records nothing', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'nested', 'progress.tsv');
  assert.equal(await recordProgress(withEnvs, file, '01', 'partial', { env: 'host', date: '2026-12-01' }), true);
  assert.equal(await recordProgress(withEnvs, file, '01', 'pass', { env: 'host', date: '2026-12-02' }), true);
  assert.equal(await recordProgress(withEnvs, file, '01', 'partial', { env: 'exam', date: '2026-12-03' }), false);
  assert.equal(await recordProgress(withEnvs, file, '01', 'pass', { env: 'host', date: '2026-12-04' }), false);
  assert.equal(await recordProgress(withEnvs, file, '01', 'pass', { env: 'exam', date: '2026-12-05' }), true);
  assert.equal(await readFile(file, 'utf8'), '01\tpass\t2026-12-05\texam\n');
  assert.equal(await recordProgress(withEnvs, '/dev/null', '02', 'pass'), false);
  assert.equal(await removeProgress(file, '02'), false);
  assert.equal(await removeProgress(file, '01'), true);
  assert.equal(await readFile(file, 'utf8'), '');
});

test('readProgress returns raw TSV, treats only a missing file as empty, and never creates it', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'progress.tsv');
  assert.equal(await readProgress(file), '');
  const raw = 'mock-a\tpass\t2026-03-04\r\nbad record\r\n';
  await writeFile(file, raw, { flag: 'wx' });
  assert.equal(await readProgress(file), raw);
  await mkdir(join(dir, 'a-dir'));
  await assert.rejects(readProgress(join(dir, 'a-dir')), { code: 'EISDIR' });
});

test('a failing check records nothing, even when other checks passed', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'progress.tsv');
  assert.equal(cli(dir, ['setup', '01'], { COURSE_PROGRESS: file }).code, 0);
  const run = cli(dir, ['check', '01'], { COURSE_PROGRESS: file });
  assert.equal(run.code, 1);
  assert.match(run.stdout, /Result: 4 passed, 9 failed, 0 skipped/);
  assert.equal(await readProgress(file), '');
});

test('skipped checks make a partial pass, upgraded by a later full pass', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'progress.tsv');
  await mkdir(join(dir, 'work/02'), { recursive: true });
  await writeFile(join(dir, 'drills/checks/02.sh'), 'check "first passes" true\nskip "needs a tool this host lacks"\n');
  const partial = cli(dir, ['check', '02'], { COURSE_PROGRESS: file });
  assert.equal(partial.code, 1);
  assert.match(partial.stdout, /Result: 1 passed, 0 failed, 1 skipped/);
  assert.match(await readProgress(file), /^02\tpartial\t\d{4}-\d{2}-\d{2}\thost\n$/);
  await writeFile(join(dir, 'drills/checks/02.sh'), 'check "first passes" true\n');
  assert.equal(cli(dir, ['check', '02'], { COURSE_PROGRESS: file }).code, 0);
  assert.match(await readProgress(file), /^02\tpass\t/);
  // A skip-only run grades nothing and records nothing.
  await writeFile(join(dir, 'drills/checks/01.mjs'), "console.log('  SKIP no credentials');\n");
  assert.match(cli(dir, ['check', '01'], { COURSE_PROGRESS: file }).stdout, /0 passed, 0 failed, 1 skipped/);
  assert.doesNotMatch(await readProgress(file), /^01\t/m);
});

test('the last mock is a core step; once recorded, partials and missing twins do not supply a next step', async t => {
  const dir = await demoCourse(t);
  const file = join(dir, 'progress.tsv');
  await writeFile(file, '01\tpartial\t2026-03-01\n02\tpass\t2026-03-01\n');
  const c = await loadCourse(dir);
  let snapshot = progressSnapshot(c, await readProgress(file));
  assert.equal(snapshot.next, 'mock-a');
  assert.ok(cli(dir, ['progress', 'next'], { COURSE_PROGRESS: file }).stdout.startsWith('Next: mock-a,'));
  assert.match(cli(dir, ['progress', 'mark', 'mock-a'], { COURSE_PROGRESS: file }).stdout, /Recorded mock-a as passed/);
  snapshot = progressSnapshot(c, await readProgress(file));
  assert.equal(snapshot.records['mock-a'].status, 'pass');
  // A questions mock is next: taken in the study app or with bin/course mock.
  assert.equal(snapshot.next, 'mock-b');
  assert.match(cli(dir, ['progress', 'next'], { COURSE_PROGRESS: file }).stdout, /Take it: +in the study app \(bin\/course study\), or bin\/course mock mock-b/);
  assert.match(cli(dir, ['progress', 'mark', 'mock-b'], { COURSE_PROGRESS: file }).stdout, /Recorded mock-b as passed/);
  snapshot = progressSnapshot(c, await readProgress(file));
  assert.equal(snapshot.done, 3);
  assert.equal(snapshot.next, null);
  assert.match(cli(dir, ['progress', 'next'], { COURSE_PROGRESS: file }).stdout, /^Every core task has a record/);
  assert.match(cli(dir, ['progress', 'unmark', '1'], { COURSE_PROGRESS: file }).stdout, /Removed the record for 01/);
  assert.equal(cli(dir, ['progress', 'mark', '42'], { COURSE_PROGRESS: file }).code, 2);
  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD, where the learner is
  assert.equal(cli(dir, ['progress', 'raw'], { COURSE_PROGRESS: file }).stdout, `02\tpass\t2026-03-01\nmock-a\tpass\t${today}\thost\nmock-b\tpass\t${today}\thost\n`);
});

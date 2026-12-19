import assert from 'node:assert/strict';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { loadCourse } from '../lib/course.mjs';
import { checkerFor, gradeTask, runChecker, tally, verdict } from '../lib/harness.mjs';
import { runnable, selftest } from '../lib/selftest.mjs';
import { audit } from '../lib/audit.mjs';
import { createCatalog } from '../study/catalog.mjs';
import { cli, demoCourse, ENGINE, git } from './helpers.mjs';

const quiet = () => {};
const exists = path => access(path).then(() => true, () => false);

test('tally counts only the protocol lines, and verdict never records a failure', () => {
  const counts = tally(['Drill 01', '  PASS a', '  FAIL b', '         hint', '  SKIP c', '  \x1b[32mPASS\x1b[0m d', 'PASS not indented']);
  assert.deepEqual(counts, { pass: 2, fail: 1, skip: 1, failed: ['b'] });
  assert.equal(verdict({ pass: 3, fail: 0, skip: 0 }), 'pass');
  assert.equal(verdict({ pass: 3, fail: 0, skip: 1 }), 'partial');
  assert.equal(verdict({ pass: 3, fail: 1, skip: 0 }), 'fail');
  assert.equal(verdict({ pass: 0, fail: 0, skip: 2 }), 'skip');
  assert.equal(verdict({ pass: 0, fail: 0, skip: 0 }, 1), 'error');
  assert.equal(verdict({ pass: 0, fail: 0, skip: 0 }, 0), 'skip');
  assert.equal(verdict({ pass: 3, fail: 0, skip: 0 }, 1), 'pass'); // `[ x ] && ok` as the last line
  assert.equal(verdict({ pass: 3, fail: 0, skip: 1 }, 1), 'partial'); // `requires_linux || return`
  assert.equal(verdict({ pass: 3, fail: 0, skip: 0 }, 127), 'error');
  assert.equal(verdict({ pass: 3, fail: 0, skip: 0 }, 137), 'error');
  assert.equal(verdict({ pass: 3, fail: 0, skip: 0 }, null), 'error');
  assert.equal(verdict({ pass: 3, fail: 1, skip: 0 }, 1), 'fail');
  assert.equal(verdict({ pass: 0, fail: 0, skip: 2 }, 1), 'skip');
});

test('checkers get the course, the workspace and the drill, and a crash is an error, not a pass', async t => {
  const root = await demoCourse(t);
  const course = await loadCourse(root);
  const work = join(root, 'work', '01');
  await mkdir(work, { recursive: true });
  const file = join(root, 'drills/checks/01.mjs');
  await writeFile(file, [
    "import { check, work, Skip, readJson, fail } from 'course-forge-engine/assert';",
    "await check('sees its drill', () => process.env.DRILL === '01');",
    "await check('returns false', () => false);",
    "await check('needs a tool', () => { throw new Skip('install it'); });",
    "await check('stays in the workspace', () => { try { work('../02/x'); } catch { return true; } return false; });",
    "await check('missing file explains itself', () => readJson('nope.json'));",
    "throw fail('boom');",
  ].join('\n'));
  const lines = [];
  const r = await runChecker(course, '01', file, { work, onLine: l => lines.push(l) }).done;
  assert.deepEqual([r.counts.pass, r.counts.fail, r.counts.skip], [2, 2, 1]);
  assert.ok(lines.includes('  SKIP needs a tool: install it'), lines.join('\n'));
  assert.ok(lines.some(l => /nope\.json/.test(l)), lines.join('\n'));
  assert.equal(r.status, 'fail');
  // Nothing printed, non-zero exit: an error, which records nothing.
  await writeFile(file, "process.exit(3);\n");
  assert.equal((await runChecker(course, '01', file, { work }).done).status, 'error');
  // A bash checker sources the engine helpers.
  const sh = join(root, 'drills/checks/02.sh');
  await writeFile(sh, 'check "workspace is set" test -d "$WORK"\ncheck "drill id" eq "$DRILL" 02\n');
  await mkdir(join(root, 'work/02'));
  const b = await runChecker(course, '02', sh, { work: join(root, 'work/02') }).done;
  assert.equal(b.status, 'pass');
  assert.equal(await checkerFor(root, '03'), join(root, 'drills/checks/03.mjs'));
  assert.equal(await checkerFor(root, '42'), null);
});

test('a checker that crashes after printing PASS lines is an error and records nothing', async t => {
  const root = await demoCourse(t);
  const course = await loadCourse(root);
  const work = join(root, 'work', '02');
  await mkdir(work, { recursive: true });
  await writeFile(join(root, 'drills/checks/02.sh'), 'ok "one"\nok "two"\nok "three"\nnosuchcommand_xyz\n');
  const lines = [];
  const progressFile = join(root, 'crash-progress.tsv');
  const r = await runChecker(course, '02', join(root, 'drills/checks/02.sh'), { work }).done;
  assert.equal(r.counts.pass, 3);
  assert.equal(r.status, 'error');
  const g = await gradeTask(course, '02', { progressFile, out: l => lines.push(l) });
  assert.equal(g.status, 'error');
  await writeFile(join(root, 'drills/checks/02.sh'), 'ok "one"\nskip "no tool" || true\nfalse\n');
  const partial = await runChecker(course, '02', join(root, 'drills/checks/02.sh'), { work }).done;
  assert.equal(partial.code, 1);
  assert.equal(partial.status, partial.counts.skip ? 'partial' : 'pass');
  assert.equal(await exists(progressFile), false, lines.join('\n'));
});

test('a checker that hangs is stopped at its time limit', async t => {
  const root = await demoCourse(t);
  const course = await loadCourse(root);
  const file = join(root, 'drills/checks/02.sh');
  await writeFile(file, 'ok "started"\nsleep 30\n');
  await mkdir(join(root, 'work/02'), { recursive: true });
  const started = Date.now();
  const r = await runChecker(course, '02', file, { work: join(root, 'work/02'), timeout: 500 }).done;
  assert.ok(Date.now() - started < 5000);
  assert.notEqual(r.status, 'pass');
});

test('selftest proves the demo: fresh fails, the solution passes, every mutant is caught', async t => {
  const course = await loadCourse(await demoCourse(t));
  const results = await selftest(course, undefined, { out: quiet });
  assert.deepEqual(results.map(r => [r.id, r.ok, r.skipped]), [['01', true, false], ['02', true, false], ['03', true, false]]);
});

test('selftest catches a checker that accepts anything, and a mutant it misses', async t => {
  const root = await demoCourse(t);
  await writeFile(join(root, 'drills/checks/03.mjs'), "import { check } from 'course-forge-engine/assert';\nawait check('anything goes', () => true);\n");
  await writeFile(join(root, 'drills/mutants/01-days-unbounded/expect'), 'a check that does not exist\n');
  const course = await loadCourse(root);
  const lines = [];
  const results = await selftest(course, ['01', '03'], { out: l => lines.push(l) });
  assert.equal(results[0].ok, false);
  assert.match(results[0].notes.join('\n'), /mutant 01-days-unbounded was not caught/);
  assert.equal(results[1].ok, false);
  assert.match(results[1].notes.join('\n'), /fresh state PASSES/);
  // The CLI exits non-zero, so CI fails.
  assert.equal(cli(root, ['selftest', '03']).code, 1);
});

test('selftest runs live kinds only when asked, and never records progress', async t => {
  assert.equal(runnable({ kind: 'artifact' }), null);
  assert.match(runnable({ kind: 'claude-api' }), /--live-claude/);
  assert.match(runnable({ kind: 'aws-live' }), /--live-aws/);
  assert.match(runnable({ kind: 'host' }), /--host/);
  assert.equal(runnable({ kind: 'claude-api' }, { liveClaude: true }), null);
  const root = await demoCourse(t);
  const progress = join(root, 'progress.tsv');
  const run = cli(root, ['selftest'], { COURSE_PROGRESS: progress });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Selftest: 3 drills verified, 0 failed, 0 skipped/);
  assert.equal(await exists(progress), false);
  assert.equal(await exists(join(root, 'work')), false, 'selftest works in temp dirs, never in work/');
});

test('the audit passes the demo, and names each kind of gap', async t => {
  const root = await demoCourse(t);
  let course = await loadCourse(root);
  let report = await audit(course, { catalog: await createCatalog(root, course) });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, ['drill 03 has no mutants: nothing proves its checker rejects a near miss']);
  assert.deepEqual(report.matrix.map(r => [r.task, r.lessons.length, r.drills.length]), [['1.1', 1, 1], ['1.2', 1, 2], ['2.1', 1, 1]]);

  // Break it: a lesson loses its tasks, a checker loses its sheet, a mutant its expect, a link its target.
  const lesson = join(root, 'docs/20-shell-scripts.md');
  await writeFile(lesson, (await readFile(lesson, 'utf8')).replace('tasks: ["2.1"]', 'tasks: []').replace('[drill 02](../drills/02-greet-script.md)', '[drill 02](../drills/02-missing.md)'));
  await writeFile(join(root, 'drills/checks/07.mjs'), '');
  await rm(join(root, 'drills/mutants/02-usage-on-stdout/expect'));
  await rm(join(root, 'drills/solutions/03'), { recursive: true });
  // The reader shows what Git tracks, so the edited lesson is staged like an author would.
  git(root, 'add', '-A');
  course = await loadCourse(root);
  report = await audit(course, { catalog: await createCatalog(root, course) });
  const errors = report.errors.join('\n');
  assert.match(errors, /task 2\.1 .* is taught by no lesson/);
  assert.match(errors, /drills\/checks\/07\.mjs has no task sheet/);
  assert.match(errors, /drills\/mutants\/02-usage-on-stdout: no expect file/);
  assert.match(errors, /drill 03 has no reference solution/);
  assert.match(errors, /docs\/20-shell-scripts\.md: link "drill 02" goes nowhere/);
  assert.equal(cli(root, ['audit']).code, 1);
});

test('the CLI sets up without overwriting, resets on request, and grades everything at once', async t => {
  const root = await demoCourse(t);
  const env = { COURSE_PROGRESS: join(root, 'progress.tsv') };
  assert.equal(cli(root, ['setup', '1'], env).code, 0);
  const tools = join(root, 'work/01/tools.json');
  await writeFile(tools, '[]\n');
  assert.match(cli(root, ['setup', '01'], env).stdout, /kept|exists|--force/i);
  assert.equal(await readFile(tools, 'utf8'), '[]\n');
  assert.equal(cli(root, ['reset', '01'], env).code, 2, 'reset needs --yes');
  assert.equal(cli(root, ['reset', '01', '--yes'], env).code, 0);
  assert.equal(await exists(tools), false);
  // check all: one line per task, exit 1 while anything is unpassed.
  const all = cli(root, ['check', 'all'], env);
  assert.equal(all.code, 1);
  assert.match(all.stdout, /Drill 01 - Define a forecast tool[\s\S]*Drill 02 - Write a script/);
  assert.equal(cli(root, ['check', '42'], env).code, 2);
  assert.match(cli(root, ['mock', 'mock-a'], env).stderr, /mock-a is graded from your drills: bin\/course check mock-a/);
  assert.match(cli(root, ['help']).stdout, /check ID\.\.\. \| all/);
});

// Hands-on exams and labs: a course whose drills change a machine, run in a lab when this
// machine is an ordinary one, and must survive a reboot. The "lab" here is a script that copies the
// course aside and runs bash there; machine state lives in .lab/state, and a "reboot" clears the
// runtime-* files in it but keeps the enabled-* ones.
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { CourseError, drillMeta, loadCourse, parseCourse } from '../lib/course.mjs';
import { currentEnvironment, viaLab } from '../lib/progress.mjs';
import { selftest } from '../lib/selftest.mjs';
import { cli } from './helpers.mjs';

const exists = path => access(path).then(() => true, () => false);

const MANIFEST = `engine: 1
slug: handson
title: Hands-on course
exam:
  name: Hands-on Exam
  code: HO-1
  minutes: 150
domains:
  - id: d1
    name: Services
    tasks:
      "1.1": Keep a service running across reboots
modules:
  - id: 1
    title: Services
    docs: ["10"]
    core: ["01", "02"]
environments: [host, lab, rhel]
lab:
  run: lab/run.sh
  env: lab
  detect: lab/detect.sh
  reboot: lab/reboot.sh
`;

const FILES = {
  'course.yaml': MANIFEST,
  'docs/10-services.md': '---\ntasks: ["1.1"]\n---\n# 10: Services\n',
  'lab/run.sh': `#!/usr/bin/env bash
root="$(cd "$(dirname "$0")/.." && pwd)"
rm -rf "$root/.lab/copy"; mkdir -p "$root/.lab/copy" "$root/.lab/state"
cp -r "$root/drills" "$root/.lab/copy/"
export STATE="$root/.lab/state"
cd "$root/.lab/copy" && exec bash -s
`,
  'lab/detect.sh': '#!/usr/bin/env bash\necho "${FAKE_ENV:-host}"\n',
  'lab/reboot.sh': '#!/usr/bin/env bash\nrm -f "$(cd "$(dirname "$0")/.." && pwd)"/.lab/state/runtime-*\n',
  'drills/01-enable.md': '---\nkind: host\nminutes: 5\ntasks: ["1.1"]\npersist: true\n---\n# Drill 01: Enable it\n',
  'drills/02-start.md': '---\nkind: host\nminutes: 5\ntasks: ["1.1"]\npersist: true\n---\n# Drill 02: Start it\n',
  'drills/checks/01.sh': 'check "01 is enabled" test -f "$STATE/enabled-01"\ncheck "runs in the lab copy" eq "$COURSE_ENV" lab\n',
  'drills/checks/02.sh': 'check "setup ran" test -f "$STATE/setup-02"\ncheck "02 is running" test -f "$STATE/runtime-02"\n',
  'drills/fixtures/reset.sh': 'rm -f "$STATE"/*-0*\ntouch "$STATE/reset-ran"\n',
  'drills/fixtures/02/setup.sh': 'touch "$STATE/setup-02"\necho "set up in $PWD"\n',
  'drills/solutions/01/apply.sh': 'touch "$STATE/enabled-01"\n',
  'drills/solutions/02/apply.sh': 'touch "$STATE/runtime-02"\n',
  'drills/mutants/01-not-enabled/apply.sh': 'rm -f "$STATE/enabled-01"\n',
  'drills/mutants/01-not-enabled/expect': '01 is enabled\n',
};

const labCourse = async t => {
  const root = await mkdtemp(join(tmpdir(), 'course-lab-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
    if (path.startsWith('lab/')) await chmod(join(root, path), 0o755);
  }
  return root;
};

const parses = yaml => parseCourse(yaml);
const fails = (yaml, pattern) => assert.throws(() => parseCourse(yaml), e => e instanceof CourseError && pattern.test(e.message));

test('a hands-on exam needs no question count, weights or passing share, and has no question mocks', () => {
  const c = parses(MANIFEST);
  assert.equal(c.exam.handsOn, true);
  assert.equal(c.exam.questions, null);
  assert.equal(c.exam.passing.raw, null);
  assert.equal(c.domains[0].weight, null);
  assert.deepEqual(c.lab, { run: ['lab/run.sh'], env: 'lab', detect: ['lab/detect.sh'], reboot: ['lab/reboot.sh'] });
  const two = MANIFEST.replace('domains:\n', 'domains:\n  - id: d2\n    name: Images\n    weight: 50\n    tasks:\n      "2.1": Build an image\n');
  fails(two, /weight: a positive percentage \(on every domain, or on none\)/);
  fails(MANIFEST.replace('environments:', 'mocks:\n  - {id: mock-a, title: A, kind: questions}\nenvironments:'), /hands-on exam .* drills mocks only/);
  fails(MANIFEST.replace('minutes: 150', 'minutes: 150\n  questions: 0'), /exam\.questions: a positive whole number/);
  // An exam with questions still needs weights and a passing share.
  fails(MANIFEST.replace('minutes: 150', 'minutes: 150\n  questions: 60\n  passing: {raw: 0.7}'), /domains\[0\]\.weight: a positive percentage$/);
  fails(MANIFEST.replace('minutes: 150', 'minutes: 150\n  questions: 60'), /exam\.passing\.raw/);
});

test('a lab names a stronger environment and only known keys; persist is for host drills', () => {
  fails(MANIFEST.replace('env: lab', 'env: host'), /lab\.env: .* one of lab, rhel/);
  fails(MANIFEST.replace('env: lab', 'env: cloud'), /lab\.env/);
  fails(MANIFEST.replace('  reboot: lab/reboot.sh', '  reboot: lab/reboot.sh\n  image: x'), /lab: unknown key "image"/);
  fails(MANIFEST.replace('  run: lab/run.sh\n', ''), /lab\.run/);
  const c = parses(MANIFEST);
  assert.equal(drillMeta(c, '01', { kind: 'host', persist: true }, 'x.md').persist, true);
  assert.throws(() => drillMeta(c, '01', { kind: 'artifact', persist: true }, 'x.md'), /persist: only host drills/);
});

test('host drills go to the lab only from the weakest environment, and COURSE_LOCAL keeps them here', async t => {
  const course = await loadCourse(await labCourse(t));
  const host = course.drills.get('01');
  assert.equal(currentEnvironment(course, {}), 'host');
  assert.equal(viaLab(course, host, {}), true);
  assert.equal(viaLab(course, { kind: 'artifact' }, {}), false);
  assert.equal(viaLab(course, host, { COURSE_LOCAL: '1' }), false);
  assert.equal(viaLab(course, host, { COURSE_ENV: 'rhel' }), false);
  const exam = await loadCourse(course.root);
  process.env.FAKE_ENV = 'rhel';
  t.after(() => delete process.env.FAKE_ENV);
  assert.equal(currentEnvironment(exam, {}), 'rhel', 'lab.detect says which environment this machine is');
  assert.equal(viaLab(exam, host, {}), false);
});

test('check, setup and reset all run in the lab, and a pass there is recorded as the lab', async t => {
  const root = await labCourse(t);
  const progress = join(root, 'progress.tsv');
  const env = { COURSE_PROGRESS: progress };

  const setup = cli(root, ['setup', '02'], env);
  assert.equal(setup.code, 0, setup.stderr);
  assert.match(setup.stdout, /Setting up drill 02 in the lab/);
  assert.match(setup.stdout, /set up in .*\.lab\/copy/);
  assert.doesNotMatch(setup.stdout, /work\/02\/ is ready/, 'a host drill has no workspace to announce');
  assert.ok(await exists(join(root, '.lab/state/setup-02')));
  assert.ok(!(await exists(join(root, 'work/02'))), 'nothing is written into the course on this machine');

  await writeFile(join(root, '.lab/state/enabled-01'), '');
  const check = cli(root, ['check', '01'], env);
  assert.equal(check.code, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /Drill 01 - Enable it {3}\(in the lab; COURSE_LOCAL=1 checks this machine\)/);
  assert.match(check.stdout, /PASS runs in the lab copy/);
  assert.match(await readFile(progress, 'utf8'), /^01\tpass\t\d{4}-\d\d-\d\d\tlab\n$/);

  const local = cli(root, ['check', '01'], { ...env, COURSE_LOCAL: '1' });
  assert.doesNotMatch(local.stdout, /\(in the lab/);
  assert.match(local.stdout, /FAIL 01 is enabled/, 'on this machine the lab state is out of reach');

  const ask = cli(root, ['reset', 'all'], env);
  assert.equal(ask.code, 2);
  assert.match(ask.stdout, /undoes what the drills built on the machine/);
  const reset = cli(root, ['reset', 'all', '--yes'], env);
  assert.equal(reset.code, 0, reset.stdout + reset.stderr);
  assert.match(reset.stdout, /Resetting the lab/);
  assert.ok(await exists(join(root, '.lab/state/reset-ran')));
  assert.ok(!(await exists(join(root, '.lab/state/enabled-01'))));
});

test('a host drill checked on this machine in a course with a lab: requires_* SKIP lines say how to use the lab', async t => {
  const root = await labCourse(t);
  await writeFile(join(root, 'drills/checks/02.sh'), 'requires_cmd no-such-tool-for-this-test || exit 0\ncheck "02 is running" test -f "$STATE/runtime-02"\n');
  const env = { COURSE_PROGRESS: join(root, 'progress.tsv') };
  const local = cli(root, ['check', '02'], { ...env, COURSE_LOCAL: '1' });
  assert.match(local.stdout, /SKIP needs 'no-such-tool-for-this-test' on this host\. Run bin\/course check 02 without COURSE_LOCAL=1, so it runs in the lab/);
  const inLab = cli(root, ['check', '02'], env);
  assert.match(inLab.stdout, /SKIP needs 'no-such-tool-for-this-test' on this host$/m, 'in the lab itself there is nothing to add');
});

test('selftest --host runs host drills in order in the lab, then reboots it and re-checks what must persist', async t => {
  const root = await labCourse(t);
  const course = await loadCourse(root);
  const lines = [];
  const results = await selftest(course, ['01', '02'], { host: true, out: l => lines.push(l) });
  const log = lines.join('\n');
  const [one, two] = results;
  assert.ok(await exists(join(root, '.lab/state/reset-ran')), 'the course reset runs first');
  assert.match(log, /✓ fresh state does not pass/);
  assert.match(log, /✓ mutant 01-not-enabled fails at "01 is enabled"/);
  assert.match(log, /### rebooting the lab, then re-checking what must survive a reboot: 01 02/);
  assert.equal(one.ok, true, one.notes.join('; '));
  assert.match(log, /✓ drill 01 still passes after the reboot/);
  assert.equal(two.ok, false);
  assert.match(two.notes.join('; '), /after a reboot: 1 passed, 1 failed: 02 is running/);
  assert.ok(await exists(join(root, '.lab/state/enabled-01')), 'the solution is applied again after each mutant');
});

test('selftest --host flags a fresh state that fails no check, such as a checker that crashes first', async t => {
  const root = await labCourse(t);
  // Like a checker that calls a helper defined in another drill's checker: bash stops at once.
  await writeFile(join(root, 'drills/checks/02.sh'), 'build01 && check "02 is running" test -f "$STATE/runtime-02"\n');
  const course = await loadCourse(root);
  const lines = [];
  const [, two] = await selftest(course, ['01', '02'], { host: true, out: l => lines.push(l) });
  assert.equal(two.ok, false);
  assert.match(two.notes.join('; '), /fresh state fails no check \(the checker stopped \(exit code 127\) before any check\)/);
});

test('progress import merges another record file, keeps better records and refuses unknown tasks', async t => {
  const root = await labCourse(t);
  const progress = join(root, 'progress.tsv');
  await writeFile(progress, '01\tpass\t2026-12-01\trhel\n');
  const other = join(root, 'other.tsv');
  await writeFile(other, '01\tpass\t2026-12-02\tlab\n02\tpartial\t2026-12-03\thost\n');
  const r = cli(root, ['progress', 'import', other], { COURSE_PROGRESS: progress });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Imported 1 record into/);
  assert.equal(await readFile(progress, 'utf8'), '01\tpass\t2026-12-01\trhel\n02\tpartial\t2026-12-03\thost\n');
  const stdin = cli(root, ['progress', 'import', '-'], { COURSE_PROGRESS: progress }, '02\tpass\t2026-12-04\tlab\n');
  assert.match(stdin.stdout, /Imported 1 record/);
  await writeFile(other, 'mock1\tpass\t2026-12-02\n');
  const bad = cli(root, ['progress', 'import', other], { COURSE_PROGRESS: progress });
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr, /unknown task id: mock1/);
});

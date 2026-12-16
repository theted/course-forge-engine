import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { allTasks, coreTasks, CourseError, drillMeta, loadCourse, parseCourse, splitFrontmatter } from '../lib/course.mjs';
import { DEMO, demoCourse } from './helpers.mjs';

const demoYaml = await readFile(join(DEMO, 'course.yaml'), 'utf8');

test('the demo manifest keeps learning order, twins, mocks, extras and task statements', () => {
  const c = parseCourse(demoYaml);
  assert.equal(c.slug, 'demo');
  assert.equal(c.exam.code, 'DEMO-01');
  assert.deepEqual(c.modules.map(m => m.id), ['1', '2', '8', '9']);
  assert.deepEqual(c.modules[0], { id: '1', title: 'Design tools', docs: ['10'], core: ['01'], twins: ['03'], extra: false, icon: 'plug' });
  assert.equal(c.modules[3].extra, true);
  assert.deepEqual(coreTasks(c), ['01', '02', 'mock-a', 'mock-b']);
  assert.deepEqual(allTasks(c).map(t => `${t.id}${t.twin ? '*' : ''}`), ['01', '03*', '02', 'mock-a', 'mock-b']);
  assert.deepEqual(c.mocks[1], { id: 'mock-b', title: 'Mock exam B', kind: 'questions', drills: [], form: 'B', minutes: null, questions: 5 });
  assert.deepEqual(c.sourcesAllow, ['docs.claude.com', 'json-schema.org', 'gnu.org']);
  assert.deepEqual([...c.tasks.keys()], ['1.1', '1.2', '2.1']);
  assert.equal(c.tasks.get('2.1').domain, 'd2');
  assert.deepEqual(c.mocks[0], { id: 'mock-a', title: 'Mock exam A', kind: 'drills', drills: ['01', '02'], form: null, minutes: 20, questions: null });
  assert.equal(c.app.port, 4299);
  assert.deepEqual(c.environments, ['host']);
});

test('a broken manifest names the field instead of silently changing the course', () => {
  const cases = [
    [demoYaml.replace('engine: 1', 'engine: 2'), /engine: this engine reads version 1/],
    [demoYaml.replace('slug: demo', 'slug: Demo Course'), /slug:/],
    [demoYaml + '\nextra_key: 1\n', /unknown top-level key "extra_key"/],
    [demoYaml.replace('weight: 40', 'weight: 30'), /weights add up to 90, not 100/],
    [demoYaml.replace('"2.1": Write', '"1.1": Write'), /task 1\.1 is listed twice/],
    [demoYaml.replace('core: ["02"]', 'core: ["01"]'), /"01" is listed twice/],
    [demoYaml.replace('twins: ["03"]', 'twins: [mock-a]'), /"mock-a" is listed twice|only drills can be twins/],
    [demoYaml.replace('core: [mock-a, mock-b]', 'core: [mock-c, mock-b]'), /"mock-c" is neither a drill id/],
    [demoYaml.replace('core: [mock-a, mock-b]', 'core: [mock-b]'), /mocks: mock-a is not in any module/],
    [demoYaml.replace('questions: 5', 'questions: many'), /mocks\[1\]\.questions/],
    [demoYaml.replace('kind: questions', 'kind: questions\n    drills: ["01"]'), /a questions mock draws questions, not drills/],
    [demoYaml.replace('docs: ["10"]', 'docs: ["1"]'), /two-digit lesson prefix/],
    [demoYaml.replace('raw: 0.72', 'raw: 72'), /exam\.passing\.raw/],
    [demoYaml.replace('kind: drills', 'kind: quiz'), /kind: drills or questions/],
    [demoYaml.replace('minutes: 20', 'minutes: soon'), /mocks\[0\]\.minutes/],
    ['- just\n- a list\n', /expected a mapping at the top level/],
    ['slug: [unclosed', /course\.yaml/],
  ];
  for (const [text, message] of cases) assert.throws(() => parseCourse(text), { name: 'CourseError', message }, String(message));
});

test('frontmatter is split from a sheet, and drill facts are checked against the course', () => {
  const c = parseCourse(demoYaml);
  const { meta, body } = splitFrontmatter('---\nkind: artifact\nminutes: 15\ntasks: ["1.1"]\n---\n# Drill 01: X\n');
  assert.deepEqual(meta, { kind: 'artifact', minutes: 15, tasks: ['1.1'] });
  assert.equal(body, '# Drill 01: X\n');
  assert.deepEqual(splitFrontmatter('# No frontmatter\n'), { meta: {}, body: '# No frontmatter\n' });
  assert.deepEqual(drillMeta(c, '01', meta, 'x.md'), { id: '01', kind: 'artifact', minutes: 15, tasks: ['1.1'], needs: [], cost: 0, persist: false });
  assert.throws(() => drillMeta(c, '01', { kind: 'magic' }, 'x.md'), /x\.md: kind/);
  assert.throws(() => drillMeta(c, '01', { tasks: ['9.9'] }, 'x.md'), /9\.9 is not a task statement/);
  assert.throws(() => drillMeta(c, '01', { needs: ['01'] }, 'x.md'), /needs/);
  // Paid kinds must show their price before the learner runs them.
  assert.throws(() => drillMeta(c, '01', { kind: 'claude-api' }, 'x.md'), /cost_usd: required for claude-api/);
  assert.equal(drillMeta(c, '01', { kind: 'aws-live', cost_usd: 0.02 }, 'x.md').cost, 0.02);
  assert.throws(() => splitFrontmatter('---\n: : bad\n---\n'), CourseError);
});

test('loadCourse reads the sheets and refuses a frontmatter that names an unknown task', async t => {
  const dir = await demoCourse(t);
  const c = await loadCourse(dir);
  assert.deepEqual([...c.drills.keys()], ['01', '02', '03']);
  assert.equal(c.drills.get('01').title, 'Define a forecast tool');
  assert.equal(c.drills.get('02').sheet, 'drills/02-greet-script.md');
  const sheet = join(dir, 'drills/02-greet-script.md');
  await writeFile(sheet, (await readFile(sheet, 'utf8')).replace('tasks: ["2.1"]', 'tasks: ["7.1"]'));
  await assert.rejects(loadCourse(dir), /02-greet-script\.md: tasks: 7\.1/);
  await assert.rejects(loadCourse(join(dir, 'docs')), /No course\.yaml/);
});

test('a draft course reports coverage gaps as warnings; a finished one as errors', async () => {
  const { audit } = await import('../lib/audit.mjs');
  const extra = demoYaml.replace('"2.1": Write a shell script', '"2.2": A task nothing teaches yet\n      "2.1": Write a shell script');
  assert.notEqual(extra, demoYaml, 'the demo still has task 2.1');
  const finished = { ...parseCourse(extra), root: DEMO, drills: (await loadCourse(DEMO)).drills };
  const strict = await audit(finished);
  assert.match(strict.errors.join('\n'), /task 2\.2 \(A task nothing teaches yet\) is taught by no lesson/);
  const draft = await audit({ ...finished, draft: true });
  assert.doesNotMatch(draft.errors.join('\n'), /task 2\.2/);
  assert.match(draft.warnings.join('\n'), /draft: task 2\.2 .* is taught by no lesson/);
  assert.match(draft.warnings.join('\n'), /course\.yaml says draft: true/);
  assert.equal(parseCourse(demoYaml.replace('slug: demo', 'slug: demo\ndraft: true')).draft, true);
  assert.throws(() => parseCourse(demoYaml.replace('slug: demo', 'slug: demo\ndraft: yes please')), /draft: true while the course is being built/);
});

import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { parse as parseYaml, stringify } from 'yaml';
import { loadCourse } from '../lib/course.mjs';
import { lintQuestions, loadQuestions, parseBank, parseQuestion, questionHash } from '../lib/questions.mjs';
import { audit } from '../lib/audit.mjs';
import { createCatalog } from '../study/catalog.mjs';
import { demoCourse, git } from './helpers.mjs';

const NOW = new Date('2026-12-15T12:00:00Z');

const demo = async t => {
  const root = await demoCourse(t);
  const course = await loadCourse(root);
  return { root, course, bank: await loadQuestions(course) };
};

// A valid single-answer question to break one field at a time.
const good = () => ({
  id: 'd1-sample', domain: 'd1', task: '1.2',
  stem: 'Which keyword rejects properties that the schema does not name?',
  options: [
    { id: 'a', text: 'additionalProperties: false', correct: true, why: 'By default unknown properties pass; false rejects every property not named in properties.' },
    { id: 'b', text: 'required', correct: false, why: 'required only demands that listed fields exist, and says nothing about unlisted ones.' },
    { id: 'c', text: 'minProperties', correct: false, why: 'minProperties counts fields, so an extra field makes it easier to pass, not harder.' },
    { id: 'd', text: 'type: object', correct: false, why: 'The type check passes for any object, whatever property names it carries.' },
  ],
  sources: [{ url: 'https://json-schema.org/understanding-json-schema/reference/object', quote: 'By default any additional properties are allowed.' }],
  lesson: 'docs/10-tool-design.md#strict-input-schemas',
  verified: '2026-12-14',
});

test('the demo bank loads: practice and mock pools, a scenario, and no problems', async t => {
  const { bank } = await demo(t);
  assert.deepEqual(bank.problems, []);
  const all = [...bank.questions.values()];
  assert.equal(all.length, 16);
  assert.equal(all.filter(q => q.pool === 'mock').length, 7);
  assert.deepEqual([...bank.scenarios.values()], [{ id: 'weather-bot', title: 'Scenario: a weather assistant', path: 'questions/scenarios/weather-bot.md' }]);
  const multi = bank.questions.get('d1-strict-choose-two');
  assert.equal(multi.type, 'multi');
  assert.equal(multi.select, 2);
  assert.match(multi.hash, /^[0-9a-f]{12}$/);
});

test('a question\'s hash follows its wording, not its explanations', () => {
  const base = parseQuestion({ domains: [{ id: 'd1' }], tasks: new Map([['1.2', { domain: 'd1' }]]) }, good(), 'questions/d1/d1-sample.yaml', 'd1').question;
  const reworded = { ...base, stem: base.stem + ' (rewritten)' };
  const explained = { ...base, options: base.options.map(o => ({ ...o, why: o.why + ' More.' })) };
  assert.notEqual(questionHash(reworded), base.hash);
  assert.equal(questionHash(explained), base.hash);
});

test('a malformed question names the file and the field, and stays out of the bank', async t => {
  const { course } = await demo(t);
  const file = 'questions/d1/d1-sample.yaml';
  const problems = data => parseQuestion(course, data, file, 'd1').problems?.join('\n') ?? '';
  assert.equal(problems(good()), '');
  const cases = [
    [{ ...good(), id: 'Bad Id' }, /id: lowercase/],
    [{ ...good(), id: 'd1-other' }, /named after its id/],
    [{ ...good(), domain: 'd9' }, /domain: "d9" is not a domain/],
    [{ ...good(), task: '2.1' }, /task: 2\.1 belongs to domain d2/],
    [{ ...good(), task: '9.9' }, /task: "9\.9" is not a task statement/],
    [{ ...good(), type: 'many' }, /type: single or multi/],
    [{ ...good(), type: 'multi' }, /select: how many options/],
    [{ ...good(), stem: 'Short?' }, /stem: the question/],
    [{ ...good(), options: [{ id: 'z', text: 'x' }, { id: 'a', text: '' }] }, /options\[0\]\.id[\s\S]*options\[1\]\.text/],
    [{ ...good(), options: good().options.map(o => ({ ...o, id: 'a' })) }, /each id once/],
    [{ ...good(), verified: '2026-02-30' }, /verified: the date/],
    [{ ...good(), pool: 'exam' }, /pool: practice or mock/],
    [{ ...good(), difficulty: 9 }, /difficulty: 1, 2 or 3/],
    [{ ...good(), answer: 'a' }, /unknown field "answer"/],
  ];
  for (const [data, message] of cases) assert.match(problems(data), message, String(message));
  assert.match(parseQuestion(course, good(), 'questions/d2/d1-sample.yaml', 'd2').problems.join('\n'), /the file is in questions\/d2\//);
  const bank = parseBank(course, new Map([
    ['questions/d1/a.yaml', 'id: [unclosed'],
    ['questions/d1/notes.txt', 'x'],
    ['questions/stray.yaml', 'x'],
    ['questions/scenarios/Bad Name.md', '# X'],
    ['questions/scenarios/untitled.md', 'No title'],
    ['questions/d1/d1-sample.yaml', stringify({ ...good(), scenario: 'missing' })],
  ]));
  assert.equal(bank.questions.size, 1);
  const all = bank.problems.join('\n');
  for (const m of [/a\.yaml: not valid YAML/, /notes\.txt: questions are YAML/, /stray\.yaml: questions live in/, /Bad Name\.md: scenarios are/, /untitled\.md: starts with a # title/, /scenario missing has no/])
    assert.match(all, m);
});

test('the demo bank passes the lint, with links checked through the reader', async t => {
  const { root, course, bank } = await demo(t);
  const report = lintQuestions(course, bank, { catalog: await createCatalog(root, course), now: NOW });
  assert.deepEqual(report, { errors: [], warnings: [] });
});

test('the lint catches the quality problems that make a bank misleading', async t => {
  const { root, course } = await demo(t);
  const catalog = await createCatalog(root, course);
  const lint = (...list) => {
    const files = new Map(list.map(([id, data]) => [`questions/d1/${id}.yaml`, stringify({ ...data, id })]));
    return lintQuestions(course, parseBank(course, files), { catalog, now: NOW });
  };
  const errors = q => lint(['d1-sample', q]).errors.join('\n');
  const opts = good().options;
  assert.match(errors({ ...good(), options: opts.map(o => ({ ...o, correct: true })) }), /4 correct options, but a single question has exactly one/);
  assert.match(errors({ ...good(), options: opts.slice(0, 3) }), /3 options; the exam shows 4/);
  assert.match(errors({ ...good(), options: opts.map((o, i) => (i === 1 ? { ...o, why: 'Wrong.' } : o)) }), /option b needs a why of at least 40 characters: why it is wrong/);
  assert.match(errors({ ...good(), options: opts.map((o, i) => (i === 3 ? { ...o, text: 'All of the above' } : o)) }), /option d is "All of the above"/);
  assert.match(errors({ ...good(), stem: 'Which keyword does NOT reject unknown properties?' }), /negative stem puts the word in bold/);
  assert.equal(errors({ ...good(), stem: 'Which keyword does **NOT** reject unknown properties?' }), '');
  assert.match(errors({ ...good(), sources: [] }), /no sources/);
  assert.match(errors({ ...good(), sources: [{ url: 'http://json-schema.org/x', quote: 'q' }] }), /not https on an allowed domain/);
  assert.match(errors({ ...good(), sources: [{ url: 'https://blog.example.com/x', quote: 'q' }] }), /not https on an allowed domain/);
  assert.match(errors({ ...good(), verified: '2027-01-01' }), /verified 2027-01-01 is in the future/);
  // Checked just after midnight in Stockholm: UTC still has the day before, and that day is no future.
  const lintAt = (now, verified) => lintQuestions(course, parseBank(course, new Map([['questions/d1/d1-sample.yaml', stringify({ ...good(), verified, id: 'd1-sample' })]])), { catalog, now: new Date(now) }).errors.join('\n');
  assert.equal(lintAt('2026-12-27T23:30:00Z', '2026-12-28'), '');
  assert.match(lintAt('2026-12-27T23:30:00Z', '2026-12-29'), /verified 2026-12-29 is in the future/);
  assert.match(errors({ ...good(), lesson: 'docs/10-tool-design.md#no-such-heading' }), /lesson docs\/10-tool-design\.md#no-such-heading goes nowhere/);
  assert.match(errors({ ...good(), stem: 'See [the missing page](docs/99-nope.md) and answer: which keyword rejects unknown fields?' }), /stem: link "the missing page" goes nowhere/);
  const multi = { ...good(), type: 'multi', select: 2, options: opts.map((o, i) => ({ ...o, correct: i < 2 })) };
  assert.match(errors(multi), /stem ends with "\(Choose two\.\)"/);
  assert.equal(errors({ ...multi, stem: multi.stem + ' (Choose two.)' }), '');
  const warnings = q => lint(['d1-sample', q]).warnings.join('\n');
  assert.match(warnings({ ...good(), verified: '2026-01-02' }), /verified 2026-01-02, over 180 days ago/);
  assert.match(warnings({ ...good(), lesson: undefined }), /no lesson link/);
  assert.match(warnings({ ...good(), sources: [{ url: 'https://json-schema.org/x' }] }), /has no quote/);
  // Bank-wide tells: near-duplicate stems, the longest option, the answer position.
  const twin = { ...good(), stem: good().stem.replace('name?', 'name at all?') };
  assert.match(lint(['d1-sample', good()], ['d1-twin', twin]).warnings.join('\n'), /d1-sample\.yaml and .*d1-twin\.yaml have nearly the same stem/);
  const longest = i => ({ ...good(), stem: `Question number ${i} about schemas and the keywords that reject input?`, options: opts.map(o => (o.correct ? { ...o, text: o.text + ' and that is the full and complete answer' } : o)) });
  assert.match(lint(...Array.from({ length: 10 }, (_, i) => [`d1-q${i}`, longest(i)])).warnings.join('\n'), /uniquely longest in 10 of 10/);
  const allA = Array.from({ length: 20 }, (_, i) => [`d1-p${i}`, { ...good(), stem: `Distinct question ${i}: ${'abcdefghijklmnopqrstuvwxyz'[i]} which keyword rejects input here?` }]);
  assert.match(lint(...allA).warnings.join('\n'), /answer position A is correct in 100%/);
});

test('the audit fails on a broken question file and counts questions per task', async t => {
  const { root, course } = await demo(t);
  let report = await audit(course, { catalog: await createCatalog(root, course), now: NOW });
  assert.deepEqual(report.matrix.map(r => [r.task, r.questions, r.mock]), [['1.1', 2, 1], ['1.2', 4, 3], ['2.1', 3, 3]]);
  const file = join(root, 'questions/d1/d1-enum.yaml');
  const data = parseYaml(await readFile(file, 'utf8'));
  await writeFile(file, stringify({ ...data, options: data.options.slice(0, 3) }));
  await mkdir(join(root, 'questions/d9'));
  await writeFile(join(root, 'questions/d9/x.yaml'), 'id: x\n');
  report = await audit(course, { catalog: await createCatalog(root, course), now: NOW });
  const errors = report.errors.join('\n');
  assert.match(errors, /d1-enum\.yaml: 3 options; the exam shows 4/);
  assert.match(errors, /questions\/d9\/x\.yaml: id: lowercase|questions\/d9\/x\.yaml: domain/);
});

test('the study app reads only tracked question files', async t => {
  const { root, course } = await demo(t);
  await writeFile(join(root, 'questions/d1/d1-draft.yaml'), stringify({ ...good(), id: 'd1-draft' }));
  assert.ok((await loadQuestions(course)).questions.has('d1-draft'), 'the CLI and the audit see the working tree');
  const catalog = await createCatalog(root, course);
  assert.ok(!parseBank(course, catalog.data).questions.has('d1-draft'), 'the reader serves what Git tracks');
  git(root, 'add', 'questions/d1/d1-draft.yaml');
  assert.ok(parseBank(course, (await createCatalog(root, course)).data).questions.has('d1-draft'));
  assert.ok(!catalog.pages.has('questions/d1/d1-enum.yaml'), 'question files are data, not pages');
  assert.ok(catalog.pages.has('questions/scenarios/weather-bot.md'), 'scenarios are pages too');
});

// `course audit`: everything that must hold before a course is worth studying from.
//   structure  every listed lesson, drill, checker, solution and mock page exists, and nothing
//              unlisted hides in docs/ or drills/
//   coverage   every task statement of the exam guide is taught (a lesson) and practised
//              (a drill or practice questions)
//   questions  every question passes the lint, and every questions mock can draw its form
//   links      every link in the reader reaches a page and an existing heading
// Errors fail CI; warnings are worth fixing but don't block.
import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { coreTasks, DRILL_ID, splitFrontmatter } from './course.mjs';
import { assembleForms } from './mockform.mjs';
import { lintQuestions, loadQuestions, questionCounts } from './questions.mjs';

const exists = path => access(path).then(() => true, () => false);

export const lessonTasks = async course => {
  const out = new Map();
  const names = await readdir(join(course.root, 'docs')).catch(() => []);
  for (const name of names) {
    const m = /^(\d\d)-[a-z0-9-]+\.md$/.exec(name);
    if (!m) continue;
    const { meta } = splitFrontmatter(await readFile(join(course.root, 'docs', name), 'utf8'));
    out.set(m[1], { path: `docs/${name}`, tasks: (meta.tasks ?? []).map(String) });
  }
  return out;
};

/** Task statement → what teaches and practises it. `questions` is a Map(task → {practice, mock}). */
export const coverageMatrix = (course, lessons, questions = new Map()) => {
  const listed = new Set([...course.modules.flatMap(m => [...m.core, ...m.twins]), ...course.mocks.flatMap(m => m.drills)]);
  return [...course.tasks.values()].map(t => ({
    task: t.id,
    domain: t.domain,
    text: t.text,
    lessons: [...lessons.entries()].filter(([, l]) => l.tasks.includes(t.id)).map(([id]) => id),
    drills: [...course.drills.values()].filter(d => listed.has(d.id) && d.tasks.includes(t.id)).map(d => d.id),
    questions: questions.get(t.id)?.practice ?? 0,
    mock: questions.get(t.id)?.mock ?? 0,
  }));
};

export const audit = async (course, { catalog = null, bank = null, now = new Date() } = {}) => {
  const errors = [];
  const warnings = [];
  const root = course.root;
  bank ??= await loadQuestions(course);

  // Structure: lessons.
  const lessons = await lessonTasks(course);
  const docsListed = new Set(course.modules.flatMap(m => m.docs));
  for (const d of docsListed) if (!lessons.has(d)) errors.push(`course.yaml lists lesson ${d}, but docs/${d}-*.md is missing`);
  for (const [id, l] of lessons) {
    if (/^[1-7]\d$/.test(id) && !docsListed.has(id)) errors.push(`${l.path} is a lesson but no module lists it in course.yaml`);
    for (const t of l.tasks) if (!course.tasks.has(t)) errors.push(`${l.path}: tasks lists ${t}, which is not a task statement in course.yaml`);
  }

  // Structure: drills.
  // A drill is in a module, or graded by a drills mock only (an exam-length task, like EX188's second mock).
  const inModules = course.modules.flatMap(m => [...m.core, ...m.twins]).filter(id => DRILL_ID.test(id));
  const listed = [...new Set([...inModules, ...course.mocks.flatMap(m => m.drills)])];
  for (const id of listed) {
    if (!course.drills.has(id)) {
      errors.push(`course.yaml lists drill ${id}, but drills/${id}-*.md is missing`);
      continue;
    }
    const d = course.drills.get(id);
    if (!(await exists(join(root, 'drills/checks', `${id}.mjs`))) && !(await exists(join(root, 'drills/checks', `${id}.sh`))))
      errors.push(`drill ${id} has no checker (drills/checks/${id}.mjs or .sh)`);
    if (!(await exists(join(root, 'drills/solutions', id)))) errors.push(`drill ${id} has no reference solution (drills/solutions/${id}/)`);
    if (!d.tasks.length) warnings.push(`${d.sheet}: no exam tasks in its frontmatter, so coverage can't count it`);
    if (!d.minutes) warnings.push(`${d.sheet}: no target time (minutes) in its frontmatter`);
    for (const n of d.needs) if (!listed.includes(n)) errors.push(`${d.sheet}: needs drill ${n}, which no module or mock lists`);
  }
  for (const id of course.drills.keys()) if (!listed.includes(id)) errors.push(`${course.drills.get(id).sheet} is not in any module or mock in course.yaml`);
  for (const f of await readdir(join(root, 'drills/checks')).catch(() => [])) {
    const m = /^(\d\d)\.(mjs|sh)$/.exec(f);
    if (m && !course.drills.has(m[1])) errors.push(`drills/checks/${f} has no task sheet`);
  }
  const mutants = await readdir(join(root, 'drills/mutants')).catch(() => []);
  for (const name of mutants) {
    const m = /^(\d\d)-[a-z0-9-]+$/.exec(name);
    if (!m || !course.drills.has(m[1])) errors.push(`drills/mutants/${name}: name it NN-what-is-wrong after an existing drill`);
    else if (!(await exists(join(root, 'drills/mutants', name, 'expect')))) errors.push(`drills/mutants/${name}: no expect file`);
  }
  for (const id of listed) if (course.drills.has(id) && !mutants.some(n => n.startsWith(`${id}-`)))
    warnings.push(`drill ${id} has no mutants: nothing proves its checker rejects a near miss`);

  // Structure: mocks.
  for (const m of course.mocks) {
    if (!(await exists(join(root, 'mocks', `${m.id}.md`)))) errors.push(`mock ${m.id} has no page (mocks/${m.id}.md)`);
    for (const d of m.drills) if (!course.drills.has(d)) errors.push(`mock ${m.id} grades drill ${d}, which has no task sheet`);
  }
  if (!coreTasks(course).length) warnings.push('no core tasks: the course has nothing to pass');
  if (course.draft) warnings.push('course.yaml says draft: true, so coverage gaps are warnings. Remove it when the course is complete.');

  // Questions: the lint, and a form for every questions mock.
  const lint = lintQuestions(course, bank, { catalog, now });
  errors.push(...lint.errors);
  warnings.push(...lint.warnings);
  const questionMocks = course.mocks.filter(m => m.kind === 'questions');
  if (questionMocks.length) {
    const { forms, problems } = assembleForms(course, bank);
    errors.push(...problems);
    for (const form of forms.values())
      if (form.reused) warnings.push(`${form.id} repeats ${form.reused} question${form.reused === 1 ? '' : 's'} from an earlier mock: add mock-pool questions`);
  }

  // Coverage. While course.yaml says draft: true, gaps are warnings: the course is still being written.
  const hasBank = bank.questions.size > 0;
  const matrix = coverageMatrix(course, lessons, questionCounts(bank));
  const gap = course.draft ? message => warnings.push(`draft: ${message}`) : message => errors.push(message);
  for (const row of matrix) {
    if (!row.lessons.length) gap(`task ${row.task} (${row.text}) is taught by no lesson: add it to a lesson's frontmatter tasks`);
    if (!row.drills.length && !row.questions) gap(`task ${row.task} (${row.text}) is practised by no drill${hasBank ? ' and no practice question' : ''}`);
    if (questionMocks.length && !row.mock) warnings.push(`task ${row.task} has no mock-pool questions, so no mock exam tests it`);
  }

  // Links, through the reader itself: only tracked files count.
  if (catalog) {
    for (const path of catalog.pages.keys()) {
      const page = catalog.pages.get(path);
      if (page.kind !== 'markdown') continue;
      const html = catalog.render(path);
      for (const m of html.matchAll(/<span class="reader-unavailable">([\s\S]*?)<\/span>/g)) {
        const label = m[1].replace(/<[^>]*>/g, '').replace(/ \(not available in this reader\)$/, '').trim();
        errors.push(`${path}: link "${label}" goes nowhere in the reader (missing page, heading, or an untracked file)`);
      }
    }
  } else warnings.push('links not checked: the course is not a Git checkout yet (git init, then git add)');

  return { errors, warnings, matrix };
};

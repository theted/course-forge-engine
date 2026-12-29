// The question bank: one YAML file per question in questions/<domain>/<id>.yaml, and the scenarios
// that questions share in questions/scenarios/<id>.md. Loading checks each file's shape; lint checks
// the quality rules that make a bank worth practising with (explained options, cited sources, no
// answer-position or answer-length tells).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { splitFrontmatter } from './course.mjs';

export const QUESTION_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const SCENARIO_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const OPTION_ID = /^[a-h]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** How many practice questions a lesson that teaches a task statement should have, at least. */
const LESSON_QUESTIONS = 3;
const FIELDS = new Set(['id', 'domain', 'task', 'scenario', 'type', 'select', 'stem', 'options', 'sources', 'lesson',
  'verified', 'pool', 'difficulty', 'trap', 'api_drift']);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => (typeof v === 'string' ? v.trim() : '');

/** Identifies a question's wording: when the stem or an option changes, earlier answers no longer count. */
export const questionHash = q => {
  const basis = JSON.stringify([q.stem, q.options.map(o => [o.id, o.text, o.correct])]);
  return createHash('sha256').update(basis).digest('hex').slice(0, 12);
};

const validDate = s => {
  if (typeof s !== 'string' || !DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * Parses one question file's data. Returns {question} or {problems: [...]}; a file with problems is
 * left out of practice and mocks, and the audit fails on it.
 */
export const parseQuestion = (course, data, file, folder) => {
  const problems = [];
  const bad = message => problems.push(`${file}: ${message}`);
  if (!isObject(data)) return { problems: [`${file}: expected a mapping`] };
  for (const key of Object.keys(data)) if (!FIELDS.has(key)) bad(`unknown field "${key}"`);
  const id = text(data.id);
  if (!QUESTION_ID.test(id)) bad('id: lowercase letters, digits and dashes, like d1-tool-descriptions');
  else if (!file.endsWith(`/${id}.yaml`)) bad(`id: the file is named after its id (${id}.yaml)`);
  const domain = course.domains.find(d => d.id === data.domain);
  if (!domain) bad(`domain: ${JSON.stringify(data.domain)} is not a domain in course.yaml`);
  else if (folder !== domain.id) bad(`domain: ${domain.id}, but the file is in questions/${folder}/`);
  const task = text(String(data.task ?? ''));
  if (!course.tasks.has(task)) bad(`task: ${JSON.stringify(data.task)} is not a task statement in course.yaml`);
  else if (domain && course.tasks.get(task).domain !== domain.id) bad(`task: ${task} belongs to domain ${course.tasks.get(task).domain}`);
  const scenario = data.scenario === undefined || data.scenario === null ? null : text(data.scenario);
  if (scenario !== null && !SCENARIO_ID.test(scenario)) bad('scenario: the id of a file in questions/scenarios/');
  const type = data.type ?? 'single';
  if (!['single', 'multi'].includes(type)) bad('type: single or multi');
  const select = type === 'single' ? 1 : data.select;
  if (type === 'multi' && (!Number.isInteger(select) || select < 2)) bad('select: how many options a multi question asks for, 2 or more');
  if (type === 'single' && data.select !== undefined && data.select !== 1) bad('select: a single question has one answer');
  const stem = text(data.stem);
  if (stem.length < 20) bad('stem: the question, at least 20 characters');
  if (!Array.isArray(data.options) || data.options.length < 2) bad('options: a list of at least two options');
  const options = (Array.isArray(data.options) ? data.options : []).map((o, i) => {
    const at = `options[${i}]`;
    if (!isObject(o)) {
      bad(`${at}: expected {id, text, correct, why}`);
      return { id: '', text: '', correct: false, why: '' };
    }
    for (const key of Object.keys(o)) if (!['id', 'text', 'correct', 'why'].includes(key)) bad(`${at}: unknown field "${key}"`);
    const option = { id: text(o.id), text: text(o.text), correct: o.correct === true, why: text(o.why) };
    if (!OPTION_ID.test(option.id)) bad(`${at}.id: a letter, a to h`);
    if (!option.text) bad(`${at}.text: required`);
    if (o.correct !== undefined && typeof o.correct !== 'boolean') bad(`${at}.correct: true or false`);
    return option;
  });
  if (new Set(options.map(o => o.id)).size !== options.length) bad('options: each id once');
  const sources = (Array.isArray(data.sources) ? data.sources : []).map((s, i) => {
    if (!isObject(s) || typeof s.url !== 'string') {
      bad(`sources[${i}]: {url, quote}`);
      return { url: '', quote: '' };
    }
    return { url: s.url.trim(), quote: text(s.quote) };
  });
  if (data.sources !== undefined && !Array.isArray(data.sources)) bad('sources: a list of {url, quote}');
  const verified = data.verified instanceof Date ? data.verified.toISOString().slice(0, 10) : data.verified;
  if (!validDate(verified)) bad('verified: the date the answer was last checked against its sources, YYYY-MM-DD');
  const pool = data.pool ?? 'practice';
  if (!['practice', 'mock'].includes(pool)) bad('pool: practice or mock (held out for mock exams)');
  const difficulty = data.difficulty ?? null;
  if (difficulty !== null && ![1, 2, 3].includes(difficulty)) bad('difficulty: 1, 2 or 3');
  for (const key of ['lesson', 'trap', 'api_drift'])
    if (data[key] !== undefined && typeof data[key] !== 'string') bad(`${key}: text`);
  if (problems.length) return { problems };
  const question = {
    id, file, domain: domain.id, task, scenario, type, select, stem, options, sources,
    lesson: text(data.lesson) || null, verified, pool, difficulty,
    trap: text(data.trap) || null, apiDrift: text(data.api_drift) || null,
  };
  question.hash = questionHash(question);
  return { question };
};

/**
 * Builds the bank from question files: a Map of course path → text, such as questions/d1/x.yaml and
 * questions/scenarios/y.md. Returns {questions: Map id → question, scenarios: Map id → {id, title,
 * path}, problems: [...]}.
 */
export const parseBank = (course, files) => {
  const questions = new Map();
  const scenarios = new Map();
  const problems = [];
  const paths = [...files.keys()].filter(p => p.startsWith('questions/')).sort();
  for (const path of paths.filter(p => p.startsWith('questions/scenarios/'))) {
    const m = /^questions\/scenarios\/([^/]+)\.md$/.exec(path);
    if (!m || !SCENARIO_ID.test(m[1])) {
      problems.push(`${path}: scenarios are questions/scenarios/<id>.md`);
      continue;
    }
    let body;
    try {
      ({ body } = splitFrontmatter(files.get(path)));
    } catch (e) {
      problems.push(`${path}: ${e.message}`);
      continue;
    }
    const title = /^#\s+(.+)$/m.exec(body)?.[1].trim();
    if (!title) problems.push(`${path}: starts with a # title`);
    scenarios.set(m[1], { id: m[1], title: title ?? m[1], path });
  }
  for (const file of paths.filter(p => !p.startsWith('questions/scenarios/'))) {
    const m = /^questions\/([^/]+)\/([^/]+)$/.exec(file);
    if (!m) {
      problems.push(`${file}: questions live in questions/<domain>/<id>.yaml`);
      continue;
    }
    if (!file.endsWith('.yaml')) {
      problems.push(`${file}: questions are YAML files, <id>.yaml`);
      continue;
    }
    let data;
    try {
      data = parseYaml(files.get(file));
    } catch (e) {
      problems.push(`${file}: not valid YAML: ${e.message.split('\n')[0]}`);
      continue;
    }
    const result = parseQuestion(course, data, file, m[1]);
    if (result.problems) {
      problems.push(...result.problems);
      continue;
    }
    const q = result.question;
    if (questions.has(q.id)) problems.push(`${file}: id ${q.id} is also used by ${questions.get(q.id).file}`);
    else questions.set(q.id, q);
  }
  for (const q of questions.values())
    if (q.scenario && !scenarios.has(q.scenario)) problems.push(`${q.file}: scenario ${q.scenario} has no questions/scenarios/${q.scenario}.md`);
  return { questions, scenarios, problems };
};

/** The bank in the working tree, for bin/course and the audit. A course without questions/ has an empty bank. */
export const loadQuestions = async course => {
  const files = new Map();
  const walk = async (dir, depth) => {
    const entries = await readdir(join(course.root, dir), { withFileTypes: true }).catch(e => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
    for (const e of entries) {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory() && depth < 1) await walk(path, depth + 1);
      else if (e.isFile()) files.set(path, await readFile(join(course.root, path), 'utf8'));
      else if (e.isDirectory()) files.set(`${path}/`, '');
    }
  };
  await walk('questions', 0);
  return parseBank(course, files);
};

const trigrams = s => {
  const words = s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const set = new Set();
  for (let i = 0; i + 2 < words.length; i++) set.add(words.slice(i, i + 3).join(' '));
  return set;
};
const overlap = (a, b) => {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
};
const hostAllowed = (url, allow) => {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:') return false;
  return !allow.length || allow.some(domain => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`));
};

/**
 * Quality rules for the bank. `catalog` (optional) checks that lesson links and links in the text
 * reach a page; `now` dates the staleness check. Returns {errors, warnings}.
 */
export const lintQuestions = (course, bank, { catalog = null, now = new Date() } = {}) => {
  const errors = [...bank.problems];
  const warnings = [];
  const options = course.exam.options;
  // The date in the time zone that is furthest ahead (UTC+14). An author's evening or CI's clock can be a day
  // behind the place where `verified` was written, and that isn't the future.
  const latest = new Date(now.getTime() + 14 * 3600_000).toISOString().slice(0, 10);
  const staleBefore = new Date(now.getTime() - course.staleDays * 86400_000).toISOString().slice(0, 10);
  const list = [...bank.questions.values()];
  for (const q of list) {
    const at = q.file;
    const correct = q.options.filter(o => o.correct).length;
    if (correct !== q.select)
      errors.push(`${at}: ${correct} correct option${correct === 1 ? '' : 's'}, but a ${q.type} question ${q.type === 'single' ? 'has exactly one' : `asks for ${q.select}`}`);
    if (q.type === 'single' && q.options.length !== options) errors.push(`${at}: ${q.options.length} options; the exam shows ${options}`);
    if (q.type === 'multi') {
      if (q.options.length <= q.select) errors.push(`${at}: a multi question needs more options than answers`);
      const word = ['', 'one', 'two', 'three', 'four', 'five'][q.select] ?? String(q.select);
      if (!new RegExp(`\\(Choose (${word}|${q.select})\\.?\\)`, 'i').test(q.stem))
        errors.push(`${at}: a multi question's stem ends with "(Choose ${word}.)"`);
    }
    for (const o of q.options) {
      if (o.why.length < 40) errors.push(`${at}: option ${o.id} needs a why of at least 40 characters: ${o.correct ? 'why it is right' : 'why it is wrong'}`);
      if (/\b(all|none|both) of the (above|options)\b/i.test(o.text)) errors.push(`${at}: option ${o.id} is "${o.text}": write a real option instead`);
    }
    if (/\b(NOT|EXCEPT|LEAST)\b/.test(q.stem.replace(/\*\*(NOT|EXCEPT|LEAST)\*\*/g, '')))
      errors.push(`${at}: a negative stem puts the word in bold: **NOT**, **EXCEPT**, **LEAST**`);
    if (!q.sources.length) errors.push(`${at}: no sources: cite where the answer comes from`);
    for (const s of q.sources) {
      if (!hostAllowed(s.url, course.sourcesAllow))
        errors.push(`${at}: source ${s.url} is not https on an allowed domain (sources_allow in course.yaml)`);
      if (!s.quote) warnings.push(`${at}: source ${s.url} has no quote`);
    }
    if (q.verified > latest) errors.push(`${at}: verified ${q.verified} is in the future`);
    else if (q.verified < staleBefore) warnings.push(`${at}: verified ${q.verified}, over ${course.staleDays} days ago: check it against its sources`);
    if (!q.lesson) warnings.push(`${at}: no lesson link: where should a learner who misses it read?`);
    if (catalog) {
      if (q.lesson && !catalog.link(q.lesson)) errors.push(`${at}: lesson ${q.lesson} goes nowhere in the reader`);
      for (const [where, source] of [['stem', q.stem], ...q.options.flatMap(o => [[`option ${o.id}`, o.text], [`option ${o.id} why`, o.why]])])
        for (const label of catalog.fragment(source).broken) errors.push(`${at}: ${where}: link "${label}" goes nowhere in the reader`);
    }
  }

  // A lesson ends with a button that practises it, so a lesson with task statements needs a few questions.
  if (catalog && list.length)
    for (const id of course.modules.flatMap(m => m.docs)) {
      const page = [...catalog.pages.values()].find(p => p.path.startsWith(`docs/${id}-`) && p.path.endsWith('.md'));
      if (!page || !page.meta?.tasks?.length) continue;
      const count = list.filter(q => q.pool === 'practice' && q.lesson?.split('#')[0] === page.path).length;
      if (count < LESSON_QUESTIONS) warnings.push(`${page.path}: ${count} practice question${count === 1 ? '' : 's'} (aim for ${LESSON_QUESTIONS} or more, so the lesson can end with practice)`);
    }

  // Bank-wide tells: a test-wise learner can pass on position or length alone.
  const singles = list.filter(q => q.type === 'single' && q.options.length === options);
  if (singles.length >= 20) {
    for (let pos = 0; pos < options; pos++) {
      const share = singles.filter(q => q.options[pos].correct).length / singles.length;
      if (share < 0.15 || share > 0.35)
        warnings.push(`answer position ${String.fromCharCode(65 + pos)} is correct in ${Math.round(share * 100)}% of single-answer questions (aim for 15-35%)`);
    }
  }
  const longest = list.filter(q => {
    const lengths = q.options.map(o => o.text.length);
    const max = Math.max(...lengths);
    return lengths.filter(l => l === max).length === 1 && q.options[lengths.indexOf(max)].correct;
  });
  if (list.length >= 10 && longest.length / list.length > 0.35)
    warnings.push(`the correct option is the uniquely longest in ${longest.length} of ${list.length} questions (over 35%): a test-wise learner can guess by length`);
  const grams = list.map(q => [q, trigrams(q.stem)]);
  for (let i = 0; i < grams.length; i++)
    for (let j = i + 1; j < grams.length; j++)
      if (overlap(grams[i][1], grams[j][1]) > 0.7) warnings.push(`${grams[i][0].file} and ${grams[j][0].file} have nearly the same stem`);
  return { errors, warnings };
};

/** Questions per task statement and pool, for the coverage table. */
export const questionCounts = bank => {
  const counts = new Map();
  for (const q of bank.questions.values()) {
    const c = counts.get(q.task) ?? { practice: 0, mock: 0 };
    c[q.pool]++;
    counts.set(q.task, c);
  }
  return counts;
};

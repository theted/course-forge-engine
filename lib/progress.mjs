// The progress record: one tab-separated line per task the learner has passed (id, pass|partial,
// YYYY-MM-DD, environment). The checker writes it, the study app and `course progress` read it.
// A record is never downgraded: a later failure or a weaker environment keeps the better line.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { allTasks, coreTasks } from './course.mjs';

const STATUS_RANK = { partial: 1, pass: 2 };

/** Where this course's record lives: COURSE_PROGRESS, else ~/.course-forge/<slug>/progress.tsv. */
export const progressFile = (course, env = process.env) =>
  env.COURSE_PROGRESS || join(homedir(), '.course-forge', course.slug, 'progress.tsv');

/**
 * The environment this machine earns results in: COURSE_ENV if set, else what the course's
 * lab.detect prints (once per run), else the weakest one the course knows.
 */
export const currentEnvironment = (course, env = process.env) => {
  const value = env.COURSE_ENV || detected(course) || course.environments[0];
  if (!course.environments.includes(value))
    throw new Error(`COURSE_ENV=${value} is not one of this course's environments: ${course.environments.join(', ')}`);
  return value;
};

const detected = course => {
  if (!course.lab?.detect || !course.root) return '';
  if (course.detectedEnv === undefined) {
    const [cmd, ...args] = course.lab.detect;
    try {
      course.detectedEnv = execFileSync(cmd.includes('/') ? resolve(course.root, cmd) : cmd, args, {
        cwd: course.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000,
      }).trim();
    } catch {
      course.detectedEnv = '';
    }
  }
  return course.detectedEnv;
};

/**
 * Whether a drill's machine work (checker, setup, reference solution) runs in the course's lab:
 * host drills, when the course has a lab, this machine is the weakest environment, and
 * COURSE_LOCAL isn't 1. Results earned there are recorded as the lab's environment.
 */
export const viaLab = (course, drill, env = process.env) =>
  Boolean(course.lab && drill?.kind === 'host' && env.COURSE_LOCAL !== '1' && currentEnvironment(course, env) === course.environments[0]);

const parseLine = (course, line, n) => {
  const invalid = reason => new SyntaxError(`progress TSV line ${n}: ${reason}`);
  const fields = line.split('\t');
  if (fields.length !== 3 && fields.length !== 4) throw invalid('expected tab-separated id, status, date and optional environment');
  const [id, status, date, env = course.environments[0]] = fields;
  return { id, status, date, env, invalid };
};

export const progressSnapshot = (course, text) => {
  const known = new Set(allTasks(course).map(t => t.id));
  const records = {};
  const unknown = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line === '') continue;
    const { id, status, date, env, invalid } = parseLine(course, line, index + 1);
    // A renamed or removed task must not make every other record unreadable: skip it (recordProgress keeps the line in the file).
    if (!known.has(id)) {
      if (!unknown.includes(id)) unknown.push(id);
      continue;
    }
    if (!STATUS_RANK[status]) throw invalid('status must be pass or partial');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toJSON()?.slice(0, 10) !== date) {
      throw invalid('expected a valid YYYY-MM-DD date');
    }
    if (!course.environments.includes(env)) throw invalid(`environment must be one of ${course.environments.join(', ')}`);
    // Lookups use the last row for an ID, as the CLI writes a single row per ID.
    records[id] = { status, date, env };
  }
  const core = coreTasks(course);
  return {
    records,
    ...(unknown.length && { unknown, warning: `Ignoring progress for task ids this course no longer has: ${unknown.join(', ')} (the records stay in the file).` }),
    done: core.filter(id => records[id]?.status === 'pass').length,
    total: core.length,
    // The next step skips partial passes too: they show under "Partial passes to finish".
    next: core.find(id => !Object.hasOwn(records, id)) ?? null,
  };
};

const rank = (course, status, env) => STATUS_RANK[status] * 100 + course.environments.indexOf(env) + 1;

/** Best record per task across several record texts. Malformed lines are kept so progressSnapshot reports them. */
export const mergeRecords = (course, ...texts) => {
  const best = new Map();
  const malformed = [];
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      if (line === '') continue;
      const fields = line.split('\t');
      const [id, status, , env = course.environments[0]] = fields;
      const valid = [3, 4].includes(fields.length) && STATUS_RANK[status] && course.environments.includes(env);
      if (!valid) {
        malformed.push(line);
        continue;
      }
      const r = rank(course, status, env);
      if (!best.has(id) || r > best.get(id).rank) best.set(id, { line, rank: r });
    }
  }
  return [...malformed, ...[...best.values()].map(record => record.line)].join('\n');
};

export const readProgress = async file => {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
};

// The learner's own date: a drill passed just after midnight belongs to the new day.
const today = (now = new Date()) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, '0')).join('-');

/**
 * Records a result unless an equal or better one exists. Returns true when the file changed.
 * /dev/null as the file disables recording (selftests run reference solutions, which must not count).
 */
export const recordProgress = async (course, file, id, status, { env = currentEnvironment(course), date = today() } = {}) => {
  if (file === '/dev/null') return false;
  if (!STATUS_RANK[status]) throw new Error(`status must be pass or partial, not ${status}`);
  const text = await readProgress(file);
  const lines = text.split(/\r?\n/).filter(Boolean);
  const prev = lines.map(l => l.split('\t')).filter(f => f[0] === id).at(-1);
  if (prev && STATUS_RANK[prev[1]] && rank(course, prev[1], prev[3] ?? course.environments[0]) >= rank(course, status, env)) return false;
  const kept = lines.filter(l => l.split('\t')[0] !== id);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.tmp`, [...kept, [id, status, date, env].join('\t')].join('\n') + '\n');
  await rename(`${file}.tmp`, file);
  return true;
};

/**
 * Merges records from another progress file (another machine's, or an older course's) into this
 * one, keeping the better record per task. Lines naming unknown tasks or environments are refused.
 * Returns how many tasks gained a record or a better one.
 */
export const importProgress = async (course, file, text) => {
  const snap = progressSnapshot(course, text);
  // Reading skips unknown ids, but importing refuses them: the file is for another course, or an older one.
  if (snap.unknown) throw new SyntaxError(`progress TSV: unknown task id: ${snap.unknown.join(', ')}`);
  const incoming = snap.records;
  let changed = 0;
  for (const [id, { status, date, env }] of Object.entries(incoming)) {
    if (await recordProgress(course, file, id, status, { env, date })) changed++;
  }
  return changed;
};

/** Removes a task's record. Returns true when there was one. */
export const removeProgress = async (file, id) => {
  if (file === '/dev/null') return false;
  const text = await readProgress(file);
  const lines = text.split(/\r?\n/).filter(Boolean);
  const kept = lines.filter(l => l.split('\t')[0] !== id);
  if (kept.length === lines.length) return false;
  await writeFile(`${file}.tmp`, kept.length ? kept.join('\n') + '\n' : '');
  await rename(`${file}.tmp`, file);
  return true;
};

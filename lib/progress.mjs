// The progress record: one tab-separated line per task the learner has passed (id, pass|partial,
// YYYY-MM-DD, environment). The checker writes it, the study app and `course progress` read it.
// A record is never downgraded: a later failure or a weaker environment keeps the better line.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { allTasks, coreTasks } from './course.mjs';

const STATUS_RANK = { partial: 1, pass: 2 };

/** Where this course's record lives: COURSE_PROGRESS, else ~/.course-forge/<slug>/progress.tsv. */
export function progressFile(course, env = process.env) {
  return env.COURSE_PROGRESS || join(homedir(), '.course-forge', course.slug, 'progress.tsv');
}

/** The environment a result is earned in: COURSE_ENV if set, else the weakest one the course knows. */
export function currentEnvironment(course, env = process.env) {
  const value = env.COURSE_ENV || course.environments[0];
  if (!course.environments.includes(value))
    throw new Error(`COURSE_ENV=${value} is not one of this course's environments: ${course.environments.join(', ')}`);
  return value;
}

function parseLine(course, line, n) {
  const invalid = reason => new SyntaxError(`progress TSV line ${n}: ${reason}`);
  const fields = line.split('\t');
  if (fields.length !== 3 && fields.length !== 4) throw invalid('expected tab-separated id, status, date and optional environment');
  const [id, status, date, env = course.environments[0]] = fields;
  return { id, status, date, env, invalid };
}

export function progressSnapshot(course, text) {
  const known = new Set(allTasks(course).map(t => t.id));
  const records = {};
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line === '') continue;
    const { id, status, date, env, invalid } = parseLine(course, line, index + 1);
    if (!known.has(id)) throw invalid(`unknown task id: ${id}`);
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
    done: core.filter(id => records[id]?.status === 'pass').length,
    total: core.length,
    // The next step skips partial passes too: they show under "Partial passes to finish".
    next: core.find(id => !Object.hasOwn(records, id)) ?? null,
  };
}

const rank = (course, status, env) => STATUS_RANK[status] * 100 + course.environments.indexOf(env) + 1;

/** Best record per task across several record texts. Malformed lines are kept so progressSnapshot reports them. */
export function mergeRecords(course, ...texts) {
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
}

export async function readProgress(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Records a result unless an equal or better one exists. Returns true when the file changed.
 * /dev/null as the file disables recording (selftests run reference solutions, which must not count).
 */
export async function recordProgress(course, file, id, status, { env = currentEnvironment(course), date = today() } = {}) {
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
}

/** Removes a task's record. Returns true when there was one. */
export async function removeProgress(file, id) {
  if (file === '/dev/null') return false;
  const text = await readProgress(file);
  const lines = text.split(/\r?\n/).filter(Boolean);
  const kept = lines.filter(l => l.split('\t')[0] !== id);
  if (kept.length === lines.length) return false;
  await writeFile(`${file}.tmp`, kept.length ? kept.join('\n') + '\n' : '');
  await rename(`${file}.tmp`, file);
  return true;
}

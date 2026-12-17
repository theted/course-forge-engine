// The course manifest, course.yaml: exam facts, domains with their task statements, modules in
// learning order, mocks and app settings. One source of truth for the CLI, the study app and CI.
// Validation is strict and names the field, so a typo stops the course instead of silently
// changing totals or dropping a drill from the syllabus.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const ENGINE_MAJOR = 1;
export const DRILL_ID = /^\d\d$/;
export const MOCK_ID = /^mock-[a-z0-9]+$/;
export const KINDS = new Set(['host', 'artifact', 'aws-live', 'claude-api']);
export const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const DOC = /^\d\d$/;
const DOMAIN = /^d\d{1,2}$/;
const TASK = /^\d{1,2}\.\d{1,2}$/;

export class CourseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CourseError';
  }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = (v, where) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every(s => typeof s === 'string' || typeof s === 'number'))
    throw new CourseError(`${where}: expected a list`);
  return v.map(String);
};

/** Parses and validates course.yaml text. Returns a normalised course object. */
export const parseCourse = (text, file = 'course.yaml') => {
  let raw;
  try {
    raw = parseYaml(text, { prettyErrors: true });
  } catch (e) {
    throw new CourseError(`${file}: ${e.message}`);
  }
  const fail = message => { throw new CourseError(`${file}: ${message}`); };
  if (!isObject(raw)) fail('expected a mapping at the top level');
  const known = new Set(['engine', 'slug', 'title', 'draft', 'exam', 'domains', 'modules', 'mocks', 'app',
    'environments', 'lab', 'reader', 'claude', 'aws', 'sources_allow']);
  for (const key of Object.keys(raw)) if (!known.has(key)) fail(`unknown top-level key "${key}"`);

  if (raw.engine !== ENGINE_MAJOR) fail(`engine: this engine reads version ${ENGINE_MAJOR} manifests, got ${JSON.stringify(raw.engine)}`);
  if (typeof raw.slug !== 'string' || !SLUG.test(raw.slug)) fail('slug: lowercase letters, digits and dashes, 2-31 characters');
  if (typeof raw.title !== 'string' || !raw.title.trim()) fail('title: required');
  if (raw.draft !== undefined && typeof raw.draft !== 'boolean') fail('draft: true while the course is being built, then remove it');

  const exam = raw.exam;
  if (!isObject(exam)) fail('exam: required mapping');
  for (const key of ['name', 'code']) if (typeof exam[key] !== 'string' || !exam[key].trim()) fail(`exam.${key}: required`);
  // A hands-on exam (tasks on a live system, like Red Hat's) has no question count: leave
  // `questions` out. Its domains may then go without weights, and it has no question mocks.
  const handsOn = exam.questions === undefined;
  if (!handsOn && (!Number.isInteger(exam.questions) || exam.questions <= 0))
    fail('exam.questions: a positive whole number (leave it out for a hands-on exam)');
  if (!Number.isInteger(exam.minutes) || exam.minutes <= 0) fail('exam.minutes: a positive whole number');
  const options = exam.options ?? 4;
  if (!Number.isInteger(options) || options < 2 || options > 8) fail('exam.options: 2-8');
  const passing = exam.passing ?? {};
  if (!isObject(passing)) fail('exam.passing: a mapping');
  if ((!handsOn || passing.raw !== undefined) && (typeof passing.raw !== 'number' || passing.raw <= 0 || passing.raw > 1))
    fail('exam.passing.raw: the share of correct answers assumed to pass, between 0 and 1');
  if (passing.scale !== undefined && !(Array.isArray(passing.scale) && passing.scale.length === 2 && passing.scale.every(Number.isFinite)))
    fail('exam.passing.scale: [low, high]');
  let scenarios = null;
  if (exam.scenarios !== undefined) {
    const s = exam.scenarios;
    if (!isObject(s) || !Number.isInteger(s.pool) || !Number.isInteger(s.per_exam) || s.per_exam > s.pool)
      fail('exam.scenarios: {pool, per_exam} whole numbers, per_exam <= pool');
    scenarios = { pool: s.pool, perExam: s.per_exam };
  }
  const guide = exam.guide ?? null;
  if (guide !== null && (!isObject(guide) || typeof guide.url !== 'string'))
    fail('exam.guide: {url, version, retrieved}');

  if (!Array.isArray(raw.domains) || !raw.domains.length) fail('domains: at least one domain');
  const tasks = new Map();
  // Weights are required unless a hands-on exam publishes none: then every domain goes without.
  const weighted = !handsOn || raw.domains.some(d => isObject(d) && d.weight !== undefined);
  const domains = raw.domains.map((d, i) => {
    const at = `domains[${i}]`;
    if (!isObject(d)) fail(`${at}: expected a mapping`);
    if (typeof d.id !== 'string' || !DOMAIN.test(d.id)) fail(`${at}.id: like d1`);
    if (typeof d.name !== 'string' || !d.name.trim()) fail(`${at}.name: required`);
    if (weighted && (typeof d.weight !== 'number' || d.weight <= 0))
      fail(`${at}.weight: a positive percentage${handsOn ? ' (on every domain, or on none)' : ''}`);
    if (!isObject(d.tasks) || !Object.keys(d.tasks).length) fail(`${at}.tasks: at least one task statement`);
    for (const [id, text] of Object.entries(d.tasks)) {
      if (!TASK.test(id)) fail(`${at}.tasks: task id "${id}" should look like 1.2`);
      if (tasks.has(id)) fail(`${at}.tasks: task ${id} is listed twice`);
      if (typeof text !== 'string' || !text.trim()) fail(`${at}.tasks.${id}: the task statement text`);
      tasks.set(id, { id, text: text.trim(), domain: d.id });
    }
    return { id: d.id, name: d.name.trim(), weight: weighted ? d.weight : null, tasks: Object.keys(d.tasks) };
  });
  if (new Set(domains.map(d => d.id)).size !== domains.length) fail('domains: duplicate id');
  const total = domains.reduce((n, d) => n + (d.weight ?? 0), 0);
  if (weighted && Math.abs(total - 100) > 0.5) fail(`domains: weights add up to ${total}, not 100`);

  const mocks = (raw.mocks ?? []).map((m, i) => {
    const at = `mocks[${i}]`;
    if (!isObject(m)) fail(`${at}: expected a mapping`);
    if (typeof m.id !== 'string' || !MOCK_ID.test(m.id)) fail(`${at}.id: like mock-a`);
    if (typeof m.title !== 'string' || !m.title.trim()) fail(`${at}.title: required`);
    if (!['drills', 'questions'].includes(m.kind)) fail(`${at}.kind: drills or questions`);
    const drills = strings(m.drills, `${at}.drills`);
    if (m.kind === 'drills' && !drills.length) fail(`${at}.drills: a drills mock lists the drills it grades`);
    for (const d of drills) if (!DRILL_ID.test(d)) fail(`${at}.drills: "${d}" is not a drill id`);
    if (m.minutes !== undefined && (!Number.isInteger(m.minutes) || m.minutes <= 0 || m.minutes > 600)) fail(`${at}.minutes: the time limit in whole minutes`);
    // A questions mock draws a seeded form from the held-out pool: `questions` items (default: the exam's).
    if (m.kind === 'questions' && drills.length) fail(`${at}.drills: a questions mock draws questions, not drills`);
    if (m.kind === 'questions' && handsOn) fail(`${at}.kind: a hands-on exam (no exam.questions) has drills mocks only`);
    if (m.questions !== undefined && (m.kind !== 'questions' || !Number.isInteger(m.questions) || m.questions <= 0 || m.questions > 500))
      fail(`${at}.questions: how many questions a questions mock draws, a positive whole number`);
    const count = m.kind === 'questions' ? m.questions ?? null : null;
    return { id: m.id, title: m.title.trim(), kind: m.kind, drills, form: m.form ?? null, minutes: m.minutes ?? null, questions: count };
  });
  const mockIds = new Set(mocks.map(m => m.id));
  if (mockIds.size !== mocks.length) fail('mocks: duplicate id');

  if (!Array.isArray(raw.modules) || !raw.modules.length) fail('modules: at least one module');
  const seen = new Set();
  const modules = raw.modules.map((m, i) => {
    const at = `modules[${i}]`;
    if (!isObject(m)) fail(`${at}: expected a mapping`);
    const id = String(m.id ?? '');
    if (!/^\d+$/.test(id)) fail(`${at}.id: a module number`);
    if (typeof m.title !== 'string' || !m.title.trim()) fail(`${at}.title: required`);
    const docs = strings(m.docs, `${at}.docs`);
    for (const d of docs) if (!DOC.test(d)) fail(`${at}.docs: "${d}" should be a two-digit lesson prefix`);
    const core = strings(m.core, `${at}.core`);
    const twins = strings(m.twins, `${at}.twins`);
    for (const t of [...core, ...twins]) {
      if (!DRILL_ID.test(t) && !mockIds.has(t)) fail(`${at}: "${t}" is neither a drill id (01) nor a mock listed under mocks`);
      if (seen.has(t)) fail(`${at}: "${t}" is listed twice`);
      seen.add(t);
    }
    for (const t of twins) if (!DRILL_ID.test(t)) fail(`${at}.twins: only drills can be twins`);
    return { id, title: m.title.trim(), docs, core, twins, extra: m.extra === true, icon: m.icon ?? null };
  });
  if (new Set(modules.map(m => m.id)).size !== modules.length) fail('modules: duplicate id');
  for (const m of mocks) if (!seen.has(m.id)) fail(`mocks: ${m.id} is not in any module`);

  const app = raw.app ?? {};
  if (!isObject(app)) fail('app: expected a mapping');
  const port = app.port ?? 4200;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail('app.port: 1024-65535');
  const links = (list, key) => (list ?? []).map((l, i) => {
    if (!isObject(l) || typeof l.path !== 'string' || typeof l.label !== 'string') fail(`app.${key}[${i}]: {path, label}`);
    if (l.env !== undefined && (typeof l.env !== 'string' || !/^[a-z]+$/.test(l.env))) fail(`app.${key}[${i}].env: the system it is for, like mac (os_switch shows it)`);
    return { path: l.path, label: l.label, section: l.section ?? '', env: l.env ?? '' };
  });

  const environments = strings(raw.environments ?? ['host'], 'environments');
  if (!environments.length || new Set(environments).size !== environments.length || !environments.every(e => /^[a-z][a-z0-9-]*$/.test(e)))
    fail('environments: distinct lowercase names, weakest first');

  // A lab: somewhere else that runs host drills, when this machine is an ordinary one. The engine
  // pipes a bash script to `run`, which runs it in the lab's copy of the course and streams the output
  // back. `detect` prints which environment this machine is; `reboot` restarts the lab (selftest
  // --host uses it to re-check the drills that must survive a reboot).
  let lab = null;
  if (raw.lab !== undefined) {
    const l = raw.lab;
    if (!isObject(l)) fail('lab: {run, env, detect, reboot}');
    for (const key of Object.keys(l)) if (!['run', 'env', 'detect', 'reboot'].includes(key)) fail(`lab: unknown key "${key}"`);
    const command = key => {
      if (l[key] === undefined) return null;
      if (typeof l[key] !== 'string' || !l[key].trim()) fail(`lab.${key}: a command, run from the course root`);
      return l[key].trim().split(/\s+/);
    };
    if (l.run === undefined) fail('lab.run: the command that runs a bash script from stdin in the lab');
    if (typeof l.env !== 'string' || !environments.includes(l.env) || l.env === environments[0])
      fail(`lab.env: the environment results earned in the lab count as, one of ${environments.slice(1).join(', ') || '(add it to environments)'}`);
    lab = { run: command('run'), env: l.env, detect: command('detect'), reboot: command('reboot') };
  }

  const reader = raw.reader ?? {};
  return {
    engine: raw.engine,
    slug: raw.slug,
    title: raw.title.trim(),
    // A course being built: coverage gaps are warnings, so the skeleton's CI is green from day one.
    draft: raw.draft === true,
    exam: {
      name: exam.name.trim(), code: exam.code.trim(), questions: exam.questions ?? null, minutes: exam.minutes, options, handsOn,
      passing: { raw: passing.raw ?? null, score: passing.score ?? null, scale: passing.scale ?? null },
      scenarios, guide,
    },
    // How old a question's `verified` date may get before the audit warns.
    staleDays: 180,
    domains,
    tasks,
    modules,
    mocks,
    app: {
      port,
      links: links(app.links, 'links'),
      tools: links(app.tools, 'tools'),
      welcome: typeof app.welcome === 'string' ? app.welcome.trim() : null,
      setup: links(app.setup, 'setup'),
      osSwitch: app.os_switch === true,
    },
    environments,
    lab,
    reader: { include: strings(reader.include, 'reader.include'), listings: strings(reader.listings, 'reader.listings') },
    claude: raw.claude ?? null,
    aws: raw.aws ?? null,
    sourcesAllow: strings(raw.sources_allow, 'sources_allow'),
  };
};

// A task sheet may start with YAML frontmatter between --- lines: kind, minutes, tasks, needs, cost_usd,
// persist.
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export const splitFrontmatter = source => {
  const m = FRONT.exec(source);
  if (!m) return { meta: {}, body: source };
  let meta;
  try {
    meta = parseYaml(m[1]) ?? {};
  } catch (e) {
    throw new CourseError(`frontmatter: ${e.message}`);
  }
  if (!isObject(meta)) throw new CourseError('frontmatter: expected a mapping');
  return { meta, body: source.slice(m[0].length) };
};

/** Validates a drill sheet's frontmatter against the course. Returns the normalised drill facts. */
export const drillMeta = (course, id, meta, file) => {
  const fail = message => { throw new CourseError(`${file}: ${message}`); };
  const kind = meta.kind ?? 'host';
  if (!KINDS.has(kind)) fail(`kind: one of ${[...KINDS].join(', ')}`);
  const minutes = meta.minutes ?? null;
  if (minutes !== null && (!Number.isInteger(minutes) || minutes <= 0 || minutes > 600)) fail('minutes: target time in whole minutes');
  const tasks = strings(meta.tasks, 'tasks');
  for (const t of tasks) if (!course.tasks.has(t)) fail(`tasks: ${t} is not a task statement in course.yaml`);
  const needs = strings(meta.needs, 'needs');
  for (const n of needs) if (!DRILL_ID.test(n) || n === id) fail(`needs: "${n}" is not another drill id`);
  if (meta.persist !== undefined && typeof meta.persist !== 'boolean') fail('persist: true when what the drill builds must survive a reboot');
  if (meta.persist && kind !== 'host') fail('persist: only host drills run on a machine that reboots');
  const cost = meta.cost_usd ?? 0;
  if (typeof cost !== 'number' || cost < 0) fail('cost_usd: an estimate in dollars');
  if ((kind === 'aws-live' || kind === 'claude-api') && meta.cost_usd === undefined)
    fail(`cost_usd: required for ${kind} drills, so the learner sees the price first`);
  return { id, kind, minutes, tasks, needs, cost, persist: meta.persist === true };
};

/** Reads course.yaml and the drill sheets from the working tree. */
export const loadCourse = async root => {
  const text = await readFile(join(root, 'course.yaml'), 'utf8').catch(e => {
    if (e.code === 'ENOENT') throw new CourseError(`No course.yaml in ${root}: run this from a course repository`);
    throw e;
  });
  const course = parseCourse(text);
  course.root = root;
  course.drills = new Map();
  const names = await readdir(join(root, 'drills')).catch(() => []);
  for (const name of names.sort()) {
    const m = /^(\d\d)-[a-z0-9-]+\.md$/.exec(name);
    if (!m) continue;
    if (course.drills.has(m[1])) throw new CourseError(`drills/: two task sheets for drill ${m[1]}`);
    const source = await readFile(join(root, 'drills', name), 'utf8');
    const { meta, body } = splitFrontmatter(source);
    const title = /^#\s+(?:Drill\s+\d\d:\s*)?(.+)$/m.exec(body)?.[1]?.trim() ?? name;
    course.drills.set(m[1], { ...drillMeta(course, m[1], meta, `drills/${name}`), title, sheet: `drills/${name}` });
  }
  return course;
};

/** Every task in syllabus order: core first per module, then that module's twins. */
export const allTasks = course =>
  course.modules.flatMap(m => [...m.core.map(id => ({ id, twin: false, module: m })), ...m.twins.map(id => ({ id, twin: true, module: m }))]);

export const coreTasks = course => course.modules.flatMap(m => m.core);

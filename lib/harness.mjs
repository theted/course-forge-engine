// Runs drill checkers. Every kind goes through here, so the Result line, the progress rules and the
// study app's buttons behave the same whatever the checker is written in.
//
// A checker is drills/checks/NN.mjs (run with node) or drills/checks/NN.sh (run with bash, after
// the engine's lib/check.sh). It prints PASS/FAIL/SKIP lines; this module counts them:
//   pass     every check passed (at least one, none failed or skipped): recorded as a pass
//   partial  nothing failed, but some checks were skipped on this machine (they need credentials,
//            a tool or another host): recorded as a partial pass, upgraded when they run elsewhere
//   fail     something failed: nothing recorded, whatever else passed
//   skip     nothing passed or failed: nothing recorded (this host can't grade it)
//   error    the checker crashed (a signal, or exit code 126 and up) with nothing failed: never recorded, even after PASS lines
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { access, cp, mkdir, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOCK_ID } from './course.mjs';
import { currentEnvironment, recordProgress, viaLab } from './progress.mjs';

export const ENGINE_LIB = fileURLToPath(new URL('.', import.meta.url));
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const LINE = /^\s+(PASS|FAIL|SKIP) (.*)$/;  // indented, as the helpers print them: free text that starts with PASS is not a result
const exists = path => access(path).then(() => true, () => false);

export const checkerFor = async (root, id) => {
  for (const ext of ['mjs', 'sh']) {
    const file = join(root, 'drills', 'checks', `${id}.${ext}`);
    if (await exists(file)) return file;
  }
  return null;
};

export const workDir = (root, id) => join(root, 'work', id);

/** Counts check lines in a checker's output. */
export const tally = lines => {
  const counts = { pass: 0, fail: 0, skip: 0, failed: [] };
  for (const raw of lines) {
    const m = LINE.exec(raw.replace(ANSI, ''));
    if (!m) continue;
    counts[m[1].toLowerCase()]++;
    if (m[1] === 'FAIL') counts.failed.push(m[2]);
  }
  return counts;
};

export const verdict = ({ pass, fail, skip }, code = 0) => {
  if (pass + fail + skip === 0) return code === 0 ? 'skip' : 'error';
  if (fail) return 'fail';
  if (pass === 0) return 'skip';
  // A real crash after PASS lines is not a pass: killed by a signal (null), or exit 126+ (not executable, not found, 128+n).
  // Exit 1-125 is how `requires_x || return` or a trailing `[ x ] && ok` ends a sourced checker: not a crash.
  if (code === null || code >= 126) return 'error';
  return skip ? 'partial' : 'pass';
};

// Variables a lab script carries over: the lab has its own copy of the course, and no engine.
const LAB_VARS = /^(COURSE_COLOR|COURSE_SELFTEST|CHECK_DEBUG)$/;
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

/**
 * The bash script a lab runs for one drill: the variables, then `body`. The lab's `run` command
 * starts it in the lab's copy of the course, so COURSE_ROOT and WORK point there.
 */
export const labScript = (course, id, body, env = {}) => {
  const vars = { COURSE_SLUG: course.slug, DRILL: id, COURSE_ENV: course.lab.env };
  for (const [key, value] of Object.entries({ ...process.env, ...env })) if (LAB_VARS.test(key) && value !== undefined) vars[key] = value;
  return [
    ...Object.entries(vars).map(([key, value]) => `export ${key}=${shellQuote(value)}`),
    `export COURSE_ROOT="$PWD" COURSE_LIB= WORK="$PWD/work/${id}"`,
    'mkdir -p "$WORK"',
    body,
    '',
  ].join('\n');
};

/** Starts the lab's `run` command with a script on stdin. */
const spawnLab = (course, script, options) => {
  const [cmd, ...args] = course.lab.run;
  const child = spawn(cmd.includes('/') ? resolve(course.root, cmd) : cmd, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {}); // a lab that fails to start reports it on stderr and in its exit code
  child.stdin.end(script);
  return child;
};

/**
 * Runs one checker. onLine receives each output line (with colours). Resolves {counts, status, code, lines}.
 * With `lab`, a bash checker runs in the course's lab instead (the engine's check.sh goes with it).
 */
export const runChecker = (course, id, file, { work, env = {}, onLine = () => {}, timeout = 10 * 60_000, lab = false } = {}) => {
  const childEnv = {
    ...process.env,
    ...env,
    COURSE_ROOT: course.root,
    COURSE_LIB: ENGINE_LIB,
    COURSE_SLUG: course.slug,
    COURSE_COLOR: env.COURSE_COLOR ?? (process.stdout.isTTY ? '1' : '0'),
    DRILL: id,
    WORK: work,
  };
  // A host drill of a course with a lab, run on this machine (COURSE_LOCAL=1): check.sh's requires_*
  // SKIP lines then say how to run it in the lab.
  delete childEnv.COURSE_LAB;
  if (!lab && course.lab && course.drills?.get(id)?.kind === 'host') childEnv.COURSE_LAB = course.lab.env;
  if (lab && file.endsWith('.mjs')) throw new Error(`drill ${id} runs in the lab, which runs bash checkers only: write drills/checks/${id}.sh`);
  const options = { cwd: course.root, env: childEnv, detached: process.platform !== 'win32' };
  let child;
  if (lab) {
    const checkLib = readFileSync(join(ENGINE_LIB, 'check.sh'), 'utf8');
    const script = labScript(course, id, `${checkLib}\n. "$COURSE_ROOT/${relative(course.root, file)}"`, { COURSE_COLOR: childEnv.COURSE_COLOR, ...env });
    child = spawnLab(course, script, options);
  } else {
    const [cmd, args] = file.endsWith('.mjs')
      ? [process.execPath, [file]]
      : ['bash', ['-c', '. "$COURSE_LIB/check.sh" && . "$0"', file]];
    child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  const lines = [];
  const stop = () => {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
  };
  const timer = setTimeout(stop, timeout);
  const done = new Promise((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      let pending = '';
      stream.setEncoding('utf8');
      const emit = raw => {
        const text = raw.replace(/\r$/, '');
        lines.push(text);
        onLine(text);
      };
      stream.on('data', chunk => {
        pending += chunk;
        const parts = pending.split('\n');
        pending = parts.pop();
        parts.forEach(emit);
      });
      stream.on('end', () => pending && emit(pending));
    }
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const counts = tally(lines);
      resolve({ counts, code, signal, lines, status: signal ? 'error' : verdict(counts, code) });
    });
  });
  return { done, stop };
};

/**
 * Grades a task (a drill, or a mock made of drills) and records the result.
 * Prints through `out` (default: stdout). Resolves the combined {counts, status}.
 */
export const gradeTask = async (course, id, { progressFile, out = line => console.log(line), work, env = {}, signal } = {}) => {
  let targets;
  if (MOCK_ID.test(id)) {
    const mock = course.mocks.find(m => m.id === id);
    if (!mock) throw new Error(`unknown mock: ${id}`);
    if (mock.kind !== 'drills') throw new Error(`${id} is a question mock: take it in the study app (bin/course study) or with bin/course mock ${id}`);
    targets = mock.drills;
  } else {
    if (!course.drills.has(id)) throw new Error(`unknown drill: ${id}`);
    targets = [id];
  }
  const counts = { pass: 0, fail: 0, skip: 0, failed: [] };
  let crashed = false;
  // A result counts as the weakest environment any part of it was earned in.
  let earned = null;
  for (const target of targets) {
    const drill = course.drills.get(target);
    const file = await checkerFor(course.root, target);
    const lab = viaLab(course, drill);
    const where = lab ? course.lab.env : currentEnvironment(course);
    if (earned === null || course.environments.indexOf(where) < course.environments.indexOf(earned)) earned = where;
    out(`Drill ${target} - ${drill?.title ?? target}${lab ? `   (in the ${course.lab.env}; COURSE_LOCAL=1 checks this machine)` : ''}`);
    if (!file) {
      out(`  FAIL drill ${target} has no checker (drills/checks/${target}.mjs or .sh)`);
      counts.fail++;
      continue;
    }
    const dir = work ?? workDir(course.root, target);
    if (!lab) await mkdir(dir, { recursive: true });
    let job;
    try {
      job = runChecker(course, target, file, { work: dir, env, onLine: out, lab });
    } catch (e) {
      out(`  FAIL ${e.message}`);
      counts.fail++;
      continue;
    }
    signal?.addEventListener('abort', job.stop, { once: true });
    const r = await job.done;
    counts.pass += r.counts.pass;
    counts.fail += r.counts.fail;
    counts.skip += r.counts.skip;
    counts.failed.push(...r.counts.failed);
    if (r.status === 'error') {
      crashed = true;
      out(`  The checker for drill ${target} stopped (${r.signal ? `signal ${r.signal}` : `exit code ${r.code}`}) before it finished, so this is not graded as a pass.`);
    }
  }
  const status = counts.fail ? 'fail' : crashed ? 'error' : verdict(counts);
  out('');
  out(`Result: ${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped`);
  if (status === 'pass' || status === 'partial') {
    if (await recordProgress(course, progressFile, id, status, { env: earned ?? undefined })) out(`Recorded ${id} as ${status === 'pass' ? 'passed' : 'a partial pass'}.`);
  }
  return { counts, status };
};

/** Copies drills/fixtures/NN/start/ into the workspace, never overwriting the learner's files. */
export const copyStart = async (root, id, dir, { overwrite = false } = {}) => {
  const start = join(root, 'drills', 'fixtures', id, 'start');
  await mkdir(dir, { recursive: true });
  if (!(await exists(start))) return [];
  const copied = [];
  for (const entry of await readdir(start, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const from = join(entry.parentPath ?? entry.path, entry.name);
    const rel = from.slice(start.length + 1);
    const to = join(dir, rel);
    if (!overwrite && (await exists(to))) continue;
    await cp(from, to, { force: overwrite, errorOnExist: false });
    copied.push(rel);
  }
  return copied;
};

/**
 * Runs a script with the drill environment (setup.sh, a solution's or mutant's apply.sh). With
 * `lab`, it runs in the course's lab, from the lab's copy of the course.
 */
export const runScript = (course, id, script, work, { out = () => {}, env = {}, lab = false } = {}) => new Promise((resolve, reject) => {
  const options = {
    cwd: course.root,
    env: { ...process.env, ...env, COURSE_ROOT: course.root, COURSE_LIB: ENGINE_LIB, COURSE_SLUG: course.slug, DRILL: id, WORK: work },
  };
  const child = lab
    ? spawnLab(course, labScript(course, id, `bash "$COURSE_ROOT/${relative(course.root, script)}"`, env), options)
    : spawn('bash', [script], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', d => { log += d; d.split('\n').filter(Boolean).forEach(out); });
  child.on('error', reject);
  child.on('close', code => resolve({ code, log }));
});

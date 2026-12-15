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
//   error    the checker crashed without printing any check
import { spawn } from 'node:child_process';
import { access, cp, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MOCK_ID } from './course.mjs';
import { recordProgress } from './progress.mjs';

export const ENGINE_LIB = fileURLToPath(new URL('.', import.meta.url));
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const LINE = /^\s+(PASS|FAIL|SKIP) (.*)$/;  // indented, as the helpers print them: free text that starts with PASS is not a result
const exists = path => access(path).then(() => true, () => false);

export async function checkerFor(root, id) {
  for (const ext of ['mjs', 'sh']) {
    const file = join(root, 'drills', 'checks', `${id}.${ext}`);
    if (await exists(file)) return file;
  }
  return null;
}

export const workDir = (root, id) => join(root, 'work', id);

/** Counts check lines in a checker's output. */
export function tally(lines) {
  const counts = { pass: 0, fail: 0, skip: 0, failed: [] };
  for (const raw of lines) {
    const m = LINE.exec(raw.replace(ANSI, ''));
    if (!m) continue;
    counts[m[1].toLowerCase()]++;
    if (m[1] === 'FAIL') counts.failed.push(m[2]);
  }
  return counts;
}

export function verdict({ pass, fail, skip }, code = 0) {
  if (pass + fail + skip === 0) return code === 0 ? 'skip' : 'error';
  if (fail) return 'fail';
  if (pass === 0) return 'skip';
  return skip ? 'partial' : 'pass';
}

/** Runs one checker. onLine receives each output line (with colours). Resolves {counts, status, code, lines}. */
export function runChecker(course, id, file, { work, env = {}, onLine = () => {}, timeout = 10 * 60_000 } = {}) {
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
  const [cmd, args] = file.endsWith('.mjs')
    ? [process.execPath, [file]]
    : ['bash', ['-c', '. "$COURSE_LIB/check.sh" && . "$0"', file]];
  const child = spawn(cmd, args, { cwd: course.root, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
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
}

/**
 * Grades a task (a drill, or a mock made of drills) and records the result.
 * Prints through `out` (default: stdout). Resolves the combined {counts, status}.
 */
export async function gradeTask(course, id, { progressFile, out = line => console.log(line), work, env = {}, signal } = {}) {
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
  for (const target of targets) {
    const drill = course.drills.get(target);
    const file = await checkerFor(course.root, target);
    out(`Drill ${target} - ${drill?.title ?? target}`);
    if (!file) {
      out(`  FAIL drill ${target} has no checker (drills/checks/${target}.mjs or .sh)`);
      counts.fail++;
      continue;
    }
    const dir = work ?? workDir(course.root, target);
    await mkdir(dir, { recursive: true });
    const job = runChecker(course, target, file, { work: dir, env, onLine: out });
    signal?.addEventListener('abort', job.stop, { once: true });
    const r = await job.done;
    counts.pass += r.counts.pass;
    counts.fail += r.counts.fail;
    counts.skip += r.counts.skip;
    counts.failed.push(...r.counts.failed);
    if (r.status === 'error') {
      crashed = true;
      out(`  The checker for drill ${target} stopped (exit code ${r.code}) before printing any check.`);
    }
  }
  const status = crashed && counts.pass + counts.fail + counts.skip === 0 ? 'error' : verdict(counts);
  out('');
  out(`Result: ${counts.pass} passed, ${counts.fail} failed, ${counts.skip} skipped`);
  if (status === 'pass' || status === 'partial') {
    if (await recordProgress(course, progressFile, id, status)) out(`Recorded ${id} as ${status === 'pass' ? 'passed' : 'a partial pass'}.`);
  }
  return { counts, status };
}

/** Copies drills/fixtures/NN/start/ into the workspace, never overwriting the learner's files. */
export async function copyStart(root, id, dir, { overwrite = false } = {}) {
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
}

/** Runs a script with the drill environment (setup.sh, a solution's or mutant's apply.sh). */
export function runScript(course, id, script, work, { out = () => {}, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [script], {
      cwd: course.root,
      env: { ...process.env, ...env, COURSE_ROOT: course.root, COURSE_LIB: ENGINE_LIB, COURSE_SLUG: course.slug, DRILL: id, WORK: work },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let log = '';
    for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', d => { log += d; d.split('\n').filter(Boolean).forEach(out); });
    child.on('error', reject);
    child.on('close', code => resolve({ code, log }));
  });
}

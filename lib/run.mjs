// Running the learner's code: load their module, import it fresh, call it in a new process, run
// commands in their own process group, write stand-in commands, find a free port.
//
//   import { loadModule, callInNewProcess } from 'course-forge-engine/run';
//   const mod = await loadModule('agent', ['runAgent']);    // one PASS or FAIL line
//   if (!mod) process.exit(0);
//
// loadModule() prints a check line, so it needs the checker environment (WORK, COURSE_ROOT) and
// loads course-forge-engine/assert when first called; every other function here works anywhere.
// A relative file is read from WORK when it is set, else from the current directory.
import { spawn } from 'node:child_process';
import { access, chmod, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The file extensions a learner module may have, in the order they are tried. */
export const EXTENSIONS = ['.ts', '.mts', '.mjs', '.js'];

const base = () => process.env.WORK || process.cwd();
const absolute = file => (isAbsolute(file) ? file : resolve(base(), file));
const exists = path => access(path).then(() => true, () => false);

/**
 * The absolute path of the learner's module `name` (work/NN/<name>.ts, .mts, .mjs or .js, the
 * first that exists), or null. `name` may be relative to WORK or absolute.
 */
export async function workFile(name) {
  for (const ext of EXTENSIONS) if (await exists(absolute(name + ext))) return absolute(name + ext);
  return null;
}

let generation = 0;
/**
 * Imports the learner's module `name` as a new module instance, so state at module level starts
 * over (each call gets its own copy). Resolves null when there is no such file.
 */
export async function freshImport(name) {
  const file = await workFile(name);
  if (!file) return null;
  return import(`${pathToFileURL(file).href}?fresh=${++generation}`);
}

/**
 * One check: work/NN/<name>.ts (or .mts, .mjs, .js) loads and exports every function in `names`.
 * Resolves the module, or undefined after one FAIL line. A non-function export can be read from
 * the module the caller gets back. The check is titled "<name>.ts (or <name>.mjs) exports a, b".
 */
export async function loadModule(name, names) {
  const { check, fail } = await import('./assert.mjs');
  const list = names.join(', ');
  return check(`${name}.ts (or ${name}.mjs) exports ${list}`, async () => {
    for (const ext of EXTENSIONS) {
      const file = name + ext;
      if (!(await exists(absolute(file)))) continue;
      let loaded;
      try {
        loaded = await import(pathToFileURL(absolute(file)).href);
      } catch (e) {
        throw fail(`${file} doesn't load: ${e.message}${ext.endsWith('ts') ? '\n(Node runs TypeScript whose types can simply be erased; enums, namespaces and parameter properties need a build step.)' : ''}`);
      }
      const missing = names.filter(n => typeof loaded[n] !== 'function');
      if (missing.length) throw fail(`${file} has no exported function named ${missing.join(' or ')}`);
      return loaded;
    }
    throw fail(`write work/${process.env.DRILL ?? 'NN'}/${name}.ts (or ${name}.mjs); bin/course setup puts a start file there`);
  });
}

/**
 * Runs a command to completion in its own process group, so a timeout also kills everything it
 * started (a stand-in that waits for input forever, a server it spawned). `env` adds to this
 * process's environment, or with replaceEnv is the whole environment; `input` goes to stdin.
 * Returns { code, stdout, stderr, timedOut }; after a timeout code is null.
 */
export function runGroup(command, args = [], { cwd, env = {}, timeout = 10_000, input = '', replaceEnv = false } = {}) {
  return new Promise(resolvePromise => {
    const child = spawn(command, args, { cwd, env: replaceEnv ? env : { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    let stdout = '', stderr = '', timedOut = false, done = false;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      // A grandchild that keeps the pipes open would hold 'close' back: give up after a moment.
      setTimeout(() => finish({ code: null, stdout, stderr, timedOut }), 200);
    }, timeout);
    child.on('error', e => finish({ code: null, stdout, stderr: stderr + e.message, timedOut }));
    child.on('close', code => finish({ code, stdout, stderr, timedOut }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const MARK = '@@RESULT@@';
async function inNewProcess(file, fn, body, { timeout, env, cwd }) {
  const path = absolute(file);
  const code = `const m = await import(${JSON.stringify(pathToFileURL(path).href)});\n${body}`;
  const r = await runGroup(process.execPath, ['--input-type=module', '-e', code], { cwd: cwd ?? (process.env.WORK || undefined), env, timeout });
  if (r.timedOut) throw new Error(`${fn}() didn't finish within ${timeout / 1000} s in a new process`);
  const at = r.stdout.lastIndexOf(MARK);
  if (r.code !== 0 || at < 0) {
    const lines = r.stderr.trim().split('\n');
    const reason = lines.find(l => /^\w*(Error|Exception)\b.*:/.test(l)) ?? lines.at(-1) ?? 'no output';
    throw new Error(`${fn}() failed in a new process: ${(reason || 'no output').slice(0, 300)}`);
  }
  return JSON.parse(r.stdout.slice(at + MARK.length));
}

/**
 * Calls `fn(...args)` from `file` in a new Node process and resolves what it returned (through
 * JSON; undefined becomes null), so module state, timers and process-wide changes stay out of the
 * checker. A relative file is in WORK; the process runs in WORK (or `cwd`) with `env` added.
 * Throws with the function's error, or after `timeout` ms.
 */
export function callInNewProcess(file, fn, args = [], { timeout = 10_000, env = {}, cwd } = {}) {
  const body = `const out = await m[${JSON.stringify(fn)}](...${JSON.stringify(args)});
process.stdout.write('\\n${MARK}' + JSON.stringify(out ?? null));`;
  return inNewProcess(file, fn, body, { timeout, env, cwd });
}

/**
 * Calls `fn` once per argument list in argsList, in order, in one new Node process (one module
 * instance), and resolves the list of results. Otherwise as callInNewProcess().
 */
export function mapInNewProcess(file, fn, argsList, { timeout = 15_000, env = {}, cwd } = {}) {
  const body = `const out = [];
for (const args of ${JSON.stringify(argsList)}) out.push(await m[${JSON.stringify(fn)}](...args));
process.stdout.write('\\n${MARK}' + JSON.stringify(out));`;
  return inNewProcess(file, fn, body, { timeout, env, cwd });
}

/**
 * Writes `dir/name`, an executable Node script whose body is `source` (CommonJS), and resolves its
 * path: a stand-in for a command the learner's script calls (put `dir` first on PATH).
 */
export async function standIn(dir, name, source) {
  const file = join(dir, name);
  await writeFile(file, `#!/usr/bin/env node\n${source}\n`);
  await chmod(file, 0o755);
  return file;
}

/** A TCP port on 127.0.0.1 that was free a moment ago. */
export function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolvePort(port));
    });
  });
}

/** Resolves true once something accepts connections on 127.0.0.1:port, false after `ms`. */
export async function waitForPort(port, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const open = await new Promise(r => {
      const sock = connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); r(true); });
      sock.once('error', () => r(false));
    });
    if (open) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return false;
}

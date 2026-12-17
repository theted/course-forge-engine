// Helpers for JavaScript checkers (drills/checks/NN.mjs), the counterpart of check.sh.
//
// A checker prints one PASS, FAIL or SKIP line per requirement; the harness (bin/course check NN)
// counts them, prints the Result line and records progress. Check what the learner PRODUCED: the
// files in their workspace and how those files behave, never how they were written.
//
//   import { check, readJson, work } from 'course-forge-engine/assert';
//   const tools = await check('tools.json is valid JSON', () => readJson('tools.json'));
//
// check(desc, fn) runs fn. A thrown error or a returned `false` fails the check; the error's message
// is shown under it as the fix-it hint. throw new Skip('why') turns it into a SKIP. Any other return
// value is passed back, so later checks can use what an earlier one parsed (undefined on failure).
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse as parseYaml } from 'yaml';
import { splitFrontmatter } from './course.mjs';

export const WORK = process.env.WORK ?? '';
export const COURSE_ROOT = process.env.COURSE_ROOT ?? '';
if (!WORK || !COURSE_ROOT) {
  console.error('Run checkers through bin/course check NN: WORK and COURSE_ROOT are not set.');
  process.exit(2);
}

const color = process.env.COURSE_COLOR === '1';
const paint = (code, word) => (color ? `\x1b[${code}m${word}\x1b[0m` : word);
const line = (word, code, desc) => console.log(`  ${paint(code, word)} ${desc}`);
export const ok = desc => line('PASS', 32, desc);
export const bad = desc => line('FAIL', 31, desc);
export const skip = desc => line('SKIP', 33, desc);
/** Free text under a check: how to fix it. */
export const hint = (...text) => text.flatMap(t => String(t).split('\n')).forEach(t => console.log(`         ${t}`));

export class Skip extends Error {}
/** A failure whose message is the hint: throw fail('what is wrong and how to fix it'). */
export const fail = message => new Error(message);

export const check = async (desc, fn) => {
  try {
    const value = await fn();
    if (value === false) {
      bad(desc);
      return undefined;
    }
    ok(desc);
    return value === undefined ? true : value;
  } catch (e) {
    if (e instanceof Skip) {
      skip(`${desc}: ${e.message}`);
      return undefined;
    }
    bad(desc);
    if (e?.message) hint(e.message);
    if (process.env.CHECK_DEBUG && e?.stack) hint(e.stack.split('\n').slice(1, 4).join('\n'));
    return undefined;
  }
};

/** An absolute path inside the learner's workspace. Refuses paths that leave it. */
export const work = (path = '.') => {
  const full = resolve(WORK, path);
  const rel = relative(WORK, full);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${path} is outside the drill workspace`);
  return full;
};

export const exists = path => access(work(path)).then(() => true, () => false);

export const readText = async path => {
  try {
    return await readFile(work(path), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') throw fail(`${path} is missing: create it in ${WORK}`);
    throw e;
  }
};

export const readJson = async path => {
  const text = await readText(path);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw fail(`${path} is not valid JSON: ${e.message}`);
  }
};

export const readYaml = async path => {
  const text = await readText(path);
  try {
    return parseYaml(text);
  } catch (e) {
    throw fail(`${path} is not valid YAML: ${e.message}`);
  }
};

export const readFrontmatter = async path => {
  const text = await readText(path);
  try {
    return splitFrontmatter(text);
  } catch (e) {
    throw fail(`${path}: ${e.message}`);
  }
};

// JSON Schema 2020-12, the dialect tool input schemas and structured outputs use, with the string
// formats validated (ajv-formats: date-time, time, date, duration, email, hostname, uri, ipv4, ipv6,
// uuid and more). A format Ajv doesn't know is ignored, as JSON Schema allows, without the warning
// Ajv would print into the checker's output.
const logger = { log() {}, warn: (...a) => { if (!/^unknown format/.test(String(a[0]))) console.warn(...a); }, error: (...a) => console.error(...a) };
const ajv = new Ajv2020({ allErrors: true, strict: false, logger });
addFormats(ajv);

/** Throws with a readable reason unless `schema` is itself a valid JSON Schema. */
export const assertSchema = (schema, what = 'schema') => {
  if (!ajv.validateSchema(schema)) throw fail(`${what} is not a valid JSON Schema: ${ajv.errorsText(ajv.errors)}`);
  return true;
};

/** Returns null when `data` matches `schema`, else the reasons as one line. */
export const schemaErrors = (schema, data) => {
  const validate = ajv.compile(schema);
  return validate(data) ? null : ajv.errorsText(validate.errors, { dataVar: 'value' });
};

const collect = (child, timeout, input) => new Promise(resolvePromise => {
  let stdout = '', stderr = '', timedOut = false;
  child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeout);
  child.on('error', e => { clearTimeout(timer); resolvePromise({ code: null, stdout, stderr: stderr + e.message, timedOut }); });
  child.on('close', code => { clearTimeout(timer); resolvePromise({ code, stdout, stderr, timedOut }); });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
});

/**
 * Runs a command with `input` on stdin (an object is sent as JSON), as Claude Code runs a hook.
 * Returns {code, stdout, stderr, timedOut}. The command runs through bash in `cwd` (default: WORK).
 */
export const runHook = (command, input, { cwd = WORK, env = {}, timeout = 10_000 } = {}) => {
  const child = spawn('bash', ['-c', command], { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  return collect(child, timeout, typeof input === 'string' ? input : JSON.stringify(input));
};

/** Runs a command to completion. Returns {code, stdout, stderr, timedOut}. */
export const run = (command, args = [], { cwd = WORK, env = {}, timeout = 60_000, input = '' } = {}) => {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  return collect(child, timeout, input);
};

/**
 * A minimal MCP client over stdio (newline-delimited JSON-RPC 2.0), enough to grade a server:
 * initialize, tools/list, tools/call. `noise` collects stdout lines that are not JSON-RPC, which
 * break real clients: a server must log to stderr only.
 */
export const mcpStdio = async (command, args = [], { cwd = WORK, env = {}, timeout = 10_000 } = {}) => {
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = new Map();
  const noise = [];
  let stderr = '';
  let nextId = 1;
  let buffer = '';
  let exited = null;
  child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
  child.stdout.setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!text) continue;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        noise.push(text);
        continue;
      }
      if (msg?.jsonrpc !== '2.0') {
        noise.push(text);
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  const gone = new Promise(r => child.on('close', (code, signal) => { exited = { code, signal }; r(); }));
  child.on('error', e => { stderr += e.message; });
  child.stdin.on('error', () => {});

  const request = (method, params) => {
    if (exited) return Promise.reject(fail(`the server exited (code ${exited.code}) before ${method}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolveReply, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(fail(`no reply to ${method} within ${timeout / 1000} s${stderr ? `; stderr: ${stderr.trim().split('\n').slice(-3).join(' | ')}` : ''}`));
      }, timeout);
      pending.set(id, msg => { clearTimeout(timer); resolveReply(msg); });
      gone.then(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        clearTimeout(timer);
        reject(fail(`the server exited (code ${exited.code}) during ${method}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`));
      });
    });
  };
  const notify = (method, params) => { if (!exited) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'); };

  return {
    noise,
    get stderr() { return stderr; },
    get exited() { return exited; },
    request,
    async initialize() {
      const reply = await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'course-forge-checker', version: '1' },
      });
      if (reply.error) throw fail(`initialize failed: ${reply.error.message}`);
      notify('notifications/initialized');
      return reply.result;
    },
    async listTools() {
      const reply = await request('tools/list', {});
      if (reply.error) throw fail(`tools/list failed: ${reply.error.message}`);
      return reply.result.tools ?? [];
    },
    /** Returns the whole JSON-RPC reply: {result} (which may carry isError) or {error}. */
    callTool: (name, args) => request('tools/call', { name, arguments: args }),
    async close() {
      if (exited) return;
      child.stdin.end();
      const t = setTimeout(() => child.kill('SIGKILL'), 2000);
      await gone;
      clearTimeout(t);
    },
  };
};

/** The course root path of a file, e.g. a fixture: drills/fixtures/03/cases.json. */
export const course = (...parts) => join(COURSE_ROOT, ...parts);

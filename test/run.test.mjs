// course-forge-engine/run: loading and running the learner's code.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ENGINE } from './helpers.mjs';
import { callInNewProcess, freePort, freshImport, mapInNewProcess, runGroup, standIn, waitForPort, workFile } from '../lib/run.mjs';

const workspace = async (t, files = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'run-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
};

// Runs a checker body with WORK = dir; returns its stdout lines.
const checker = async (dir, body) => {
  const file = join(dir, 'checker.mjs');
  await writeFile(file, `import * as run from ${JSON.stringify(join(ENGINE, 'lib/run.mjs'))};\n${body}\n`);
  const { stdout } = await promisify(execFile)(process.execPath, [file], { env: { ...process.env, WORK: dir, COURSE_ROOT: dir, COURSE_COLOR: '0', DRILL: '07' } });
  return stdout.trimEnd().split('\n');
};

test('loadModule: one check line, TypeScript first, and a hint that says what is wrong', async t => {
  const dir = await workspace(t, {
    'agent.ts': 'export function runAgent(x: number): number { return x * 2; }\nexport const LIMIT = 3;\n',
    'agent.mjs': 'export function runAgent() { return "the mjs"; }\n',
    'half.mjs': 'export function one() {}\n',
    'broken.ts': 'enum Color { Red }\nexport function f() {}\n',
  });
  const lines = await checker(dir, `
    const mod = await run.loadModule('agent', ['runAgent']);
    console.log('got', mod.runAgent(21), mod.LIMIT);
    await run.loadModule('half', ['one', 'two']);
    await run.loadModule('missing', ['f']);
    await run.loadModule('broken', ['f']);`);
  assert.equal(lines[0], '  PASS agent.ts (or agent.mjs) exports runAgent');
  assert.equal(lines[1], 'got 42 3', 'the .ts file wins over the .mjs');
  assert.equal(lines[2], '  FAIL half.ts (or half.mjs) exports one, two');
  assert.match(lines[3], /half\.mjs has no exported function named two/);
  assert.equal(lines[4], '  FAIL missing.ts (or missing.mjs) exports f');
  assert.match(lines[5], /write work\/07\/missing\.ts \(or missing\.mjs\); bin\/course setup puts a start file there/);
  assert.equal(lines[6], '  FAIL broken.ts (or broken.mjs) exports f');
  assert.ok(lines.some(l => /enums, namespaces and parameter properties need a build step/.test(l)), lines.join('\n'));
});

test('workFile finds the learner\'s file; freshImport gives a new module instance each time', async t => {
  const dir = await workspace(t, { 'counter.mjs': 'let n = 0;\nexport const next = () => ++n;\n' });
  assert.equal(await workFile(join(dir, 'counter')), join(dir, 'counter.mjs'));
  assert.equal(await workFile(join(dir, 'nothing')), null);
  const a = await freshImport(join(dir, 'counter'));
  a.next();
  a.next();
  const b = await freshImport(join(dir, 'counter'));
  assert.equal(b.next(), 1, 'module state starts over');
  assert.equal(await freshImport(join(dir, 'nothing')), null);
});

test('callInNewProcess and mapInNewProcess return through JSON and report the function\'s error', async t => {
  const dir = await workspace(t, {
    'm.mjs': `let calls = 0;
export const add = (a, b) => a + b;
export const where = () => process.cwd();
export const env = () => process.env.EXTRA;
export const count = () => ++calls;
export const nothing = () => undefined;
export const boom = () => { throw new TypeError('bad input'); };
export const hang = () => new Promise(() => setInterval(() => {}, 1000));`,
  });
  const file = join(dir, 'm.mjs');
  assert.equal(await callInNewProcess(file, 'add', [2, 3]), 5);
  assert.equal(await callInNewProcess(file, 'nothing'), null);
  assert.equal(await callInNewProcess(file, 'env', [], { env: { EXTRA: 'yes' } }), 'yes');
  assert.equal(await callInNewProcess(file, 'where', [], { cwd: dir }), dir);
  await assert.rejects(callInNewProcess(file, 'boom'), /boom\(\) failed in a new process: TypeError: bad input/);
  await assert.rejects(callInNewProcess(file, 'hang', [], { timeout: 300 }), /hang\(\) didn't finish within 0\.3 s in a new process/);
  assert.deepEqual(await mapInNewProcess(file, 'count', [[], [], []]), [1, 2, 3], 'one process, one module instance');
  assert.deepEqual(await mapInNewProcess(file, 'add', [[1, 1], [2, 2]]), [2, 4]);
});

test('runGroup kills the whole process group on timeout; replaceEnv sets the whole environment', async t => {
  const started = Date.now();
  const r = await runGroup('bash', ['-c', 'sleep 30 & sleep 30; echo never'], { timeout: 200 });
  assert.equal(r.timedOut, true);
  assert.equal(r.code, null);
  assert.ok(Date.now() - started < 5000, 'the grandchild holding the pipes did not hold the call');
  const env = await runGroup('/usr/bin/env', [], { env: { ONLY: '1' }, replaceEnv: true });
  assert.equal(env.stdout.trim(), 'ONLY=1');
  const input = await runGroup('cat', [], { input: 'piped' });
  assert.deepEqual([input.code, input.stdout], [0, 'piped']);
  const missing = await runGroup('no-such-command-xyz', []);
  assert.equal(missing.code, null);
  assert.match(missing.stderr, /ENOENT/);
  const dir = await workspace(t);
  const file = await standIn(dir, 'gh', 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const called = await runGroup('gh', ['pr', 'view'], { env: { PATH: `${dir}:${process.env.PATH}` } });
  assert.equal(file, join(dir, 'gh'));
  assert.equal(called.stdout, '["pr","view"]');
});

test('freePort finds a port and waitForPort sees a server come up', async t => {
  const port = await freePort();
  assert.ok(port > 0);
  assert.equal(await waitForPort(port, 200), false);
  const server = createServer(() => {});
  t.after(() => server.close());
  setTimeout(() => server.listen(port, '127.0.0.1'), 150);
  assert.equal(await waitForPort(port, 3000), true);
});

// The checker helpers, run the way the harness runs them: in a child process with WORK and COURSE_ROOT.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ENGINE } from './helpers.mjs';

const ASSERT = join(ENGINE, 'lib/assert.mjs');

const workspace = async (t, files = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'assert-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  return dir;
};

// Runs a checker body; returns its stdout lines.
const checker = async (dir, body) => {
  const file = join(dir, 'checker.mjs');
  await writeFile(file, `import * as a from ${JSON.stringify(ASSERT)};\n${body}\n`);
  const { stdout } = await promisify(execFile)(process.execPath, [file], { env: { ...process.env, WORK: dir, COURSE_ROOT: dir, COURSE_COLOR: '0' } });
  return stdout.trimEnd().split('\n');
};

test('the helpers refuse to run outside the harness', async t => {
  const dir = await workspace(t);
  const file = join(dir, 'c.mjs');
  await writeFile(file, `import ${JSON.stringify(ASSERT)};`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['WORK', 'COURSE_ROOT'].includes(k)));
  await assert.rejects(promisify(execFile)(process.execPath, [file], { env }), e => e.code === 2 && /bin\/course check/.test(e.stderr));
});

test('readers name the file and the problem; YAML, JSON and frontmatter parse', async t => {
  const dir = await workspace(t, {
    'a.json': '{"x": 1}', 'bad.json': '{"x": ', 'b.yaml': 'x: [1, 2]\n',
    'SKILL.md': '---\nname: demo\ndescription: Use it when testing.\n---\n# Body\n',
  });
  const lines = await checker(dir, `
    await a.check('json', async () => (await a.readJson('a.json')).x === 1);
    await a.check('bad json', () => a.readJson('bad.json'));
    await a.check('yaml', async () => (await a.readYaml('b.yaml')).x.length === 2);
    await a.check('frontmatter', async () => (await a.readFrontmatter('SKILL.md')).meta.name === 'demo');
    await a.check('schema check', () => { a.assertSchema({ type: 'object', properties: { n: { type: 'integer' } } }); return a.schemaErrors({ type: 'integer' }, 'x') !== null; });
    await a.check('bad schema', () => a.assertSchema({ type: 'objet' }));`);
  assert.deepEqual(lines.filter(l => /^\s+(PASS|FAIL)/.test(l)), [
    '  PASS json', '  FAIL bad json', '  PASS yaml', '  PASS frontmatter', '  PASS schema check', '  FAIL bad schema',
  ]);
  assert.ok(lines.some(l => /bad\.json/.test(l) && /JSON/.test(l)), lines.join('\n'));
});

test('runHook pipes JSON to a hook and returns its exit code and streams', async t => {
  const dir = await workspace(t, {
    'hook.sh': '#!/usr/bin/env bash\ninput="$(cat)"\ncase "$input" in *"rm -rf"*) echo "blocked: destructive" >&2; exit 2;; esac\nexit 0\n',
  });
  const lines = await checker(dir, `
    const blocked = await a.runHook('bash hook.sh', { tool_name: 'Bash', tool_input: { command: 'rm -rf /' } });
    await a.check('blocks rm -rf with exit 2', () => blocked.code === 2 && /destructive/.test(blocked.stderr));
    const allowed = await a.runHook('bash hook.sh', { tool_name: 'Bash', tool_input: { command: 'ls' } });
    await a.check('allows ls', () => allowed.code === 0);
    const slow = await a.runHook('sleep 5', {}, { timeout: 200 });
    await a.check('times out', () => slow.timedOut);`);
  assert.deepEqual(lines, ['  PASS blocks rm -rf with exit 2', '  PASS allows ls', '  PASS times out']);
});

test('mcpStdio talks to a stdio MCP server, and catches log lines on stdout', async t => {
  const server = `
    const rl = (await import('node:readline')).createInterface({ input: process.stdin });
    console.log('server starting');           // noise: a real client chokes on this
    const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
    rl.on('line', line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } } });
      else if (msg.method === 'tools/list') send({ id: msg.id, result: { tools: [{ name: 'add', inputSchema: { type: 'object' } }] } });
      else if (msg.method === 'tools/call') {
        const { a, b } = msg.params.arguments;
        if (typeof a !== 'number') send({ id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'a must be a number' }] } });
        else send({ id: msg.id, result: { content: [{ type: 'text', text: String(a + b) }] } });
      }
    });`;
  const dir = await workspace(t, { 'server.mjs': server });
  const lines = await checker(dir, `
    const mcp = await a.mcpStdio(process.execPath, ['server.mjs']);
    try {
      await a.check('initializes', async () => (await mcp.initialize()).serverInfo.name === 't');
      await a.check('lists add', async () => (await mcp.listTools()).map(t => t.name).join() === 'add');
      await a.check('adds', async () => (await mcp.callTool('add', { a: 2, b: 3 })).result.content[0].text === '5');
      await a.check('bad input is a tool error', async () => (await mcp.callTool('add', { a: 'x', b: 3 })).result.isError === true);
      await a.check('stdout carries only protocol', () => { if (mcp.noise.length) throw a.fail('printed: ' + mcp.noise.join(' | ')); });
    } finally { await mcp.close(); }
    const dead = await a.mcpStdio(process.execPath, ['-e', 'process.exit(1)'], { timeout: 2000 });
    await a.check('a dead server is reported', () => dead.initialize());`);
  assert.deepEqual(lines.filter(l => /^\s+(PASS|FAIL)/.test(l)), [
    '  PASS initializes', '  PASS lists add', '  PASS adds', '  PASS bad input is a tool error',
    '  FAIL stdout carries only protocol', '  FAIL a dead server is reported',
  ]);
  assert.ok(lines.includes('         printed: server starting'), lines.join('\n'));
  assert.ok(lines.some(l => /exited \(code 1\)/.test(l)), lines.join('\n'));
});

test('schemaErrors validates string formats, and an unknown format is ignored without a warning', async t => {
  const dir = await workspace(t);
  const file = join(dir, 'formats.mjs');
  await writeFile(file, `import * as a from ${JSON.stringify(ASSERT)};
const s = { type: 'object', properties: { d: { type: 'string', format: 'date' }, t: { type: 'string', format: 'date-time' }, e: { type: 'string', format: 'email' },
  u: { type: 'string', format: 'uuid' }, p: { type: 'string', format: 'duration' }, x: { type: 'string', format: 'made-up' } } };
console.log(a.schemaErrors(s, { d: '2026-12-17', t: '2026-12-17T10:00:00Z', e: 'ana@example.com', u: '6f1c2a5e-8b1d-4c3a-9f2e-1a2b3c4d5e6f', p: 'P1D', x: 'anything' }));
console.log(a.schemaErrors(s, { d: '2026-13-45', t: '2026-12-17 10:00', e: 'ana', u: '123', p: '1 day' }));`);
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [file], { env: { ...process.env, WORK: dir, COURSE_ROOT: dir } });
  const [ok, bad] = stdout.trim().split('\n');
  assert.equal(ok, 'null');
  for (const field of ['d', 't', 'e', 'u', 'p']) assert.match(bad, new RegExp(`value/${field} must match format`));
  assert.equal(stderr, '', 'no "unknown format ignored" warning');
});

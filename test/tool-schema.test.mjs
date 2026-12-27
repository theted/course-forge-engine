// course-forge-engine/tool-schema: tool definitions, schemas, strict-mode limits and MCP results.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ENGINE } from './helpers.mjs';
import { resultData, resultText, showInput, STRICT_LIMITS, STRICT_LIMITS_LATER, strictProblems, strictRequestProblems } from '../lib/tool-schema.mjs';

const checker = async (t, files, body) => {
  const dir = await mkdtemp(join(tmpdir(), 'tool-schema-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const file = join(dir, 'checker.mjs');
  await writeFile(file, `import * as ts from ${JSON.stringify(join(ENGINE, 'lib/tool-schema.mjs'))};\n${body}\n`);
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [file], { env: { ...process.env, WORK: dir, COURSE_ROOT: dir, COURSE_COLOR: '0', DRILL: '02' } });
  return { lines: stdout.trimEnd().split('\n'), stderr };
};

const ORDER = {
  type: 'object',
  properties: { order_id: { type: 'string', pattern: '^ORD-\\d+$' }, placed: { type: 'string', format: 'date' }, note: { type: ['string', 'null'] } },
  required: ['order_id', 'placed', 'note'],
  additionalProperties: false,
};

test('loadTools, objectSchema and schemaCases print one check line each, titled as the courses titled them', async t => {
  const tools = [{ name: 'get_order', description: 'd', input_schema: ORDER }, { name: 'refund', description: 'd', input_schema: { type: 'string' } }];
  const { lines, stderr } = await checker(t, { 'tools.json': JSON.stringify(tools), 'one.json': JSON.stringify([tools[0], tools[0]]) }, `
    const loaded = await ts.loadTools('tools.json', ['get_order', 'refund'], 'tools.json defines get_order and refund');
    await ts.loadTools('one.json', ['get_order', 'cancel'], 'one.json');
    const schema = await ts.objectSchema('get_order', loaded.get_order);
    await ts.objectSchema('refund', loaded.refund);
    const { accepts, rejects } = ts.schemaCases('get_order', schema);
    await accepts({ order_id: 'ORD-1', placed: '2026-12-17', note: null }, 'a full order');
    await rejects({ order_id: 'ORD-1', placed: 'tomorrow', note: null }, 'a date that isn\\'t one');
    await rejects({ order_id: 'ORD-1', placed: '2026-12-17', note: null }, 'the wrong way round');
    await accepts({ order_id: 'nope', placed: '2026-12-17', note: null }, 'the wrong way round', 'a bad id');
    await ts.schemaCases('missing', undefined).accepts({}, 'no schema');`);
  assert.deepEqual(lines.filter(l => /^\s+(PASS|FAIL)/.test(l)), [
    '  PASS tools.json defines get_order and refund',
    '  FAIL one.json',
    '  PASS get_order: input_schema is a valid JSON Schema for an object',
    '  FAIL refund: input_schema is a valid JSON Schema for an object',
    '  PASS get_order accepts {order_id:"ORD-1",placed:"2026-12-17",note:null} (a full order)',
    '  PASS get_order rejects {order_id:"ORD-1",placed:"tomorrow",note:null} (a date that isn\'t one)',
    '  FAIL get_order rejects {order_id:"ORD-1",placed:"2026-12-17",note:null} (the wrong way round)',
    '  FAIL get_order accepts a bad id (the wrong way round)',
    '  FAIL missing accepts {} (no schema)',
  ]);
  assert.ok(lines.some(l => /missing: cancel; twice: get_order/.test(l)), lines.join('\n'));
  assert.ok(lines.some(l => /the top-level "type" must be "object"/.test(l)));
  assert.ok(lines.some(l => /accepted, but it should not be/.test(l)));
  assert.ok(lines.some(l => /rejected: value\/order_id must match pattern/.test(l)));
  assert.ok(lines.some(l => /no usable schema to test/.test(l)));
  assert.doesNotMatch(stderr, /unknown format/);
});

test('startServer skips, with one line, when the course has no MCP SDK installed', async t => {
  const { lines } = await checker(t, { 'server.mjs': '' }, 'console.log(await ts.startServer());');
  assert.deepEqual(lines, ['  SKIP the MCP server drills need the course\'s packages: run npm ci in the course folder', 'null']);
});

test('showInput drops the quotes around plain keys, as check titles show inputs', () => {
  assert.equal(showInput({ order_id: 'A', n: 1 }), '{order_id:"A",n:1}');
});

test('strictProblems: what strict tool use and structured outputs refuse, by the docs\' list', () => {
  const ok = strictProblems(ORDER);
  assert.deepEqual(ok, { problems: [], optional: 0, unions: 1 });
  const bad = strictProblems({
    type: 'object',
    properties: {
      qty: { type: 'integer', minimum: 1 },
      code: { type: 'string', pattern: '^(?=A)\\w+$' },
      word: { type: 'string', pattern: '\\bcat\\b' },
      twice: { type: 'string', pattern: '(a)\\1' },
      tags: { type: 'array', items: { type: 'string' }, minItems: 2, uniqueItems: true },
      when: { type: 'string', format: 'date-time' },
      zip: { type: 'string', format: 'postal-code' },
      kind: { enum: ['a', { b: 1 }] },
      either: { oneOf: [{ type: 'string' }, { type: 'number' }] },
      mixed: { type: 'string', anyOf: [{ type: 'string' }] },
      both: { allOf: [{ type: 'string' }, { type: 'number' }] },
      nested: { allOf: [{ $ref: '#/$defs/a' }, { type: 'object', additionalProperties: false }] },
      remote: { $ref: 'https://example.com/s.json' },
      open: { type: 'object', properties: {} },
      tree: { $ref: '#/$defs/node' },
    },
    required: ['qty'],
    additionalProperties: false,
    $defs: {
      a: { type: 'object', additionalProperties: false },
      node: { type: 'object', properties: { child: { $ref: '#/$defs/node' } }, additionalProperties: false },
    },
  }, 'input_schema');
  const has = re => assert.ok(bad.problems.some(p => re.test(p)), `${re} in:\n${bad.problems.join('\n')}`);
  has(/^input_schema\.qty: "minimum" is not supported/);
  has(/input_schema\.code: pattern uses lookahead or lookbehind/);
  has(/input_schema\.word: pattern uses word boundaries/);
  has(/input_schema\.twice: pattern uses backreferences/);
  has(/input_schema\.tags: minItems 2 \(only 0 or 1\)/);
  has(/input_schema\.tags: "uniqueItems"/);
  has(/input_schema\.zip: format "postal-code" is not supported/);
  has(/input_schema\.kind: enum may hold only strings, numbers, booleans or null/);
  has(/input_schema\.either: "oneOf"/);
  has(/input_schema\.mixed: anyOf can't sit beside type/);
  has(/input_schema\.both: allOf schemas conflict/);
  has(/input_schema\.nested: allOf with two or more schemas can't include one that holds \$ref/);
  has(/input_schema\.remote: external \$ref/);
  has(/input_schema\.open: an object needs "additionalProperties": false/);
  has(/input_schema\.tree: \$ref "#\/\$defs\/node" makes the schema recursive/);
  assert.ok(!bad.problems.some(p => /\.when:/.test(p)), 'date-time is a supported format');
  assert.equal(bad.optional, 15, 'every property but qty is optional, and $defs.node.child');
  assert.equal(bad.unions, 1, 'mixed uses anyOf');
  assert.equal(strictProblems({ type: 'object', properties: {}, additionalProperties: false }).problems.length, 0);
  assert.match(strictProblems({ type: 'object' }).problems[0], /^schema: /, 'the root is called "schema" unless named');
});

test('strictProblems accepts string lengths, and only annotations beside anyOf', () => {
  const wrap = x => ({ type: 'object', properties: { x }, required: ['x'], additionalProperties: false });
  assert.deepEqual(strictProblems(wrap({ type: 'string', minLength: 1, maxLength: 4 })).problems, []);
  const anyOf = [{ type: 'string' }, { type: 'null' }];
  assert.deepEqual(strictProblems(wrap({ title: 't', description: 'd', anyOf })).problems, []);
  for (const beside of [{ type: 'string' }, { properties: {} }, { enum: ['a'] }])
    assert.ok(strictProblems(wrap({ ...beside, anyOf })).problems.some(p => /anyOf can't sit beside/.test(p)), JSON.stringify(beside));
});

test('strictRequestProblems applies the 20/24/16 limits to Claude 5.5 and earlier only', () => {
  const tools = Array.from({ length: 25 }, (_, i) => ({
    name: `t${i}`, strict: true,
    input_schema: { type: 'object', properties: { a: { type: ['string', 'null'] } }, additionalProperties: false },
  }));
  for (const model of [undefined, 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-haiku-4-5-20251001', 'claude-sonnet-4-20250514', 'claude-mythos-preview'])
    assert.equal(strictRequestProblems({ model, tools }).problems.length, 3, String(model));
  for (const model of ['claude-sonnet-5-6', 'claude-opus-5-6', 'us.anthropic.claude-opus-5-6', 'claude-opus-6'])
    assert.deepEqual(strictRequestProblems({ model, tools }), { problems: [], strictTools: 25, optional: 25, unions: 25 }, model);
  assert.deepEqual(STRICT_LIMITS_LATER, { strictTools: 256 });
  const many = Array.from({ length: 257 }, (_, i) => ({ ...tools[0], name: `t${i}` }));
  assert.deepEqual(strictRequestProblems({ model: 'claude-opus-5-6', tools: many }).problems, ['request: 257 strict tools (at most 256)']);
});

test('strictRequestProblems adds up every strict schema in a request against the per-request limits', () => {
  assert.deepEqual(STRICT_LIMITS, { strictTools: 20, optional: 24, unions: 16 });
  const tool = (name, n, strict = true) => ({
    name, strict,
    input_schema: { type: 'object', properties: Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, { type: ['string', 'null'] }])), additionalProperties: false },
  });
  const fine = strictRequestProblems({ tools: [tool('a', 6), tool('b', 6), tool('c', 50, false)] });
  assert.deepEqual(fine, { problems: [], strictTools: 2, optional: 12, unions: 12 });
  const over = strictRequestProblems({ tools: [tool('a', 6), tool('b', 6), tool('c', 6), tool('d', 6)], output_config: { format: { type: 'json_schema', schema: { type: 'object', properties: { x: { type: 'string' } }, additionalProperties: false } } } });
  assert.equal(over.optional, 25);
  assert.ok(over.problems.some(p => /25 optional parameters across the strict schemas \(at most 24\)/.test(p)), over.problems.join('\n'));
  assert.ok(over.problems.some(p => /24 union-typed parameters across the strict schemas \(at most 16\)/.test(p)));
  const many = strictRequestProblems({ tools: Array.from({ length: 21 }, (_, i) => tool(`t${i}`, 0)) });
  assert.ok(many.problems.some(p => /21 strict tools \(at most 20\)/.test(p)));
});

test('resultText and resultData read an MCP tool result', () => {
  const result = { content: [{ type: 'text', text: '{"n":1}' }, { type: 'image', data: '' }, { type: 'text', text: 'more' }] };
  assert.equal(resultText(result), '{"n":1}\nmore');
  assert.equal(resultData(result), undefined, 'two text blocks are not one JSON value');
  assert.deepEqual(resultData({ content: [{ type: 'text', text: '{"n":1}' }] }), { n: 1 });
  assert.deepEqual(resultData({ structuredContent: { n: 2 }, content: [] }), { n: 2 });
  assert.equal(resultText(undefined), '');
});

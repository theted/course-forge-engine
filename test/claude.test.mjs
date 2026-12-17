// The spend-guarded Claude client for claude-api drills: replay, record, caps, and selftest end to end.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createClaude, estimateUsd, ReplayMiss, replayKey, SpendCapError, usageUsd } from '../lib/claude.mjs';
import { cli, demoCourse, git } from './helpers.mjs';

const tmp = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};
const REQUEST = { model: 'claude-haiku-5-5', max_tokens: 100, messages: [{ role: 'user', content: 'Summarise: Oslo, rain' }] };
const REPLY = { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Rain in Oslo.' }], stop_reason: 'end_turn', usage: { input_tokens: 12, output_tokens: 6 } };

test('the replay key ignores key order and undefined fields', () => {
  assert.equal(replayKey({ b: 1, a: [1, { y: 2, x: 1 }] }), replayKey({ a: [1, { x: 1, y: 2 }], b: 1, c: undefined }));
  assert.notEqual(replayKey(REQUEST), replayKey({ ...REQUEST, max_tokens: 101 }));
});

test('costs: the estimate is pessimistic, usage is exact, unknown models have no price', () => {
  assert.ok(estimateUsd(REQUEST) >= usageUsd('claude-haiku-5-5', { input_tokens: 20, output_tokens: 100 }));
  assert.equal(usageUsd('claude-haiku-5-5', { input_tokens: 1e5, output_tokens: 1e6 }), 0.51);
  // Over 100K prompt tokens Haiku 5.5 bills at its long-context price ($0.50 / $2.50).
  assert.equal(usageUsd('claude-haiku-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 3);
  // Cache reads bill at the model's cache-hit price, not the input price.
  assert.equal(usageUsd('claude-sonnet-5-5', { input_tokens: 0, cache_read_input_tokens: 1e6, output_tokens: 0 }), 0.1);
  assert.equal(estimateUsd({ ...REQUEST, model: 'claude-haiku-4-5' }), null);
});

test('replay answers from recordings, and a request never recorded fails without calling anything', async t => {
  const dir = await tmp(t);
  await writeFile(join(dir, `${replayKey(REQUEST)}.json`), JSON.stringify({ request: REQUEST, reply: REPLY }));
  let liveCalls = 0;
  const claude = createClaude({ mode: 'replay', drill: '03', replayDir: dir, live: async () => liveCalls++ });
  assert.deepEqual(await claude.client.messages.create(REQUEST), REPLY);
  await assert.rejects(claude.client.messages.create({ ...REQUEST, max_tokens: 99 }), e => e instanceof ReplayMiss && /selftest 03 --live-claude/.test(e.message));
  assert.equal(liveCalls, 0);
  assert.equal(claude.calls.length, 2, 'every attempt is kept for the checker');
  assert.equal(claude.calls[1].request.max_tokens, 99);
});

test('record calls the API, saves the exchange, and writes the actual cost to the ledger', async t => {
  const dir = await tmp(t);
  const ledger = join(dir, 'spend.tsv');
  const claude = createClaude({ mode: 'record', drill: '03', replayDir: join(dir, 'replay'), live: async () => REPLY, ledger, caps: { perCheck: 0.05, perMonth: 5 } });
  await claude.client.messages.create(REQUEST);
  const saved = JSON.parse(await readFile(join(dir, 'replay', `${replayKey(REQUEST)}.json`), 'utf8'));
  assert.deepEqual(saved, { request: REQUEST, reply: REPLY });
  const [ts, drill, model, usd] = (await readFile(ledger, 'utf8')).trim().split('\t');
  assert.match(ts, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual([drill, model, Number(usd)], ['03', 'claude-haiku-5-5', Number(usageUsd('claude-haiku-5-5', REPLY.usage).toFixed(6))]);
  assert.equal(claude.spent(), usageUsd('claude-haiku-5-5', REPLY.usage));
});

test('caps refuse a call before it is sent: per check, per month, and any model without a price', async t => {
  const dir = await tmp(t);
  let liveCalls = 0;
  const live = async () => { liveCalls++; return REPLY; };
  const ledger = join(dir, 'spend.tsv');
  let claude = createClaude({ mode: 'live', live, caps: { perCheck: estimateUsd(REQUEST) / 2 } });
  await assert.rejects(claude.client.messages.create(REQUEST), SpendCapError);

  const now = () => new Date('2026-12-15T12:00:00Z');
  await writeFile(ledger, ['2026-11-30T10:00:00Z\t03\tclaude-haiku-5-5\t4.999', '2026-12-01T10:00:00Z\t03\tclaude-haiku-5-5\t4.99999'].join('\n') + '\n');
  claude = createClaude({ mode: 'live', live, ledger, now, caps: { perMonth: 5 } });
  await assert.rejects(claude.client.messages.create(REQUEST), /this month's Claude API spending/);
  claude = createClaude({ mode: 'live', live, ledger, now: () => new Date('2027-01-02T00:00:00Z'), caps: { perMonth: 5 } });
  assert.deepEqual(await claude.client.messages.create(REQUEST), REPLY, 'last month does not count');

  await assert.rejects(claude.client.messages.create({ ...REQUEST, model: 'claude-fable-5-2' }), /not one a drill may use/);
  assert.equal(liveCalls, 1);
});

// A claude-api drill added to a copy of the demo course: summarise() must return Claude's text.
const CHECKER = `import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, fail } from 'course-forge-engine/assert';
import { claudeForCheck } from 'course-forge-engine/claude';
const claude = await claudeForCheck({ what: 'summarise() answers from Claude' });
if (!claude) process.exit(0);
const mod = await import(pathToFileURL(join(process.env.WORK, 'summarise.mjs')).href);
await check('summarise() returns Claude\\'s text', async () => {
  const text = await mod.summarise(claude.client, 'Oslo, rain');
  if (text !== 'Rain in Oslo.') throw fail('expected the reply text, got ' + JSON.stringify(text));
});
await check('asks for at most 100 output tokens', () => {
  if (!(claude.calls[0]?.request.max_tokens <= 100)) throw fail('set max_tokens to 100 or less');
});
`;
const SOLUTION = `export async function summarise(client, text) {
  const reply = await client.messages.create(${JSON.stringify(REQUEST).replace('"Summarise: Oslo, rain"', '`Summarise: ${text}`')});
  return reply.content[0].text;
}
`;

const courseWithClaudeDrill = async (t, { recorded }) => {
  const root = await demoCourse(t);
  const yaml = await readFile(join(root, 'course.yaml'), 'utf8');
  await writeFile(join(root, 'course.yaml'), yaml.replace('twins: ["03"]', 'twins: ["03", "04"]') + 'claude: {model: claude-haiku-5-5, max_usd_per_check: 0.01, max_usd_per_month: 1}\n');
  const put = async (path, text) => {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), text);
  };
  await put('drills/04-summarise.md', '---\nkind: claude-api\nminutes: 10\ntasks: ["1.1"]\ncost_usd: 0.001\n---\n# Drill 04: Summarise with Claude\n\nWrite `summarise(client, text)`.\n');
  await put('drills/checks/04.mjs', CHECKER);
  await put('drills/fixtures/04/start/summarise.mjs', 'export async function summarise() {\n  throw new Error("not written yet");\n}\n');
  await put('drills/solutions/04/files/summarise.mjs', SOLUTION);
  if (recorded) await put(`drills/fixtures/04/replay/${replayKey(REQUEST)}.json`, JSON.stringify({ request: REQUEST, reply: REPLY }));
  git(root, 'add', '-A');
  return root;
};

test('selftest replays a claude-api drill for free, and skips one with nothing recorded', async t => {
  assert.ok(/twins: \["03"\]/.test(await readFile(join(await demoCourse(t), 'course.yaml'), 'utf8')), 'fixture assumption: demo module lists twin 03');
  let root = await courseWithClaudeDrill(t, { recorded: true });
  let run = cli(root, ['selftest', '04'], { ANTHROPIC_API_KEY: '' });
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /fresh state does not pass/);
  assert.match(run.stdout, /solution passes \(2 checks\)/);

  root = await courseWithClaudeDrill(t, { recorded: false });
  run = cli(root, ['selftest', '04']);
  assert.equal(run.code, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /skipped \(Claude API drill with no recorded replies: run selftest with --live-claude once/);
});

test('a live check without credentials prints SKIP and never passes', async t => {
  const root = await courseWithClaudeDrill(t, { recorded: true });
  const config = await tmp(t);
  assert.equal(cli(root, ['setup', '04']).code, 0);
  const env = { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_PROFILE: '', XDG_CONFIG_HOME: config, COURSE_PROGRESS: join(config, 'p.tsv') };
  const run = cli(root, ['check', '04'], env);
  assert.match(run.stdout, /SKIP summarise\(\) answers from Claude: needs Claude API credentials/);
  assert.doesNotMatch(run.stdout, /PASS/);
});

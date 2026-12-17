// course-forge-engine/claude-script: the scripted stand-in for Claude.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { ENGINE } from './helpers.mjs';
import {
  apiError, asStream, connectionError, endTurn, errorEvent, functionPath, lastToolResults, lastUserText, messageFromEvents, refusal, reply,
  requestText, scriptedClient, streamEvents, systemOf, systemText, text, textOf, thinking, toolResultText, toolUse, usage,
} from '../lib/claude-script.mjs';

test('reply() builds a Messages API response; the stop reason follows the content', () => {
  const r = reply([toolUse('get_order', { id: 'ORD-1' })]);
  assert.equal(r.type, 'message');
  assert.equal(r.role, 'assistant');
  assert.equal(r.stop_reason, 'tool_use');
  assert.equal(r.stop_details, null);
  assert.equal(r.model, 'claude-haiku-5-5');
  assert.match(r.id, /^msg_scripted_\d{3,}$/);
  assert.match(r.content[0].id, /^toolu_scripted_\d{3,}$/);
  assert.deepEqual(r.usage, { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  assert.equal(reply([text('hi')]).stop_reason, 'end_turn');
  assert.equal(reply([text('cut')], 'max_tokens').stop_reason, 'max_tokens');
  assert.equal(reply([], 'end_turn').usage.output_tokens, 0);
  assert.equal(reply([text('x')], undefined, 'claude-opus-5-5').model, 'claude-opus-5-5', 'a string third argument is the model');
  assert.equal(reply([text('x')], 'end_turn', { model: 'claude-sonnet-5-5', usage: usage({ input: 5 }) }).usage.input_tokens, 5);
  assert.deepEqual(endTurn('Done.').content, [{ type: 'text', text: 'Done.' }]);
  assert.deepEqual(thinking('hmm'), { type: 'thinking', thinking: 'hmm', signature: 'scripted-signature' });
  assert.deepEqual(toolUse('t', {}, 'toolu_fixed'), { type: 'tool_use', id: 'toolu_fixed', name: 't', input: {} });
});

test('usage() and refusal() follow the API\'s shapes', () => {
  assert.deepEqual(usage({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }), { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 });
  const split = usage({ input: 1, cacheWrite: 4, cacheWrite1h: 6, serviceTier: 'batch' });
  assert.equal(split.cache_creation_input_tokens, 10);
  assert.deepEqual(split.cache_creation, { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 6 });
  assert.equal(split.service_tier, 'batch');
  const r = refusal('cyber', { explanation: 'declined' });
  assert.equal(r.stop_reason, 'refusal');
  assert.deepEqual(r.stop_details, { type: 'refusal', category: 'cyber', explanation: 'declined' });
  assert.deepEqual(r.content, []);
  assert.deepEqual(refusal().stop_details, { type: 'refusal', category: null, explanation: null });
  assert.equal(refusal(null, { partial: [text('Sure, here')] }).content.length, 1);
});

test('scriptedClient answers from the script and records deep copies of the requests', async () => {
  const model = scriptedClient([
    reply([toolUse('lookup', { id: 1 })]),
    (request, index, options) => endTurn(`request ${index + 1}, ${request.messages.length} messages, timeout ${options?.timeout}`),
  ]);
  const messages = [{ role: 'user', content: 'hi' }];
  const first = await model.client.messages.create({ model: 'claude-haiku-5-5', max_tokens: 100, messages });
  assert.equal(first.stop_reason, 'tool_use');
  first.content[0].input.id = 99;
  messages.push({ role: 'assistant', content: first.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: first.content[0].id, content: 'ok' }] });
  const second = await model.client.messages.create({ model: 'claude-haiku-5-5', max_tokens: 100, messages }, { timeout: 5 });
  assert.equal(second.content[0].text, 'request 2, 3 messages, timeout 5');
  assert.equal(model.requests[0].messages.length, 1, 'later pushes do not rewrite the first request');
  assert.equal(lastToolResults(model.requests[1])[0].content, 'ok');
  assert.deepEqual(lastToolResults(model.requests[0]), []);
  await assert.rejects(model.client.messages.create({ messages }), /no reply for request 3: the script ended after 2/);
  assert.equal(model.exhausted, 1);
  const step = reply([toolUse('x', { a: 1 })]);
  const again = scriptedClient(() => step);
  (await again.client.messages.create({})).content[0].input.a = 2;
  assert.equal((await again.client.messages.create({})).content[0].input.a, 1, 'a reply is a copy: changing it leaves the script alone');
  assert.equal((await scriptedClient(() => reply([text('every time')])).client.messages.create({})).content[0].text, 'every time');
});

test('a step that is an Error is thrown; an async step function works', async () => {
  const model = scriptedClient([new Error('boom'), async () => endTurn('later')]);
  await assert.rejects(model.client.messages.create({}), /boom/);
  assert.equal((await model.client.messages.create({})).content[0].text, 'later');
  assert.equal(model.requests.length, 2);
});

test('functions in a request: stripped and recorded by default, or thrown with onFunction "throw"', async () => {
  const tools = [{ name: 'get', description: 'd', input_schema: { type: 'object' }, run: () => 1 }];
  const model = scriptedClient([endTurn('ok')]);
  await model.client.messages.create({ tools });
  assert.deepEqual(model.functions, ['request.tools[0].run']);
  assert.deepEqual(model.requests[0].tools[0], { name: 'get', description: 'd', input_schema: { type: 'object' } });
  const strict = scriptedClient([endTurn('ok')], { onFunction: 'throw' });
  await assert.rejects(strict.client.messages.create({ tools }), /request\.tools\[0\]\.run is a function/);
  assert.deepEqual(strict.requests, []);
  assert.equal(functionPath({ a: [{ b: () => {} }] }), 'request.a[0].b');
  assert.equal(functionPath({ a: 1 }), null);
});

test('streaming: create({ stream: true }) and messages.stream() give the event sequence; finalMessage() rebuilds the reply', async () => {
  const message = reply([thinking('Let me see.'), text('Hello there, world!'), toolUse('get', { id: 'A-1', n: 2 })], 'tool_use', { model: 'claude-sonnet-5-5', usage: usage({ input: 10, output: 30 }) });
  const events = streamEvents(message, { chunk: 5, ping: true });
  assert.deepEqual(events.map(e => e.type).slice(0, 3), ['message_start', 'ping', 'content_block_start']);
  assert.equal(events[0].message.stop_reason, null);
  assert.deepEqual(events[0].message.content, []);
  assert.equal(events[0].message.usage.output_tokens, 1);
  assert.deepEqual(events.at(-2), { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null, stop_details: null }, usage: { output_tokens: 30 } });
  assert.equal(events.at(-1).type, 'message_stop');
  const deltas = events.filter(e => e.type === 'content_block_delta' && e.delta.type === 'text_delta').map(e => e.delta.text);
  assert.deepEqual(deltas, ['Hello', ' ther', 'e, wo', 'rld!']);
  assert.ok(events.some(e => e.delta?.type === 'signature_delta'));

  const model = scriptedClient([message, message, message, { events: [errorEvent()] }]);
  const seen = [];
  for await (const e of await model.client.messages.create({ stream: true })) seen.push(e.type);
  assert.equal(seen[0], 'message_start');
  assert.equal(seen.at(-1), 'message_stop');
  const direct = [];
  for await (const e of model.client.messages.stream({ model: 'x' })) direct.push(e.type);
  assert.deepEqual(direct, seen.filter(t => t !== 'ping'), 'messages.stream() iterates directly');
  assert.equal(model.requests[1].stream, true, 'messages.stream() sends stream: true');
  const rebuilt = await model.client.messages.stream({}).finalMessage();
  assert.deepEqual(rebuilt.content, message.content);
  assert.equal(rebuilt.stop_reason, 'tool_use');
  assert.equal(rebuilt.usage.output_tokens, 30);
  await assert.rejects(messageFromEvents(await model.client.messages.stream({})), /Overloaded/);
  await assert.rejects(scriptedClient([{ events: [] }]).client.messages.create({}), /raw event list, but the request did not set stream: true/);
});

test('asStream yields fresh copies on every pass; errorEvent is the API\'s in-stream error', async () => {
  const stream = asStream([{ type: 'ping' }]);
  for await (const e of stream) e.type = 'changed';
  const again = [];
  for await (const e of stream) again.push(e.type);
  assert.deepEqual(again, ['ping']);
  assert.deepEqual(errorEvent(), { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
});

test('apiError gives the SDK\'s own error classes, with status, type, headers and request id', () => {
  const e = apiError(429, { retryAfter: 7 });
  assert.ok(e instanceof Anthropic.RateLimitError);
  assert.ok(e instanceof Anthropic.APIError);
  assert.equal(e.status, 429);
  assert.equal(e.type, 'rate_limit_error');
  assert.equal(e.headers.get('retry-after'), '7');
  assert.match(e.requestID, /^req_scripted_/);
  assert.equal(e.error.request_id, e.requestID);
  assert.ok(apiError(529) instanceof Anthropic.InternalServerError);
  assert.equal(apiError(529).type, 'overloaded_error');
  assert.ok(apiError(500, { shouldRetry: false }).headers.get('x-should-retry') === 'false');
  assert.ok(apiError(400, { message: 'max_tokens: too big' }) instanceof Anthropic.BadRequestError);
  assert.match(apiError(400, { message: 'max_tokens: too big' }).message, /max_tokens: too big/);
  const coded = apiError(429, { errorCode: 'spend_cap_reached', headers: { 'anthropic-ratelimit-requests-remaining': '0' } });
  assert.equal(coded.errorCode, 'spend_cap_reached');
  assert.equal(coded.headers.get('anthropic-ratelimit-requests-remaining'), '0');
  const c = connectionError();
  assert.ok(c instanceof Anthropic.APIConnectionError);
  assert.equal(c.status, undefined);
});

test('apiError uses the SDK the learner\'s code imports: the one above WORK, not the engine\'s own', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sdk-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sdk = join(dir, 'node_modules/@anthropic-ai/sdk');
  await mkdir(sdk, { recursive: true });
  await writeFile(join(sdk, 'package.json'), JSON.stringify({ name: '@anthropic-ai/sdk', exports: { '.': { require: './index.js', default: './index.mjs' } } }));
  await writeFile(join(sdk, 'index.mjs'), 'export class APIError extends Error { static generate(status) { return Object.assign(new APIError("course copy"), { status, copy: "course" }); } }\n');
  await mkdir(join(dir, 'work/03'), { recursive: true });
  const code = `const { apiError } = await import(${JSON.stringify(join(ENGINE, 'lib/claude-script.mjs'))}); const e = apiError(429); console.log(e.copy, e.status);`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, WORK: join(dir, 'work/03'), COURSE_ROOT: dir } });
  assert.equal(stdout.trim(), 'course 429');
});

test('request readers: system text, the last user turn, everything a request says, tool result text', () => {
  const request = {
    system: [{ type: 'text', text: 'You are terse.' }, { type: 'text', text: 'Cite sources.' }],
    messages: [
      { role: 'user', content: 'Find   order 7.' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret' }, toolUse('find', { order: 7 }, 'toolu_1')] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'Order 7: shipped' }] }, { type: 'text', text: 'Thanks!' }] },
    ],
  };
  assert.equal(systemText(request), 'You are terse.\nCite sources.');
  assert.equal(systemOf, systemText);
  assert.equal(systemText({ system: 'plain' }), 'plain');
  assert.equal(systemText({}), '');
  assert.equal(lastUserText(request), 'Thanks!');
  assert.equal(lastUserText({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'prefill' }] }), 'q');
  assert.equal(requestText(request), 'You are terse.\nCite sources.\nFind   order 7.\n{"order":7}\nOrder 7: shipped\nThanks!');
  assert.equal(requestText(request, { squash: true }), 'You are terse. Cite sources. Find order 7. {"order":7} Order 7: shipped Thanks!');
  assert.equal(requestText(request, { system: false, tools: false }), 'Find   order 7.\nThanks!');
  assert.equal(textOf(reply([thinking('x'), text('a'), text('b')])), 'a\nb');
  assert.equal(toolResultText('plain'), 'plain');
  assert.equal(toolResultText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb');
  assert.equal(toolResultText(undefined), '');
  assert.equal(toolResultText({ n: 1 }), '{"n":1}');
});

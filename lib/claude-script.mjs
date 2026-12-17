// A scripted stand-in for Claude: drills that need model behaviour run free, offline and the same
// every time. The learner's code gets a client shaped like the Anthropic SDK's
// (client.messages.create), the script decides what "Claude" answers, and the checker grades the
// requests the code sent and what it did with the replies.
//
//   import { scriptedClient, reply, toolUse, endTurn, apiError } from 'course-forge-engine/claude-script';
//   const model = scriptedClient([
//     reply([toolUse('get_order', { id: 'ORD-1' })]),     // stop_reason tool_use
//     (request, i) => apiError(529),                       // a function step decides per request
//     endTurn('Done.'),
//   ]);
//   await mod.run(model.client);
//   model.requests;        // a deep copy of every request, as it was sent
//
// Shapes follow the Messages API (https://platform.claude.com/docs/en/api/messages), streaming
// (https://platform.claude.com/docs/en/build-with-claude/streaming), refusals
// (https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback) and errors
// (https://platform.claude.com/docs/en/api/errors), checked 2026-12-17. Ids are counters, so runs
// are deterministic. Nothing here needs WORK or COURSE_ROOT.
import { access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

let counter = 0;
const nextId = prefix => `${prefix}_scripted_${String(++counter).padStart(3, '0')}`;

// ── Response pieces ─────────────────────────────────────────────────────────────────────────────

/** A text content block. */
export const text = value => ({ type: 'text', text: value });
/** A tool_use content block; the id is generated unless given. */
export const toolUse = (name, input = {}, id = nextId('toolu')) => ({ type: 'tool_use', id, name, input });
/** A thinking content block (summarized thinking, with a placeholder signature). */
export const thinking = (value, signature = 'scripted-signature') => ({ type: 'thinking', thinking: value, signature });

/**
 * A usage block with the API's field names. input_tokens counts only the uncached input; cache
 * reads and writes are separate fields. cacheWrite1h (1-hour cache writes) adds the
 * usage.cache_creation split by lifetime; serviceTier sets usage.service_tier ("batch", say).
 */
export const usage = ({ input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cacheWrite1h, serviceTier } = {}) => {
  const u = { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite + (cacheWrite1h ?? 0) };
  if (cacheWrite1h !== undefined) u.cache_creation = { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: cacheWrite1h };
  if (serviceTier !== undefined) u.service_tier = serviceTier;
  return u;
};

/**
 * An assistant message as the Messages API returns it. stopReason defaults to tool_use when the
 * content has a tool_use block, else end_turn; others are max_tokens, stop_sequence, pause_turn,
 * refusal and model_context_window_exceeded. opts: { model (default claude-haiku-5-5), usage
 * (default 100 input and 20 output tokens; 0 output when content is empty), stopDetails (refusal
 * only: stop_details is null for every other stop reason), id }. A string opts is the model.
 */
export const reply = (content, stopReason, opts = {}) => {
  const o = typeof opts === 'string' ? { model: opts } : (opts ?? {});
  const stop = stopReason ?? (content.some(b => b?.type === 'tool_use') ? 'tool_use' : 'end_turn');
  return {
    id: o.id ?? nextId('msg'),
    type: 'message',
    role: 'assistant',
    model: o.model ?? 'claude-haiku-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    stop_details: stop === 'refusal' ? (o.stopDetails ?? { type: 'refusal', category: null, explanation: null }) : null,
    usage: o.usage ?? usage({ input: 100, output: content.length ? 20 : 0 }),
  };
};

/** A final answer: one text block, stop_reason end_turn. opts as for reply(). */
export const endTurn = (value, opts) => reply([text(value)], 'end_turn', opts);

/**
 * A refusal: HTTP 200, stop_reason "refusal", stop_details { type: 'refusal', category,
 * explanation } (both may be null). Content is empty unless `partial` blocks are given: a refusal
 * can arrive mid-stream, after partial output the caller must discard.
 */
export const refusal = (category = null, { partial = [], explanation = null, ...opts } = {}) =>
  reply(partial, 'refusal', { ...opts, stopDetails: { type: 'refusal', category, explanation } });

// ── The scripted client ─────────────────────────────────────────────────────────────────────────

/** Where a value holds a function (a path like request.tools[0].run), or null. Functions can't be sent to an API. */
export const functionPath = (value, at = 'request', seen = new Set()) => {
  if (typeof value === 'function') return at;
  if (!value || typeof value !== 'object' || seen.has(value)) return null;
  seen.add(value);
  for (const [k, v] of Object.entries(value)) {
    const found = functionPath(v, Array.isArray(value) ? `${at}[${k}]` : `${at}.${k}`, seen);
    if (found) return found;
  }
  return null;
};

/**
 * A client whose messages.create(params, options) answers from `script`: an array of steps, or one
 * function for every call. A step is
 *   - a reply (reply(), endTurn(), refusal()): returned as a deep copy;
 *   - an Error: the call throws it (apiError() and connectionError() give the SDK's own errors);
 *   - a function (request, index, ...rest) => step, possibly async: decides per request (`rest` is
 *     what the code passed after params, such as request options);
 *   - { events: [...] }: a raw stream event list, for a request with stream: true.
 * With params.stream true the call returns an async iterable of stream events (streamEvents() of
 * the reply), as the SDK does. messages.stream(params) sends the same request with stream: true and
 * returns a stream you can iterate with for await, await (giving the event iterable), or ask for
 * finalMessage().
 *
 * Every request is recorded as a deep copy taken when it was sent, so later changes to the
 * learner's messages array can't rewrite history. A request that holds a function (a tool's run,
 * say) can't go to an API: with onFunction 'strip' (the default) its path goes in `functions` and
 * the request is recorded and answered without it, so one mistake fails one check, not all; with
 * 'throw' the call throws a TypeError naming the path, as a real client's serializer would refuse.
 *
 * Returns { client, requests, functions, exhausted }. `exhausted` counts calls made after the
 * script ran out; each of those throws, so a loop that won't stop is caught rather than hanging.
 */
export const scriptedClient = (script, { onFunction = 'strip', stream: streamOptions = {} } = {}) => {
  const requests = [];
  const functions = [];
  const state = { client: null, requests, functions, exhausted: 0 };
  const create = async (params, ...rest) => {
    const where = functionPath(params);
    if (where) {
      functions.push(where);
      if (onFunction === 'throw') throw new TypeError(`${where} is a function, and a request can't carry functions: send only JSON data (the tool definitions without run)`);
    }
    const request = where ? JSON.parse(JSON.stringify(params ?? {})) : structuredClone(params ?? {});
    const index = requests.length;
    requests.push(request);
    let step = typeof script === 'function' ? script : script[index];
    if (step === undefined) {
      state.exhausted++;
      throw new Error(`the scripted model has no reply for request ${index + 1}: the script ended after ${script.length}`);
    }
    if (typeof step === 'function') step = await step(request, index, ...rest);
    if (step instanceof Error) throw step;
    if (request.stream) return asStream(step?.events ?? streamEvents(step, streamOptions));
    if (step?.events) throw new Error(`step ${index + 1} is a raw event list, but the request did not set stream: true`);
    return structuredClone(step);
  };
  const stream = (params, ...rest) => {
    const started = create({ ...params, stream: true }, ...rest);
    started.catch(() => {}); // the caller sees the error when it iterates or awaits
    return {
      async *[Symbol.asyncIterator]() {
        yield* await started;
      },
      then: (resolveStream, reject) => started.then(resolveStream, reject),
      finalMessage: async () => messageFromEvents(await started),
    };
  };
  state.client = { messages: { create, stream } };
  return state;
};

/** The tool_result blocks of a request's last message (the user turn that answers tool calls). */
export const lastToolResults = request => {
  const last = request?.messages?.at(-1);
  if (last?.role !== 'user' || !Array.isArray(last.content)) return [];
  return last.content.filter(b => b?.type === 'tool_result');
};

// ── Reading requests ────────────────────────────────────────────────────────────────────────────

/** The text of content: a string, or its text blocks joined with newlines (other blocks skipped). */
export const blocksText = content =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter(b => b?.type === 'text').map(b => b.text ?? '').join('\n') : '';

/** The text of a tool_result's content: a string, or its text blocks joined; other values as JSON. */
export const toolResultText = content => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(b => b?.type === 'text').map(b => b.text).join('\n');
  return content === undefined ? '' : JSON.stringify(content);
};

/** The text of a request's top-level system prompt: a string, or its text blocks joined. */
export const systemText = request => blocksText(request?.system ?? '');
/** The same as systemText(). */
export const systemOf = systemText;

/** The text blocks of a response, joined: thinking and other blocks are skipped. */
export const textOf = response => blocksText(response?.content ?? []);

/** The text of a request's last user turn (a prefilled assistant turn after it is skipped). */
export const lastUserText = request => {
  const messages = Array.isArray(request?.messages) ? request.messages : [];
  const last = messages.findLast(m => m?.role === 'user');
  return last ? blocksText(last.content) : '';
};

/**
 * Everything a request says, as one string, for "does the prompt mention X" checks: the system
 * prompt, then every message's text blocks, tool_use inputs (as JSON) and tool_result content, in
 * order, joined with newlines. opts: { system: false } leaves the system prompt out, { tools: false }
 * leaves tool_use and tool_result blocks out, { squash: true } collapses all whitespace to single
 * spaces.
 */
export const requestText = (request, { system = true, tools = true, squash = false } = {}) => {
  const out = [];
  const add = value => {
    if (value == null) return;
    if (typeof value === 'string') return out.push(value);
    if (Array.isArray(value)) return value.forEach(add);
    if (value.type === 'text') return out.push(value.text ?? '');
    if (!tools) return;
    if (value.type === 'tool_use') return out.push(JSON.stringify(value.input ?? {}));
    if (value.type === 'tool_result') return add(value.content);
  };
  if (system) add(request?.system);
  for (const m of request?.messages ?? []) add(m?.content);
  const all = out.join('\n');
  return squash ? all.replace(/\s+/g, ' ').trim() : all;
};

// ── Streams ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The stream events the API sends for `message` (a reply()), in order: message_start, then per
 * content block content_block_start, its deltas (text_delta; input_json_delta in pieces;
 * thinking_delta then signature_delta) and content_block_stop, then message_delta (stop_reason,
 * stop_details, cumulative usage) and message_stop. Options: { chunk: characters per delta
 * (default 12), ping: true adds a ping after message_start, extra: [events] inserted before
 * message_delta (an unknown event type, say) }.
 */
export const streamEvents = (message, { chunk = 12, ping = false, extra = [] } = {}) => {
  const pieces = s => {
    const out = [];
    for (let i = 0; i < s.length; i += chunk) out.push(s.slice(i, i + chunk));
    return out.length ? out : [''];
  };
  const { content = [], stop_reason, stop_sequence = null, stop_details, usage: u = {} } = message;
  const start = { ...message, content: [], stop_reason: null, stop_sequence: null, usage: { ...u, output_tokens: 1 } };
  if ('stop_details' in message) start.stop_details = null;
  const events = [{ type: 'message_start', message: start }];
  if (ping) events.push({ type: 'ping' });
  content.forEach((block, index) => {
    if (block.type === 'text') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const p of pieces(block.text)) events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } });
    } else if (block.type === 'tool_use') {
      events.push({ type: 'content_block_start', index, content_block: { ...block, input: {} } });
      for (const p of pieces(JSON.stringify(block.input ?? {}))) events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } });
    } else if (block.type === 'thinking') {
      events.push({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      for (const p of pieces(block.thinking)) events.push({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: p } });
      events.push({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } });
    } else {
      events.push({ type: 'content_block_start', index, content_block: block });
    }
    events.push({ type: 'content_block_stop', index });
  });
  events.push(...extra);
  const delta = { stop_reason, stop_sequence };
  if (stop_details !== undefined) delta.stop_details = stop_details;
  events.push({ type: 'message_delta', delta, usage: { output_tokens: u.output_tokens ?? 0 } });
  events.push({ type: 'message_stop' });
  return events;
};

/** An error event as the API sends it inside a stream (the HTTP status was already 200). */
export const errorEvent = (type = 'overloaded_error', message = 'Overloaded') => ({ type: 'error', error: { type, message } });

/** An async iterable over `events` (deep copies, fresh on every iteration), like the SDK's stream from create({ stream: true }). */
export const asStream = events => ({
  async *[Symbol.asyncIterator]() {
    for (const event of events) yield structuredClone(event);
  },
});

/** Rebuilds the message a stream of events carries (what the SDK's finalMessage() resolves); throws on an error event. */
export const messageFromEvents = async events => {
  let message = null;
  const partial = new Map();
  for await (const event of events) {
    if (event.type === 'error') throw Object.assign(new Error(event.error?.message ?? 'stream error'), { type: event.error?.type, error: event });
    if (event.type === 'message_start') message = structuredClone(event.message);
    else if (event.type === 'content_block_start') message.content[event.index] = structuredClone(event.content_block);
    else if (event.type === 'content_block_delta') {
      const block = message.content[event.index];
      const d = event.delta;
      if (d.type === 'text_delta') block.text += d.text;
      else if (d.type === 'input_json_delta') partial.set(event.index, (partial.get(event.index) ?? '') + d.partial_json);
      else if (d.type === 'thinking_delta') block.thinking += d.thinking;
      else if (d.type === 'signature_delta') block.signature = d.signature;
    } else if (event.type === 'content_block_stop' && partial.has(event.index)) {
      message.content[event.index].input = JSON.parse(partial.get(event.index) || '{}');
    } else if (event.type === 'message_delta') {
      Object.assign(message, event.delta);
      message.usage = { ...message.usage, ...event.usage };
    }
  }
  if (!message) throw new Error('the stream ended before message_start');
  return message;
};

// ── API errors, as the SDK throws them ──────────────────────────────────────────────────────────

/** Error type by HTTP status, from https://platform.claude.com/docs/en/api/errors (checked 2026-12-17). */
export const ERROR_TYPES = {
  400: 'invalid_request_error', 401: 'authentication_error', 402: 'billing_error', 403: 'permission_error',
  404: 'not_found_error', 409: 'conflict_error', 413: 'request_too_large', 429: 'rate_limit_error',
  500: 'api_error', 504: 'timeout_error', 529: 'overloaded_error',
};

// The SDK's error classes, loaded from the copy the learner's code imports: the first
// node_modules/@anthropic-ai/sdk above WORK, then COURSE_ROOT, then the current directory, then
// the engine's own. With the engine linked into a course (forge dev), Node resolves the engine's
// own import from the engine checkout, whose classes would fail the learner's `instanceof`.
const findSdk = async () => {
  const roots = [process.env.WORK, process.env.COURSE_ROOT, process.cwd()].filter(Boolean);
  for (const root of roots) {
    for (let dir = resolve(root); ; dir = dirname(dir)) {
      const pkgDir = join(dir, 'node_modules', '@anthropic-ai', 'sdk');
      const pkg = await readFile(join(pkgDir, 'package.json'), 'utf8').then(JSON.parse, () => null);
      if (pkg) {
        const entry = esmEntry(pkg);
        if (entry && (await access(join(pkgDir, entry)).then(() => true, () => false))) {
          const mod = await import(pathToFileURL(join(pkgDir, entry)).href).catch(() => null);
          if (mod?.APIError?.generate) return mod;
        }
        break;
      }
      if (dirname(dir) === dir) break;
    }
  }
  return import('@anthropic-ai/sdk').catch(() => null);
};
const esmEntry = pkg => {
  const pick = target => {
    if (typeof target === 'string') return target;
    if (Array.isArray(target)) return target.map(pick).find(Boolean);
    if (target && typeof target === 'object') {
      for (const [key, value] of Object.entries(target)) if (['node', 'import', 'default'].includes(key)) {
        const found = pick(value);
        if (found) return found;
      }
    }
    return null;
  };
  const exp = pkg.exports;
  const root = exp && typeof exp === 'object' && !Array.isArray(exp) && Object.keys(exp).some(k => k.startsWith('.')) ? exp['.'] : exp;
  return pick(root) ?? pkg.module ?? pkg.main ?? 'index.js';
};
const sdk = await findSdk();
/** The SDK module apiError() builds its errors with (null when the SDK isn't installed anywhere). */
export const anthropicSdk = sdk;

/**
 * An error as @anthropic-ai/sdk throws it for an HTTP error: the SDK's own class (RateLimitError
 * for 429, OverloadedError for 529, InternalServerError for other 5xx, ...), so the learner's
 * `instanceof Anthropic.RateLimitError` works, with .status, .type, .error (the body: { type:
 * 'error', error: { type, message }, request_id }), .errorCode, .headers (a Headers: request-id,
 * content-type, and retry-after or x-should-retry when given) and .requestID.
 * Without the SDK installed it is a plain Error with the same fields.
 *
 * opts: { type (default by status), message, retryAfter (seconds), shouldRetry (boolean),
 * requestId, errorCode (error.details.error_code), headers (more headers) }
 *
 *   apiError(429, { retryAfter: 2 })   apiError(529)   apiError(400, { message: 'max_tokens: ...' })
 */
export const apiError = (status, { type = ERROR_TYPES[status] ?? 'api_error', message = `scripted ${status} ${type}`, retryAfter, shouldRetry, requestId = nextId('req'), errorCode, headers = {} } = {}) => {
  const h = new Headers({ 'request-id': requestId, 'content-type': 'application/json', ...headers });
  if (retryAfter !== undefined) h.set('retry-after', String(retryAfter));
  if (shouldRetry !== undefined) h.set('x-should-retry', String(shouldRetry));
  const body = { type: 'error', error: { type, message, ...(errorCode ? { details: { error_code: errorCode } } : {}) }, request_id: requestId };
  if (sdk?.APIError?.generate) return sdk.APIError.generate(status, body, undefined, h);
  const e = new Error(`${status} ${message} (${errorCode ? `error_code: ${errorCode}, ` : ''}request_id: ${requestId}, type: ${type})`);
  return Object.assign(e, { status, type, error: body, errorCode, headers: h, requestID: requestId });
};

/** A network failure before any HTTP status: the SDK's APIConnectionError (.status is undefined). */
export const connectionError = (message = 'Connection error.') => {
  if (sdk?.APIError?.generate) return sdk.APIError.generate(undefined, new Error(message), message, undefined);
  return Object.assign(new Error(message), { name: 'APIConnectionError', status: undefined, headers: undefined });
};

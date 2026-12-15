// A spend-guarded Claude client for claude-api drills. The learner's code receives `client` and
// calls client.messages.create(params) exactly as with the SDK; the checker reads `calls` to grade
// the requests as well as the replies.
//
// Modes (CLAUDE_MODE, set by the harness):
//   live    the real API (bin/course check). Needs credentials; costs money; capped.
//   record  the real API, and each request/reply is saved to drills/fixtures/NN/replay/
//           (selftest --live-claude, for the reference solution only).
//   replay  saved replies only (selftest and CI): free, and a request without a recording fails.
//
// Spending: before each live call the cost is estimated from the request size and max_tokens; a
// call that would take this check past claude.max_usd_per_check, or this month past
// claude.max_usd_per_month (course.yaml), is refused before it is sent. Actual cost, from the
// reply's usage, goes to ~/.course-forge/<slug>/spend.tsv (COURSE_SPEND).
import { createHash } from 'node:crypto';
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadCourse } from './course.mjs';

/** USD per million tokens [input, output]; the models a drill may use. Cache reads bill as input here (an overestimate). */
export const PRICES = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};

export class SpendCapError extends Error {}
export class ReplayMiss extends Error {}

/** Sorted-key JSON, so the same request always has the same replay key. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const replayKey = params => createHash('sha256').update(canonical(params)).digest('hex').slice(0, 24);

/** A deliberately high estimate: about 3 characters per input token, and all of max_tokens. */
export function estimateUsd(params) {
  const price = PRICES[params?.model];
  if (!price) return null;
  const input = Math.ceil(canonical({ ...params, max_tokens: undefined }).length / 3);
  const output = Number.isFinite(params.max_tokens) ? params.max_tokens : 4096;
  return (input * price[0] + output * price[1]) / 1e6;
}

export function usageUsd(model, usage = {}) {
  const price = PRICES[model];
  if (!price) return 0;
  const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) * 1.25 + (usage.cache_read_input_tokens ?? 0);
  return (input * price[0] + (usage.output_tokens ?? 0) * price[1]) / 1e6;
}

async function monthSpent(ledger, now) {
  const month = now.toISOString().slice(0, 7);
  const text = await readFile(ledger, 'utf8').catch(() => '');
  return text.split('\n').reduce((sum, line) => {
    const [ts, , , usd] = line.split('\t');
    return ts?.startsWith(month) ? sum + Number(usd || 0) : sum;
  }, 0);
}

/**
 * The guarded client. `live` is an async (params) => reply, used in live and record modes.
 * Returns {client, calls, spent()}: calls holds {request, reply?, error?, usd} for every attempt.
 */
export function createClaude({ mode = 'live', drill = '', replayDir, live, caps = {}, ledger, now = () => new Date() }) {
  if (!['live', 'record', 'replay'].includes(mode)) throw new Error(`CLAUDE_MODE ${mode}: live, record or replay`);
  const calls = [];
  let spent = 0;
  const create = async params => {
    const call = { request: structuredClone(params ?? {}), usd: 0 };
    calls.push(call);
    try {
      if (!PRICES[params?.model])
        throw new Error(`model ${JSON.stringify(params?.model)} is not one a drill may use: ${Object.keys(PRICES).join(', ')}`);
      const file = replayDir && join(replayDir, `${replayKey(params)}.json`);
      if (mode === 'replay') {
        const saved = file && (await readFile(file, 'utf8').catch(() => null));
        if (!saved) throw new ReplayMiss(`no recorded reply for this request (${replayKey(params)}): record with bin/course selftest ${drill} --live-claude`);
        call.reply = JSON.parse(saved).reply;
        return call.reply;
      }
      const estimate = estimateUsd(params);
      if (caps.perCheck !== undefined && spent + estimate > caps.perCheck)
        throw new SpendCapError(`this call could cost up to $${estimate.toFixed(4)}, which would take this check past its $${caps.perCheck} cap (spent $${spent.toFixed(4)}): lower max_tokens or send less`);
      if (caps.perMonth !== undefined && ledger && (await monthSpent(ledger, now())) + estimate > caps.perMonth)
        throw new SpendCapError(`this month's Claude API spending would pass the course cap of $${caps.perMonth} (claude.max_usd_per_month in course.yaml)`);
      const reply = await live(params);
      call.reply = reply;
      call.usd = usageUsd(params.model, reply?.usage);
      spent += call.usd;
      if (ledger) {
        await mkdir(dirname(ledger), { recursive: true });
        await appendFile(ledger, [now().toISOString(), drill, params.model, call.usd.toFixed(6)].join('\t') + '\n');
      }
      if (mode === 'record' && file) {
        await mkdir(replayDir, { recursive: true });
        await writeFile(file, JSON.stringify({ request: params, reply }, null, 2) + '\n');
      }
      return reply;
    } catch (e) {
      call.error = e;
      throw e;
    }
  };
  return { client: { messages: { create } }, calls, spent: () => spent, mode };
}

const exists = path => access(path).then(() => true, () => false);

/** True when the SDK can find credentials: an API key or token, or an `ant auth login` profile. */
export async function hasCredentials(env = process.env) {
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_PROFILE || env.ANTHROPIC_IDENTITY_TOKEN_FILE) return true;
  const config = env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return exists(join(config, 'anthropic'));
}

/**
 * For a checker: the guarded client for this drill, set up from the environment the harness gives
 * (COURSE_ROOT, DRILL, CLAUDE_MODE). Resolves null, after printing one SKIP line, when a live run
 * has no credentials or no SDK.
 */
export async function claudeForCheck({ what = 'runs on Claude' } = {}) {
  const root = process.env.COURSE_ROOT;
  const drill = process.env.DRILL ?? '';
  const mode = process.env.CLAUDE_MODE || 'live';
  const course = await loadCourse(root);
  const settings = course.claude ?? {};
  const replayDir = join(root, 'drills', 'fixtures', drill, 'replay');
  const ledger = process.env.COURSE_SPEND || join(homedir(), '.course-forge', course.slug, 'spend.tsv');
  const caps = { perCheck: settings.max_usd_per_check ?? 0.05, perMonth: settings.max_usd_per_month ?? 5 };
  let live = null;
  if (mode !== 'replay') {
    // assert.mjs only loads inside a checker (it needs WORK and COURSE_ROOT).
    const { skip } = await import('./assert.mjs');
    const skipLine = why => {
      skip(`${what}: ${why}`);
      return null;
    };
    if (!(await hasCredentials())) return skipLine('needs Claude API credentials (ant auth login, or export ANTHROPIC_API_KEY)');
    let Anthropic;
    try {
      ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
    } catch {
      return skipLine('needs the engine packages (npm --prefix engine ci)');
    }
    const sdk = new Anthropic();
    live = params => sdk.messages.create(params);
  }
  return createClaude({ mode, drill, replayDir, live, caps, ledger });
}

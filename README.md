# course-forge engine

The study app, drill harness and course CLI that every course-forge study course runs on. Courses
install it from this repo by version tag; the forge (`~/Playground/studying`: the course-forge
skill, the course template and `bin/forge`) makes and updates the courses.

![The study app's course page for the demo course: today's plan with four questions to review, a lesson and a drill, practice standing by exam domain, and the course line with one of four core tasks passed](docs/screenshot.png)

![A practice question after a wrong answer: the right option and the chosen one are marked, every option says why, and the bar at the bottom holds the verdict and the next question](docs/screenshot-practice.png)

## How a course uses it

A course's `package.json` pins a tag:

```json
{ "dependencies": { "course-forge-engine": "git+https://github.com/theted/course-forge-engine.git#v0.4.0" } }
```

`npm ci` in the course installs it (this repo is public, so no credentials are needed). Then:
- `bin/course` runs `node_modules/course-forge-engine/cli.mjs`;
- JavaScript checkers import `course-forge-engine/assert` (and `course-forge-engine/claude` for
  claude-api drills), plus the [drill helpers](#drill-helpers) they need; bash checkers get
  `$COURSE_LIB/check.sh` from the harness;
- `package-lock.json` pins the exact commit, so every machine and CI run the same engine.

## Hands-on courses and labs

A course for a hands-on exam (EX188) leaves `exam.questions` out: it has drills mocks only. Its
`host` drills change the machine they run on, so the course can name a lab in `course.yaml`:

```yaml
environments: [host, lab, rhel]   # where a pass is earned, weakest first
lab:
  run: ci/lab.sh exec             # runs a bash script from stdin in the lab's copy of the course
  env: lab                        # what a pass earned there counts as
  detect: drills/where.sh         # prints this machine's environment
  reboot: ci/lab.sh reboot        # used by selftest --host
```

On the weakest environment, `bin/course check|setup NN` for a host drill pipe the work to the lab
and record the result here. `COURSE_LOCAL=1` keeps it on this machine. `bin/course selftest --host`
resets the machine (`drills/fixtures/reset.sh`), runs every host drill in order (the fresh state
fails, the solution passes, mutants fail), then reboots the lab and re-checks the drills with
`persist: true`. `bin/course reset all --yes` runs the reset script; `bin/course progress import
FILE` merges records written elsewhere (`-` reads stdin).

When a host drill runs on this machine anyway (`COURSE_LOCAL=1`), the harness sets `COURSE_LAB` to
the lab's `env`, and `check.sh`'s `requires_cmd`, `requires_linux [NN]` and `requires_systemd [NN]`
end their SKIP line with how to use the lab: `needs Linux. Run bin/course check 04 without
COURSE_LOCAL=1, so it runs in the lab`. A course no longer needs its own copies for that hint.

## Drill helpers

Since 0.5.0 the helpers that the Claude courses' drills had each grown in `drills/lib-course.mjs`
live here, one module per job, each with its own export and tests in `test/`. Modules marked
*checker* print check lines, so they need the harness environment (`WORK`, `COURSE_ROOT`) and load
`course-forge-engine/assert` when first called; everything else works anywhere, including fixture
generators run from `setup.sh` and scripts the learner runs.

`schemaErrors()` in `course-forge-engine/assert` validates `format` too (`date`, `date-time`,
`email`, `uuid`, `duration`, ... through ajv-formats), and an unknown format no longer prints a
warning into checker output.

### `course-forge-engine/util`: numbers, text, statistics, files

Pure helpers; nothing here imports `assert` or reads the environment at import time.

| Function | Does |
| - | - |
| `seeded(seed = 1)` | a deterministic `() => number` in [0, 1) (mulberry32), the same sequence as the courses' copies |
| `fakeClock(start)` | `{ now(), sleep(ms), advance(ms), sleeps }`: time that moves only when the code under test sleeps |
| `within(ms, promise, what)` | the promise's value, or a rejection naming `what` when it hangs |
| `percentile(values, p)` / `nearestRank` | nearest-rank percentile (does not sort the input in place) |
| `weightedPercentile(rows, p)` | percentile of `[value, weight]` rows |
| `approx(a, b, { rel, abs })` | equal within 0.5 % (default) |
| `confusion(rows, { actual, predicted })`, `kappa(rows, { a, b })` | confusion counts; Cohen's kappa `{ kappa, observed, expected }` |
| `show(value, max)`, `sentences(text)`, `estimateTokens(value)` | a short printable value, sentence count, a rough token count (chars / 4) |
| `frontmatter(text)` | `{ meta, body, error }`; never throws on broken YAML |
| `readJsonl(path, { base })` | the parsed lines of a JSONL file (relative to `WORK`, else the cwd) |
| `parseYaml`, `stringifyYaml` | the `yaml` package's `parse` and `stringify` |

```js
import { seeded, percentile, approx } from 'course-forge-engine/util';
const rand = seeded(42);
const latencies = Array.from({ length: 100 }, () => 100 + rand() * 900);
if (!approx(percentile(latencies, 95), reported.p95)) throw fail(`p95 is ${percentile(latencies, 95)}`);
```

### `course-forge-engine/pricing`: Claude API prices

One table for the engine's spend caps and for drills that price usage, checked on 2026-12-17
against [the pricing page](https://platform.claude.com/docs/en/about-claude/pricing)
(`PRICES_VERIFIED`, `PRICING_SOURCE`).

| Export | Is |
| - | - |
| `MODELS` | per model id: `input`, `output` (USD per million tokens), `cacheRead` (multiplier, 0.1), `minCache` (512), `tier`; Haiku 5.5 also has `longPrompt: { above: 100000, input, output }` |
| `CACHE_WRITE`, `BATCH_DISCOUNT` | cache-write multipliers `{ '5m': 1.25, '1h': 2 }`; 0.5 for the Batches API (stacks with caching) |
| `promptTokens(usage)`, `priceTier(model, prompt)` | input + cache writes + cache reads; the `{ input, output }` price that applies to that prompt |
| `costParts(model, usage, { batch })` | `{ inputUsd, cacheWriteUsd, cacheReadUsd, outputUsd, costUsd }`; `batch` defaults to `usage.service_tier === 'batch'` |
| `costUsd(model, usage, { batch, requests })` | what one response cost (or `requests` summed responses: the long-prompt tier then goes by the prompt per request); throws for a model with no price |

```js
import { costUsd } from 'course-forge-engine/pricing';
costUsd('claude-sonnet-5-6', { input_tokens: 2000, output_tokens: 500, cache_read_input_tokens: 50000 });
```

`course-forge-engine/claude` reads its prices from here; `usageUsd()` now counts cache writes,
cache reads, batch and Haiku's long-prompt price.

### `course-forge-engine/run`: running the learner's code

| Function | Does |
| - | - |
| `loadModule(name, names)` *checker* | imports `name.ts`, `.mts`, `.mjs` or `.js` from WORK and checks it exports `names`: one PASS/FAIL line, the module or undefined |
| `workFile(name)`, `freshImport(name)`, `EXTENSIONS` | the learner's file for a module name; a re-import that skips the module cache |
| `runGroup(cmd, args, { cwd, env, timeout, input, replaceEnv })` | `{ code, stdout, stderr, timedOut }`; kills the whole process group on timeout |
| `callInNewProcess(file, fn, args, opts)`, `mapInNewProcess(file, fn, argsList, opts)` | call an export in a fresh Node process (cwd WORK) and resolve its result through JSON (throws with its error or on timeout), so module state, a hang or `process.exit` stay out of the checker |
| `standIn(dir, name, source)` | write an executable Node stand-in for a command the learner's script calls (put `dir` first on `PATH`) |
| `freePort()`, `waitForPort(port, ms)` | a free localhost port; wait until something listens |

```js
import { loadModule, workFile, callInNewProcess } from 'course-forge-engine/run';
const mod = await loadModule('retry', ['withRetry']);
if (!mod) process.exit(0);
const delays = await callInNewProcess(await workFile('retry'), 'backoffDelays', [5], { timeout: 5000 });
```

### `course-forge-engine/claude-script`: a scripted Claude

A stand-in for `client.messages` so a checker can drive the learner's agent loop offline, free and
the same every time. Shapes follow the Messages API, streaming, refusal and error docs.

| Function | Does |
| - | - |
| `text`, `toolUse(name, input, id)`, `thinking(text, signature)` | content blocks |
| `usage({ input, output, cacheRead, cacheWrite, cacheWrite1h, serviceTier })` | a usage object |
| `reply(content, stopReason, { model, usage, stopDetails, id })`, `endTurn(text)`, `refusal(category, { partial, explanation })` | whole responses (`stop_reason` defaults from the content) |
| `scriptedClient(script, { onFunction, stream })` | `{ client, requests, functions, exhausted }`: each step is a response, an Error to throw, or `(request, i) => step`; `client.messages.create` (with `stream: true`) and `client.messages.stream()` both work |
| `streamEvents(message, { chunk, ping, extra })`, `errorEvent`, `asStream`, `messageFromEvents` | SSE event sequences and back |
| `apiError(status, { type, retryAfter, shouldRetry, requestId })`, `connectionError()` | the course's own `@anthropic-ai/sdk` error classes (found from WORK or COURSE_ROOT, so the learner's `instanceof` works), else plain Errors with the same fields |
| `systemText`/`systemOf`, `requestText`, `lastUserText`, `lastToolResults`, `toolResultText`, `blocksText`, `textOf`, `functionPath` | read what the learner sent |

```js
import { scriptedClient, reply, toolUse, endTurn, apiError, lastToolResults } from 'course-forge-engine/claude-script';
const model = scriptedClient([
  reply([toolUse('get_order', { id: 'ORD-1' })]),
  apiError(529),
  endTurn('Shipped on Monday.'),
]);
await mod.answer(model.client, 'Where is ORD-1?');
lastToolResults(model.requests.at(-1));   // the tool_result blocks the code sent back
```

### `course-forge-engine/tool-schema`: tools, schemas and MCP

| Function | Does |
| - | - |
| `loadTools(file, names, desc)` *checker* | one check: `file` in WORK is a JSON array holding exactly the tools `names`; resolves `{ name: tool }` or undefined |
| `objectSchema(name, tool)` *checker* | checks `input_schema` is a valid object schema; returns it |
| `schemaCases(label, schema)` *checker* | `{ accepts(input, why), rejects(input, why) }`, one check line each, titled `<label> accepts {city:"Oslo"} (<why>)` |
| `strictProblems(schema)` | why strict tool use / structured outputs would refuse a schema: unsupported keywords and formats, complex enums, external or recursive `$ref`, `allOf` limits, unsupported regex; also counts optional and union-typed parameters |
| `strictRequestProblems(request)` | the same across a request's strict tools and `output_config.format`, plus the limits for `request.model`: `STRICT_LIMITS` for Claude 5.5 and earlier or no model (20 strict tools, 24 optional, 16 union-typed parameters), `STRICT_LIMITS_LATER` for later ones (256 strict tools) |
| `startServer(base, { timeout })` *checker* | starts the learner's MCP server over stdio (SKIP without `@modelcontextprotocol/sdk`) |
| `resultText(result)`, `resultData(result)` | an MCP tool result's text; its structured content or parsed JSON |

```js
import { strictProblems } from 'course-forge-engine/tool-schema';
const { problems, optional } = strictProblems(tool.input_schema);
if (problems.length) throw fail(problems.join('; '));
```

### `course-forge-engine/claude-code`: Claude Code's rules as code

Permission rules, settings layers, rule-file `paths`, hook matchers and `if` filters, and what a
PreToolUse hook's exit code and JSON decide, written from the
[permissions](https://code.claude.com/docs/en/permissions),
[settings](https://code.claude.com/docs/en/settings), [hooks](https://code.claude.com/docs/en/hooks),
[memory](https://code.claude.com/docs/en/memory) and
[Agent SDK hooks](https://code.claude.com/docs/en/agent-sdk/hooks) docs (checked 2026-12-17).

| Function | Does |
| - | - |
| `decide(call, layers, { cwd, projectDir, home })` | `{ decision, rule, file, source, why }` for one tool call against every settings layer: deny, then ask, then allow; compound commands, wrappers, read-only commands, `!` negations |
| `ruleMatches(rule, call, { kind })`, `findRule(rules, call, { kind })` | one rule; the first matching rule of a list |
| `parseRule`, `toolList`, `bashSpecMatches`, `parseCommand`/`subcommands`, `stripWrappers`, `readOnlyCommand`, `hasExpansion` | the pieces: `Tool(spec)`, `*` wildcards, splitting on `&&`, `;`, `|`, ..., `timeout`/`nice`/`env VAR=` stripping |
| `pathMatch(spec, file, ctx)`, `filePatternMatches` | Read/Edit path rules: `//`, `~/`, `/` and relative anchors, `**`, `dir/` rules |
| `effective(layers, key)`, `SETTINGS_PRECEDENCE` | a setting's value from the highest-precedence layer |
| `expandBraces`, `globRegExp`, `expandPaths`, `pathsMatch`, `ruleGlobMatches`, `pathsList`, `ruleScope(text)` | `.claude/rules/*.md` `paths:` globs, brace limits, frontmatter |
| `MODEL_ALIASES`, `PINNED_MODELS`, `modelKind(id)` | model setting values |
| `matcherMatches`, `MATCHER_FIELD`, `IF_EVENTS`, `ifMatches`, `hookHandlers(settings, event, input)` | which hook handlers fire for an event |
| `runHandler`, `preToolUseOutcome(result, { onFailure })`, `hookOutcome`, `simulatePreToolUse(settings, call, { projectDir })` | run the learner's hook commands and read the outcome: exit 2, JSON `permissionDecision`, timeouts, `onFailure` |
| `runSdkHooks`, `sdkPreToolUse`, `sdkStop` | the same for Agent SDK callback hooks |

```js
import { decide, simulatePreToolUse } from 'course-forge-engine/claude-code';
const layers = [{ source: 'project', file: '.claude/settings.json', settings: await readJson('.claude/settings.json') }];
decide({ tool: 'Bash', command: 'npm test && git push --force' }, layers);   // { decision: 'deny', rule: 'Bash(git push --force*)', ... }
const out = await simulatePreToolUse(settings, { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }, { projectDir: process.env.WORK });
out.blocked;   // true when a hook blocked it (exit 2, or permissionDecision "deny")
```

## Practice questions

A question is due when its review comes round: a right answer moves it a box up (1, 3, 7, then 16 days), a miss
moves it back to the first. A right answer that was a guess comes back tomorrow too, and doesn't count as known.
The browser and the terminal share one answer log, `~/.course-forge/<slug>/reviews.jsonl`.

```bash
bin/course quiz              # ten questions: due ones first, then new ones, from every domain
bin/course quiz d2 --n 20    # one domain; a task statement (2.1) or a lesson's number (21) works too
bin/course quiz --missed     # what you missed or guessed; also --due and --new
```

Answer with the option's letter, and add `?` when you guessed: `b?`.

- `/practice?lesson=docs/21-x.md&kind=due&count=10&go=1` opens a session in the study app (`practiceHref()` in
  `study/public/practice.mjs` builds these links). Scopes: `domain:d1`, `task:1.1`, `module:2`, `lesson:…`.
- Every lesson ends with its own questions. `bin/course audit` warns about a lesson with fewer than three.
- A hands-on exam has no question count, weights or pass mark; its course can have practice questions all the
  same, and the app then leaves those marks out.
- In a mock exam, a question that is missed or skipped goes to review. One that was never opened counts as
  wrong in the score, but isn't a miss to review.
- A mock exam in a module's `core` counts towards finishing the course; one in its `twins` is optional.

## Working on the engine

```bash
npm ci
npm test               # the unit tests
npm run test:browser   # the study app in a real Chrome (skipped when none is installed)
npm run demo           # the demo course's audit and selftest, against this checkout
npm run demo:study     # the demo course's study app, served from this checkout
```

CI (`.github/workflows/engine.yml`) runs the tests and the demo on every push, and tags a new version
on `main` (see Releasing).

To see a change in a real course while you work, link this checkout into it from the forge:
`bin/forge dev <course-dir>` (and `bin/forge dev <course-dir> --off` to go back to its pinned tag).
The course's app and checkers then run this checkout's code; restart `bin/course study` to pick
up changes.

`examples/demo-course/` is the test fixture: one drill of each checker language, a twin, a drills
mock, a question bank with a questions mock, and an extras module. Keep it passing. The lab and
hands-on features are tested on throwaway courses in `test/lab.test.mjs`.

## Design

The study app is two hand-written style sheets (`study/public/study.css`, and `practice.css` for
practice and mock exams) and two ES modules (`study.js`, `practice.js`); there is no build step and
nothing loads from the network.

**Direction: board and paper.** The dark theme is a slate board written in chalk: green-black
slate, chalk white, yellow chalk for what comes next, green and pink chalk for pass and miss. The
light theme is an exam paper written in ink: cool paper, blue-black ink, ballpoint-blue links, a
yellow highlighter. Headings and figures are set in Besley (a Clarendon, the face of school books
and exam papers), text in Atkinson Hyperlegible Next, code in Atkinson Hyperlegible Mono; all
three are pinned `@fontsource-variable` packages served from `/assets/fonts/`.

The rules the pages follow:

- **Reading comes first.** The text column is 46rem wide; navigation sits beside it and can be
  folded away (`m`). Code blocks and tables scroll sideways inside their own box, never the page.
- **A status has a shape and a word**, never a colour alone: passed is a solid box with a tick,
  a partial pass is half filled, up next is an outlined box with a dot, a miss is a cross.
- **What is measured is drawn against its mark**: the course line on the home page, the pass
  notch on every readiness bar and on a mock exam's score.
- **One loud thing a screen**: the first open step of today's plan on the home page, the question in
  a practice session, the clock in a mock exam.
- **The next press is always in the same place.** A practice question is a sheet docked under the
  header: its bottom bar holds Check, then the verdict and Next, and the page doesn't move when the
  explanations open. On a phone, the course, practice, Find and the page's contents sit in a bar at
  the bottom edge (`--dock` is its height), which steps aside for a session or a mock exam.
- **Nothing is lost.** A reload goes on with a session, a mock exam offers the attempt that is under way,
  its last report can be read again, and a lesson offers the section you stopped at. Answers from several
  tabs are merged, and a browser that can't save says so.
- **Find reads the lessons.** Titles come with every page; the lessons' sections and their words are in
  `/find.json`, fetched when Find is first opened.
- **Motion answers the learner** (a check passing, a section opening) and stops under
  `prefers-reduced-motion`.

**Tokens** are custom properties at the top of `study.css`, each written once with
`light-dark(paper value, board value)`. The theme follows the system; a choice in Display settings
sets `data-theme` on `<html>` (kept in the `cf_theme` cookie and applied before the first paint by
`theme.js`), which only switches `color-scheme`. Text size works the same way through `data-text`.

| Token | For |
| - | - |
| `--paper`, `--surface`, `--sunk` | the page, a raised panel, a recessed strip |
| `--ink`, `--ink-2` | text and quieter text |
| `--rule`, `--rule-strong` | hairlines; borders of controls and status marks |
| `--accent`, `--accent-tint`, `--hl-wash`, `--hl-line` | what comes next, exam traps, the highlighter stroke |
| `--link`, `--focus` | links and the focus ring |
| `--pass`, `--pass-tint`, `--miss`, `--miss-tint` | results (always with a shape or a word) |
| `--action`, `--on-action` | the one main button of a screen |
| `--code-bg`, `--code-ink`, `--syn-*` | code blocks and their highlighting |
| `--display`, `--sans`, `--mono` | Besley, Atkinson Hyperlegible Next and Mono |
| `--measure`, `--wide`, `--gutter`, `--bar` | text column, page width, side padding, header height |

Every text and status pair meets WCAG AA in both themes; check a new colour before using it. The
run console and the practice timer use the board's colours in both themes (`color-scheme: dark`
on the element), because they are the terminal.

**Preview and screenshots.** Serve the demo course from this checkout, then look at it in both
themes and at phone width. The server reads the style sheet and scripts once at start: restart it
after a change.

```bash
npm run demo:study -- --port 4310
node scripts/screenshots.mjs http://127.0.0.1:4310 /tmp/shots   # needs Chromium; CHROME=... for another
```

The script writes `<page>-<theme>-<width>.png` for the demo's main pages (or the paths you
name) at 1440 and 390 pixels. Tests in `test/server.test.mjs` pin the HTML that scripts and
courses depend on; change them on purpose when the markup changes.

## Releasing

1. Bump `version` in `package.json` (semver: a change courses must adapt to is a minor bump while
   we're on 0.x), and add a migration in `migrations/` if courses need editing.
2. Merge to `main`. When the tests pass there, CI tags the commit with that version (`v0.7.0`); a version
   that already has a tag is left alone.
3. In the forge: `bin/forge status` shows which courses are behind; `bin/forge sync <course-dir>`
   moves one to the newest tag, runs the migrations, then its audit and selftest.

## Layout

| Path | What |
| - | - |
| `cli.mjs` | `bin/course`: progress, setup, check, selftest, audit, study, quiz, mock, reviews |
| `lib/` | course.yaml loading, the harness, checker helpers (`assert.mjs`, `check.sh`, `claude.mjs`), the drill helpers (`util`, `pricing`, `run`, `claude-script`, `tool-schema`, `claude-code`), audit, selftest, progress, quizzes and mocks |
| `study/` | the local study app (server, views, catalog of the course's own Git index); `study/public/` is what the browser loads (see Design) |
| `scripts/` | the demo runner and the screenshot script (not installed) |
| `migrations/` | course edits that `forge sync` runs between engine versions |
| `examples/demo-course/` | the demo course (not installed into courses) |
| `test/` | the unit tests (not installed) |

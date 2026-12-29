import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { DomUtils as dom, parseDocument } from 'htmlparser2';
import { detectEnvironment, startStudy } from '../study/server.mjs';
import { practiceIndex } from '../study/views.mjs';
import { demoCourse, ENGINE, git } from './helpers.mjs';

const WELCOME = 'demo_welcome=1';

test('detects the server environment, including WSL and unknown platforms', () => {
  assert.equal(detectEnvironment('darwin', '', {}), 'mac');
  assert.equal(detectEnvironment('win32', '', {}), 'windows');
  assert.equal(detectEnvironment('linux', '6.6.87-microsoft-standard-WSL2', {}), 'windows');
  assert.equal(detectEnvironment('linux', '6.6', { WSL_DISTRO_NAME: 'RHEL10' }), 'windows');
  assert.equal(detectEnvironment('linux', '6.6', {}), 'linux');
  assert.equal(detectEnvironment('freebsd', '', {}), 'all');
});

// A study server on the demo course: helpers for pages, and for runs with the session's token.
const open = async (t, { progress = '', ...options } = {}) => {
  const root = await demoCourse(t);
  const file = options.file ?? join(root, 'progress.tsv');
  if (!options.file) await writeFile(file, progress);
  const app = await startStudy({ root, port: 0, file, ...options });
  t.after(() => app.close());
  const req = (path, init) => fetch(app.origin + path, init);
  const get = (path, more = '') => req(path, { headers: { cookie: [WELCOME, more].filter(Boolean).join('; ') } });
  const html = await (await get('/')).text();
  const csrf = /name="study-csrf" content="([^"]+)"/.exec(html)?.[1];
  const post = (path, override = {}) => req(path, { method: 'POST', headers: { origin: app.origin, 'x-study-csrf': csrf, ...override } });
  post.withBody = (path, body, override = {}) => req(path, { method: 'POST', body, headers: { origin: app.origin, 'x-study-csrf': csrf, 'content-type': 'application/json', ...override } });
  return { app, root, file, req, get, post, html };
};

// The status plate under a drill's title: its state classes and its text.
const plate = html => {
  const node = dom.findOne(n => n.attribs?.class?.split(' ').includes('plate'), parseDocument(html).children);
  assert.ok(node, 'drill page has a status plate');
  return { state: node.attribs.class, text: dom.textContent(node).replace(/\s+/g, ' ') };
};

// Reads a run's newline-delimited JSON: the output lines, then the final event.
const events = async response => {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  const all = (await response.text()).trim().split('\n').map(l => JSON.parse(l));
  return { lines: all.filter(e => 'line' in e).map(e => e.line), final: all.at(-1) };
};

test('first home visit introduces the guide, then the dashboard and welcome page remain available', async t => {
  const { req, get } = await open(t);
  const first = await req('/');
  const welcome = await first.text();
  assert.match(first.headers.get('set-cookie'), /demo_welcome=1;.*HttpOnly/);
  assert.match(welcome, /Welcome to your study guide/);
  assert.match(welcome, /Independent practice for DEMO-01/);
  assert.match(welcome, /Prepare for Demo Certified Tool Builder/);
  assert.match(welcome, /href="\/read\/docs\/01-setup\.md"/);
  assert.match(welcome, /href="\/dashboard" data-welcome-continue>Open the study guide/);
  // What the course is made of, and how the parts work together.
  assert.match(welcome, /Three parts, one loop.*<h3>Read<\/h3>.*<h3>Practise<\/h3>.*<h3>Drill<\/h3>/s);
  assert.match(welcome, /The exam: 20 questions in 30 minutes, pass mark 720 of 1000\./);
  const dashboard = await (await get('/')).text();
  assert.match(dashboard, /id="progress"/);
  assert.match(dashboard, /<a href="\/start">Start here<\/a>/);
  assert.match(await (await get('/start')).text(), /Welcome to your study guide/);
  // A first deep link keeps a route to the requested lesson, even without cookies.
  const direct = await (await req('/read/docs/10-tool-design.md')).text();
  assert.match(direct, /href="\/read\/docs\/10-tool-design\.md\?from-start=1" data-welcome-continue>Continue to the requested page/);
  assert.match(await (await req('/read/docs/10-tool-design.md?from-start=1')).text(), /10: Tool definitions/);
  assert.equal((await req('/read/docs/not-a-page.md')).status, 404);
  assert.match(await (await req('/dashboard')).text(), /id="progress"/);
});

test('a course without drills or mocks has no progress to show, and is not complete', async t => {
  const root = await demoCourse(t);
  const yaml = await readFile(join(root, 'course.yaml'), 'utf8');
  await writeFile(join(root, 'course.yaml'), yaml.replace(/^ {4}core: .*$/gm, '    core: []').replace(/^ {4}twins: .*\n/gm, '').replace(/^mocks:\n(?: {2,}.*\n)+/m, 'mocks: []\n'));
  await rm(join(root, 'drills'), { recursive: true });
  await rm(join(root, 'mocks'), { recursive: true });
  const app = await startStudy({ root, port: 0, file: join(root, 'progress.tsv') });
  t.after(() => app.close());
  for (const path of ['/', '/read/docs/10-tool-design.md']) {
    const response = await fetch(new URL(path, app.url), { headers: { cookie: WELCOME } });
    const page = await response.text();
    assert.equal(response.status, 200);
    assert.doesNotMatch(page, /NaN|Course complete|All 0 core|0\/0/, path);
  }
});

test('the dashboard shows the course map, the ring, the exam date and the next step from the record', async t => {
  const { html } = await open(t, { progress: '01\tpass\t2026-12-01\n03\tpass\t2026-12-02\n' });
  assert.match(html, /1 of 4 core drills and mock exams passed/);
  // The ring counts core tasks only: the passed twin 03 isn't in it.
  assert.match(html, /class="ring" role="img" aria-label="25% of the core course passed"/);
  assert.match(html, /<div class="exam-day" data-exam data-left="3">/);
  // Today's plan: the next lesson to read, then the next core task without a record.
  const step = kind => dom.findOne(n => n.attribs?.['data-step'] === kind, parseDocument(html).children);
  assert.match(dom.textContent(step('drill')), /Drill.*Write a script that checks its arguments/s);
  assert.ok(dom.getElementsByTagName('a', step('drill').children).some(a => a.attribs.href === '/read/drills/02-greet-script.md'));
  assert.match(dom.textContent(step('read')), /Read.*20: Scripts that fail well.*module 2: Automate with the shell/s);
  assert.ok('hidden' in step('review').attribs, 'the review step waits for the browser, which holds the answers');
  assert.match(html, /<li class="extra mod-extra" id="module-9">/);
  // The course map: a folding row a module. The one the next task is in is open, a finished one rests.
  const row = id => dom.findOne(n => n.attribs?.id === `module-${id}`, parseDocument(html).children);
  const fold = id => dom.findOne(n => n.name === 'details', row(id).children);
  assert.ok('open' in fold(2).attribs && !('open' in fold(1).attribs));
  assert.match(row(1).attribs.class, /\bcomplete\b/);
  assert.match(dom.textContent(row(2)).replace(/\s+/g, ' '), /Automate with the shell You are here.*0 of 1 passed.*3 questions.*Practise module 2/);
  assert.ok(dom.getElementsByTagName('a', row(2).children).some(a => a.attribs.href === '/practice?module=2&go=1'));
  assert.match(html, /brand-code">DEMO-01/);
  assert.doesNotMatch(html, /EX188|ex188|podman/i);
});

test('every drill page says whether it is passed, partial, up next or not yet, from the record', async t => {
  const { get } = await open(t, { progress: '01\tpass\t2026-11-28\n02\tpartial\t2026-11-30\n03\tpass\t2026-12-01\n' });
  const page = async path => (await get(`/read/${path}`)).text();

  const passed = await page('drills/01-tool-schema.md');
  assert.match(plate(passed).state, /\bpass\b/);
  assert.match(plate(passed).text, /Passed.*28 Nov 2026/);
  // Onward to the next core task without a record: 02 is partial, so the mock.
  assert.match(plate(passed).text, /Continue with mock exam A/);
  assert.match(passed, /<span class="mcell pass here" data-task="01">/);
  assert.match(passed, /Course progress: 1 of 4 core drills and mock exams passed/);
  // Facts from the sheet's frontmatter: kind, time and exam tasks, never the raw YAML.
  assert.match(passed, /<span class="fact fact-artifact">[^<]+<\/span><span class="fact">Target time 15 min<\/span><span class="fact">Exam tasks 1\.1, 1\.2<\/span>/);
  assert.doesNotMatch(passed, /kind: artifact/);

  const partial = await page('drills/02-greet-script.md');
  assert.match(plate(partial).state, /\bpartial\b/);
  assert.match(plate(partial).text, /Partial pass.*30 Nov 2026.*skipped on that machine/);
  assert.match(plate(partial).text, /Ran the skipped checks somewhere else\?.*Mark it as passed/);

  const twin = await page('drills/03-twin-schema.md');
  assert.match(plate(twin).text, /Passed.*Optional twin: it doesn't count toward the 4 core tasks/);

  const mock = await page('mocks/mock-a.md');
  assert.match(plate(mock).state, /\bnext\b/);
  assert.match(plate(mock).text, /Up next/);
  assert.match(mock, /data-timer="mock-a" data-minutes="20"/);

  // Lessons have no checker: a browser-only read mark, and no status plate.
  const lesson = await page('docs/10-tool-design.md');
  assert.match(lesson, /data-read-toggle="docs\/10-tool-design\.md"/);
  assert.doesNotMatch(lesson, /class="plate /);
  assert.doesNotMatch(lesson, /data-timer/);
  // It ends in one path: read it, practise it, go on. This module's drill is passed, so on is the next lesson.
  const end = dom.findOne(n => n.attribs?.class === 'lesson-end', parseDocument(lesson).children);
  assert.match(dom.textContent(end).replace(/\s+/g, ' '), /After this lesson.*I've read this lesson.*Questions on this lesson.*Next lesson ?20: Scripts that fail well.*The drills of this module ?01 Define a forecast tool ?Passed 28 Nov 2026/);
  assert.match(lesson, /<a rel="next" href="\/read\/docs\/20-shell-scripts\.md"/);
  // Before its drill is passed, the drill is what comes after the module's last lesson.
  assert.match(await page('docs/20-shell-scripts.md'), /<p class="path-label">Now use it in a drill<\/p>\s*<p class="path-title"><a href="\/read\/drills\/02-greet-script\.md">/);
  assert.doesNotMatch(lesson, /class="pager"/);

  // A drill keeps its pager, and offers the questions the exam asks on the same tasks.
  assert.match(passed, /<nav aria-label="Core drill navigation" class="pager">/);
  assert.match(passed, /<p class="drill-practise">The exam asks about this too\. Practise <a href="\/practice\?task=1\.1&amp;go=1">2 questions on exam task 1\.1<\/a> or <a href="\/practice\?task=1\.2&amp;go=1">4 questions on exam task 1\.2<\/a>\.<\/p>/);
});

test('a drill page offers its checks, setup and timer, and the run route takes known pairs only', async t => {
  const { get, post } = await open(t);
  const drill = await (await get('/read/drills/01-tool-schema.md')).text();
  assert.match(drill, /data-run="check" data-id="01"/);
  assert.match(drill, /data-run="setup" data-id="01"/);
  assert.match(drill, /data-timer="01" data-minutes="15"/);
  // Drill 02 has no starting files, so no setup button.
  assert.doesNotMatch(await (await get('/read/drills/02-greet-script.md')).text(), /data-run="setup"/);
  for (const path of ['/run/check/99', '/run/rm/01', '/run/setup/02', '/run/check/01;ls', '/run/check/mock-z', '/run/check/../01'])
    assert.equal((await post(path)).status, 400, path);
  assert.equal((await post('/run/check/01', { 'x-study-csrf': '' })).status, 403);
  assert.equal((await post('/run/check/01', { origin: 'http://example.invalid' })).status, 403);
  assert.equal((await get('/read/course.yaml')).status, 404);
  assert.equal((await get('/read/drills/checks/01.mjs')).status, 404);
  assert.equal((await get('/assets/server.mjs')).status, 404);
});

test('the reference answer is listed file by file inside the closed spoiler', async t => {
  const { get } = await open(t);
  const drill = await (await get('/read/drills/02-greet-script.md')).text();
  assert.match(drill, /<details class="spoiler"><summary>Reference solution \(spoilers\)<\/summary>/);
  assert.match(drill, /<p class="solution-file"><code>greet\.sh<\/code><\/p><pre><code[^>]*>[\s\S]*hljs-comment[\s\S]*<\/details>/);
  assert.doesNotMatch(drill, /<code>files\/greet\.sh<\/code>/);
});

test('fonts are served from the allowlist and permitted by the content policy', async t => {
  const { req } = await open(t);
  const font = await req('/assets/fonts/next.woff2');
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.match(font.headers.get('content-security-policy'), /font-src 'self'/);
  assert.equal((await req('/assets/fonts/other.woff2')).status, 404);
});

test('Find offers lessons and drills, never a solution written in Markdown, which still opens when linked', async t => {
  const root = await demoCourse(t);
  await writeFile(join(root, 'drills/solutions/01/files/NOTES.md'), '# The answer\n');
  git(root, 'add', '-A');
  const app = await startStudy({ root, port: 0, file: join(root, 'progress.tsv') });
  t.after(() => app.close());
  const html = await (await fetch(app.origin + '/', { headers: { cookie: WELCOME } })).text();
  const finder = dom.findOne(n => n.attribs?.id === 'finder', parseDocument(html).children);
  assert.ok(finder, 'the home page has the Find dialog');
  const offered = dom.getElementsByTagName('a', finder.children).map(a => a.attribs.href);
  assert.ok(offered.some(h => h.startsWith('/read/docs/')), 'lessons are offered');
  assert.ok(!offered.some(h => h.includes('/solutions/')), 'no solution is offered');
  assert.equal((await fetch(app.origin + '/read/drills/solutions/01/files/NOTES.md', { headers: { cookie: WELCOME } })).status, 200);
});

test('Find says what each page is, and offers a practice session of every part of the course', async t => {
  const { html } = await open(t);
  const list = id => dom.findOne(n => n.attribs?.id === id, parseDocument(html).children);
  const rows = id => dom.getElementsByTagName('a', list(id).children).map(a => [a.attribs.href, dom.textContent(a).replace(/\s+/g, ' ').trim()]);
  // A page is named by what it is to the learner, not by its file.
  const pages = new Map(rows('results'));
  assert.match(pages.get('/read/docs/10-tool-design.md'), /^10: Tool definitions ?Lesson, module 1$/);
  assert.match(pages.get('/read/drills/02-greet-script.md'), /Drill, module 2$/);
  assert.match(pages.get('/read/mocks/mock-a.md'), /Mock exam, module 8$/);
  // The review is a place to go; the sessions wait until they are typed for.
  assert.ok(rows('actions').some(([href, text]) => href === '/practice?kind=due&go=1' && text === 'Review what is due'));
  assert.deepEqual(rows('sessions'), [
    ['/practice?kind=missed&go=1', 'Practise what you missed or guessedSpaced review'],
    ['/practice?module=1&go=1', 'Practise module 1: Design tools6 questions'],
    ['/practice?module=2&go=1', 'Practise module 2: Automate with the shell3 questions'],
    ['/practice?lesson=docs%2F10-tool-design.md&go=1', 'Practise lesson 10: Tool definitions6 questions'],
    ['/practice?lesson=docs%2F20-shell-scripts.md&go=1', 'Practise lesson 20: Scripts that fail well3 questions'],
    ['/practice?task=1.1&go=1', 'Practise task 1.1: Write tool definitions whose descriptions say when to use each tool, and when not to2 questions'],
    ['/practice?task=1.2&go=1', 'Practise task 1.2: Constrain tool input with a strict JSON Schema4 questions'],
    ['/practice?task=2.1&go=1', 'Practise task 2.1: Write a shell script that validates its arguments and reports errors on stderr3 questions'],
    ['/practice?domain=d1&go=1', 'Practise domain: Tool design6 questions'],
    ['/practice?domain=d2&go=1', 'Practise domain: Shell automation3 questions'],
    ['/mock/mock-b', 'Take mock exam BMock exam'],
  ]);
  assert.ok(dom.getElementsByTagName('li', list('sessions').children).every(li => li.attribs.class === 'more'));
});

test('the practice index counts the practice pool by lesson, module, task and domain', () => {
  const course = { modules: [{ id: 1, docs: ['10'] }, { id: 2, docs: ['20'] }], lessons: new Map([['10', { path: 'docs/10-a.md' }], ['20', { path: 'docs/20-b.md' }]]) };
  const q = (lesson, task, domain, pool = 'practice') => ({ lesson, task, domain, pool });
  const asked = practiceIndex(course, [q('docs/10-a.md', '1.1', 'd1'), q('docs/10-a.md#part', '1.2', 'd1'), q('docs/20-b.md', '2.1', 'd2'), q('docs/20-b.md', '2.1', 'd2', 'mock'), q(undefined, '2.1', 'd2')]);
  assert.equal(asked.total, 4, 'a mock keeps its questions to itself');
  assert.deepEqual([...asked.lessons], [['docs/10-a.md', 2], ['docs/20-b.md', 1]]);
  assert.deepEqual([...asked.modules], [['1', 2], ['2', 1]]);
  assert.deepEqual([...asked.tasks], [['1.1', 1], ['1.2', 1], ['2.1', 2]]);
  assert.deepEqual([...asked.domains], [['d1', 2], ['d2', 2]]);
});

test('fonts are found where a course installs the engine: npm hoists them beside it', async t => {
  // A course's node_modules: the engine as a package, its own packages next to it.
  const dir = await mkdtemp(join(tmpdir(), 'engine-hoisted-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modules = join(dir, 'node_modules');
  const engine = join(modules, 'course-forge-engine');
  await mkdir(engine, { recursive: true });
  for (const name of ['cli.mjs', 'lib', 'study', 'package.json']) await cp(join(ENGINE, name), join(engine, name), { recursive: true });
  for (const name of await readdir(join(ENGINE, 'node_modules'))) if (!name.startsWith('.')) await symlink(join(ENGINE, 'node_modules', name), join(modules, name));
  const { startStudy: start } = await import(pathToFileURL(join(engine, 'study/server.mjs')).href);
  const root = await demoCourse(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const app = await start({ root, port: 0, file: join(root, 'progress.tsv') });
  t.after(() => app.close());
  assert.equal((await fetch(app.origin + '/assets/fonts/mono.woff2')).status, 200);
  assert.equal(warn.mock.callCount(), 0, 'no "fonts are not installed" warning');
});

test('a check runs the course CLI with the reader\'s record and returns the updated plate', async t => {
  const calls = [];
  // Stands in for the CLI: what a passing check prints and records.
  const spawnCli = (args, options) => {
    calls.push({ args, progress: options.env.COURSE_PROGRESS, cwd: options.cwd });
    return spawn('bash', ['-c', 'printf "  \\033[32mPASS\\033[0m accepts a city\\nResult: 1 passed, 0 failed, 0 skipped\\n"; printf "02\\tpass\\t2026-12-08\\thost\\n" >> "$COURSE_PROGRESS"'], {
      ...options, stdio: ['ignore', 'pipe', 'pipe'],
    });
  };
  const { post, file, root } = await open(t, { spawnCli });
  const { lines, final } = await events(await post('/run/check/02'));
  assert.deepEqual(calls, [{ args: ['check', '02'], progress: file, cwd: root }]);
  assert.deepEqual(lines, ['  PASS accepts a city', 'Result: 1 passed, 0 failed, 0 skipped']);
  assert.equal(final.status, 'pass');
  assert.deepEqual(final.record, { status: 'pass', date: '2026-12-08', env: 'host' });
  assert.match(plate(final.plate).text, /Passed.*8 Dec 2026/);
  assert.equal(final.states['02'], 'pass');
  assert.equal(final.states['01'], 'none next');
  assert.match(final.ministrip, /1 of 4 core drills/);
});

test('setup, a real check, mark and unmark run through the course CLI', async t => {
  const { post, file, root } = await open(t);
  let { lines, final } = await events(await post('/run/setup/01'));
  assert.equal(final.status, 'done');
  assert.match(lines.join('\n'), /Copied 1 starting file into work\/01\//);
  ({ lines, final } = await events(await post('/run/check/01')));
  assert.equal(final.status, 'fail');
  assert.match(lines.at(-1), /Result: 4 passed, 9 failed, 0 skipped|Recorded|progress/);
  assert.equal(await readFile(file, 'utf8'), '');
  await cp(join(root, 'drills/solutions/01/files/tools.json'), join(root, 'work/01/tools.json'));
  ({ final } = await events(await post('/run/check/01')));
  assert.equal(final.status, 'pass');
  assert.match(await readFile(file, 'utf8'), /^01\tpass\t\d{4}-\d\d-\d\d\thost\n$/);
  ({ final } = await events(await post('/run/mark/02')));
  assert.equal(final.status, 'done');
  assert.match(final.recordLine, /Recorded as passed/);
  ({ final } = await events(await post('/run/unmark/02')));
  assert.equal(final.record, null);
  assert.doesNotMatch(await readFile(file, 'utf8'), /^02\t/m);
});

test('a broken record shows as unknown, never as an empty course', async t => {
  const { html, get } = await open(t, { progress: '01\tpass\tyesterday\n' });
  assert.match(html, /Cannot read progress from bin\/course progress on this machine: progress TSV line 1/);
  assert.doesNotMatch(html, /of 4 core/);
  assert.match(plate(await (await get('/read/drills/01-tool-schema.md')).text()).text, /Status unknown/);
});

test('material beyond the exam is hidden by default and shown with the Extras switch', async t => {
  const { get, html } = await open(t);
  assert.match(html, new RegExp(`data-env-default="${detectEnvironment()}"`));
  // The demo has no per-OS instructions, so no environment selector.
  assert.doesNotMatch(html, /data-env-control/);
  assert.match(html, /<html lang="en"><head>/);
  assert.match(html, /role="switch" aria-checked="false" data-extras/);
  const on = await (await get('/', 'demo_extras=1')).text();
  assert.match(on, /<html lang="en" class="extras"><head>/);
  const lesson = await (await get('/read/docs/10-tool-design.md')).text();
  assert.equal(lesson.match(/<section class="extra"><div class="extra-in">/g).length, 1);
  assert.match(lesson, /<p class="extras-note">One section beyond the exam is hidden\./);
  const extra = await (await get('/read/docs/90-beyond.md')).text();
  assert.match(extra, /<p class="extra-page">Optional extra:/);
});

test('the Find index carries the course commands and a course with none still serves', async t => {
  const { html } = await open(t);
  assert.match(html, /Send a usage message to stderr/);
});

// fetch cannot send a Host header of our choosing, so the read-only tests use http directly.
const withHost = (origin, { method = 'GET', path = '/', host, headers = {} }) => new Promise((ok, fail) => {
  const req = httpRequest({ host: '127.0.0.1', port: new URL(origin).port, method, path, headers: { host, ...headers } }, res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', c => (body += c));
    res.on('end', () => ok({ status: res.statusCode, body }));
  });
  req.on('error', fail);
  req.end();
});

test('the public copy serves lessons on its public host only, and runs nothing', async t => {
  const publicHost = 'demo.example.test';
  const root = await demoCourse(t);
  const app = await startStudy({ root, port: 0, file: '/dev/null', readOnly: true, publicHost });
  t.after(() => app.close());
  const cookie = WELCOME;
  const lesson = await withHost(app.origin, { host: publicHost, path: '/read/docs/10-tool-design.md', headers: { cookie } });
  assert.equal(lesson.status, 200);
  assert.match(lesson.body, /10: Tool definitions/);
  assert.doesNotMatch(lesson.body, /data-run=/);
  const dashboard = await withHost(app.origin, { host: publicHost, path: '/dashboard', headers: { cookie } });
  assert.match(dashboard.body, /This copy only shows the lessons/);
  assert.doesNotMatch(dashboard.body, /data-run=/);
  for (const host of ['evil.example.test', `127.0.0.1:${new URL(app.origin).port}`])
    assert.equal((await withHost(app.origin, { host, path: '/', headers: { cookie } })).status, 403, host);
  const run = { host: publicHost, headers: { origin: `https://${publicHost}`, 'x-study-csrf': 'anything' } };
  for (const path of ['/run/check/01', '/run/setup/01', '/run/mark/01'])
    assert.equal((await withHost(app.origin, { ...run, method: 'POST', path })).status, 403, path);
});

test('the server needs an absolute root, and the public copy needs a public host', async t => {
  await assert.rejects(startStudy({ root: '.', port: 0 }), /absolute path/);
  await assert.rejects(startStudy({ root: await demoCourse(t), port: 0, file: '/dev/null', readOnly: true }), /publicHost/);
});

// The bank a question page carries for practice.js.
const bankOf = html => JSON.parse(/<script type="application\/json" id="bank">([\s\S]*?)<\/script>/.exec(html)[1]);

test('the practice page carries the rendered bank, the answers on this machine, and where to send new ones', async t => {
  const reviews = join(await demoCourse(t), 'reviews.jsonl');
  await writeFile(reviews, JSON.stringify({ eid: 'e-00000001', qid: 'd1-enum', qhash: 'old', ts: '2026-12-01T00:00:00Z', correct: true, mode: 'practice' }) + '\n');
  const { get, html } = await open(t, { reviews });
  assert.match(html, /<a href="\/practice">Practice<\/a>/);
  const page = await (await get('/practice')).text();
  assert.match(page, /<h1>Practice questions<\/h1>/);
  assert.match(page, /<script type="module" src="\/assets\/practice\.js"><\/script>/);
  assert.match(page, /<a href="\/mock\/mock-b">Mock exam B<\/a>/);
  const bank = bankOf(page);
  assert.equal(bank.slug, 'demo');
  // The browser draws the exam's domains from these, so their names and weights are pinned here and
  // not in the page's markup.
  assert.deepEqual(bank.domains[0], { id: 'd1', name: 'Tool design', weight: 60 });
  assert.equal(bank.save, '/reviews');
  assert.deepEqual(bank.events.map(e => e.eid), ['e-00000001']);
  assert.equal(bank.questions.length, 16);
  assert.equal(bank.pace, 90, '20 questions in 30 minutes');
  assert.deepEqual(bank.modules.map(m => [m.id, m.lessons.map(l => l.path)]), [['1', ['docs/10-tool-design.md']], ['2', ['docs/20-shell-scripts.md']]]);
  const q = bank.questions.find(x => x.id === 'd1-additional-properties');
  assert.match(q.stem, /<code>city<\/code>/);
  assert.equal(q.lessonUrl, '/read/docs/10-tool-design.md#strict-input-schemas');
  assert.equal(q.lessonLabel, '10: Tool definitions');
  assert.deepEqual([q.lesson, q.module], ['docs/10-tool-design.md', '1']);
  assert.match(q.options[2].html, /<code>&quot;additionalProperties&quot;: false<\/code>|<code>"additionalProperties": false<\/code>/);
  assert.equal(bank.scenarios['weather-bot'].url, '/read/questions/scenarios/weather-bot.md');
  assert.match(bank.scenarios['weather-bot'].html, /get_current_conditions/);
  // No raw `<` from question text can end the JSON block early.
  assert.doesNotMatch(/<script type="application\/json" id="bank">([\s\S]*?)<\/script>/.exec(page)[1], /</);
  assert.equal((await get('/assets/practice.js')).status, 200);
  assert.match(await (await get('/assets/practice.mjs')).text(), /export const reviewState/);
});

test('answers posted by the browser join this machine\'s log, once, and only for known questions', async t => {
  const reviews = join(await demoCourse(t), 'reviews.jsonl');
  const { post } = await open(t, { reviews });
  const event = { eid: 'b6f1c2d4-0000-4000-8000-000000000001', qid: 'd2-exit-two', qhash: 'x', ts: '2026-12-15T10:00:00Z', correct: true, mode: 'practice' };
  const send = (body, headers = {}, raw = false) => fetchPost(post, body, headers, raw);
  assert.deepEqual(await send({ events: [event, { ...event, eid: 'c0000000-0000', qid: 'nope' }, { junk: 1 }] }), { status: 200, body: { added: 1 } });
  assert.deepEqual(await send({ events: [event] }), { status: 200, body: { added: 0 } });
  assert.equal((await send({ nope: 1 })).status, 400);
  assert.equal((await send('{not json', {}, true)).status, 400);
  assert.equal((await send({ events: [] }, { 'x-study-csrf': 'wrong' })).status, 403);
  assert.equal((await readFile(reviews, 'utf8')).trim().split('\n').length, 1);
});

// POSTs a body with the session's token (open() gives headers but no body).
const fetchPost = async (post, body, headers = {}, raw = false) => {
  const response = await post.withBody('/reviews', raw ? body : JSON.stringify(body), headers);
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, body: parsed };
};

test('a questions mock has its own timed page; a drills mock and an unknown id do not', async t => {
  const { get } = await open(t);
  const page = await (await get('/mock/mock-b')).text();
  assert.match(page, /<h1>Mock exam B<\/h1>/);
  assert.match(page, /data-mock="mock-b" data-minutes="8" data-local="1"/);
  assert.match(page, /5 questions in 8 minutes/);
  assert.match(page, /The pass mark is 720 on the 100-1000 scale \(about 72% right\)/);
  assert.match(page, /id="console"/, 'a pass is recorded through the run console');
  const bank = bankOf(page);
  assert.equal(bank.questions.length, 5);
  assert.ok(bank.questions.every(q => q.pool === 'mock'));
  assert.equal((await get('/mock/mock-a')).status, 404);
  assert.equal((await get('/mock/mock-z')).status, 404);
  // The mock's reader page links to it, and records a pass taken elsewhere.
  const sheet = await (await get('/read/mocks/mock-b.md')).text();
  assert.match(sheet, /<a class="button" href="\/mock\/mock-b">Take mock exam B<\/a>/);
  assert.match(sheet, /data-run="mark" data-id="mock-b"/);
  assert.match(sheet, /id="console"/);
});

test('the dashboard counts what is due without carrying the question text', async t => {
  const { html } = await open(t);
  assert.match(html, /<section class="practice-summary" data-practice-summary/);
  const bank = bankOf(html);
  assert.deepEqual(Object.keys(bank.questions[0]).sort(), ['domain', 'hash', 'id', 'lesson', 'module', 'pool', 'task']);
  assert.match(html, /<script type="module" src="\/assets\/practice\.js"><\/script>/);
});

test('a lesson ends with its own questions, and the practice page opens on what a link asks for', async t => {
  const { get } = await open(t);
  const lesson = await (await get('/read/docs/20-shell-scripts.md')).text();
  assert.match(lesson, /<section class="lesson-practice"/);
  assert.match(lesson, /href="\/practice\?lesson=docs%2F20-shell-scripts\.md&amp;count=3&amp;go=1"/);
  assert.match(lesson, /<script type="module" src="\/assets\/practice\.js"><\/script>/);
  const bank = bankOf(lesson);
  assert.ok(bank.questions.length >= 3 && bank.questions.every(q => q.lesson === 'docs/20-shell-scripts.md'));
  assert.equal(bank.questions[0].stem, undefined, 'no question text on a lesson');
  assert.match(await (await get('/practice?lesson=docs%2F20-shell-scripts.md&count=3&go=1')).text(), /<h1>Practice questions<\/h1>/);
  assert.equal((await get('/practices')).status, 404);
  // A page without questions of its own has neither the section nor the script.
  const drill = await (await get('/read/docs/81-cheat-sheet.md')).text();
  assert.doesNotMatch(drill, /lesson-practice|practice\.js/);
});

test('a hands-on exam without weights or a pass mark can still have practice questions', async t => {
  const root = await demoCourse(t);
  const file = join(root, 'course.yaml');
  const manifest = await readFile(file, 'utf8');
  await writeFile(file, manifest
    .replace(/^ {2}questions: 20.*\n/m, '')
    .replace(/^ {2}passing:.*\n(?: {4}.*\n)*/m, '')
    .replace(/^ {4}weight: .*\n/gm, '')
    .replace(/^ {2}- (?:id: mock-b|\{id: mock-b).*\n(?: {4}.*\n)*/m, '')
    .replace(/, mock-b\]/, ']'));
  const app = await startStudy({ root, port: 0, file: '/dev/null', reviews: '/dev/null' });
  t.after(() => app.close());
  const page = await (await fetch(`${app.origin}/practice`, { headers: { cookie: WELCOME } })).text();
  assert.deepEqual(bankOf(page).domains[0], { id: 'd1', name: 'Tool design', weight: null });
  assert.doesNotMatch(page, /null%|undefined|NaN|pass mark/);
  assert.equal(bankOf(page).pace, null);
  assert.equal(bankOf(page).exam.questions, null);
});

test('the public copy practises in the browser only: pages yes, posting answers no', async t => {
  const publicHost = 'demo.example.test';
  const root = await demoCourse(t);
  const app = await startStudy({ root, port: 0, file: '/dev/null', readOnly: true, publicHost });
  t.after(() => app.close());
  const page = await withHost(app.origin, { host: publicHost, path: '/practice', headers: { cookie: WELCOME } });
  assert.equal(page.status, 200);
  const bank = bankOf(page.body);
  assert.equal(bank.save, null);
  assert.deepEqual(bank.events, []);
  assert.match(page.body, /kept in this browser\./);
  const mock = await withHost(app.origin, { host: publicHost, path: '/mock/mock-b', headers: { cookie: WELCOME } });
  assert.match(mock.body, /data-local="0"/);
  assert.doesNotMatch(mock.body, /id="console"/);
  const post = await withHost(app.origin, { host: publicHost, method: 'POST', path: '/reviews', headers: { origin: `https://${publicHost}`, 'x-study-csrf': 'x' } });
  assert.equal(post.status, 403);
});

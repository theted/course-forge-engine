// The course pages in a real browser: today's plan, the course map, a lesson's ending, Find and the
// phone's bar. Each test opens the demo course on its own server and its own browser profile.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { closeBrowser, openPage, PHONE, skip } from './helpers.mjs';

after(closeBrowser);

const LESSON = 'docs/10-tool-design.md';
// Sets this browser's own record (lessons read, answers given) and loads the page again.
const remember = async (page, items) => {
  await page.evaluate(entries => entries.forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value))), Object.entries(items));
  await page.reload();
  await page.waitForSelector('.plan.ready, .reading');
};
const now = page => page.locator('.plan-step.is-now');

test("today's plan makes the first open step the loud one, and follows what this browser knows", { skip }, async t => {
  const { page } = await openPage(t, '/');
  await page.waitForSelector('.plan.ready');
  // Nothing read, nothing answered: read the first lesson. The review step says why it is empty.
  assert.equal(await now(page).count(), 1);
  assert.match(await now(page).textContent(), /Read.*10: Tool definitions.*The lesson of module 1: Design tools/s);
  assert.equal(await now(page).locator('.plan-go a').getAttribute('href'), `/read/${LESSON}`);
  assert.match(await page.textContent('[data-step="review"]'), /No reviews yet/);
  assert.match(await page.textContent('[data-today-date]'), /\d/);

  // The lesson read: its new questions are the next thing, in a session of that lesson only.
  await remember(page, { 'cf.demo.read': [LESSON] });
  assert.match(await page.textContent('[data-step="read"].is-done'), /The lesson of module 1 is read/);
  assert.match(await now(page).textContent(), /Review.*Practise 6 new questions.*10: Tool definitions/s);
  assert.equal(await now(page).locator('.plan-go a').getAttribute('href'), `/practice?lesson=${encodeURIComponent(LESSON)}&kind=new&count=6&go=1`);

  // A miss from last week has come round: reviewing it comes before anything new.
  const bank = JSON.parse(await page.textContent('#bank'));
  const q = bank.questions.find(x => x.pool === 'practice');
  const lastWeek = new Date(Date.now() - 7 * 86_400_000).toISOString();
  await remember(page, { 'cf.demo.reviews': [{ eid: 'e-00000001', qid: q.id, qhash: q.hash, ts: lastWeek, correct: false, mode: 'practice' }] });
  assert.match(await now(page).textContent(), /Review 1 question(?!s).*Start the review/s);
  assert.equal(await now(page).locator('.plan-go a').getAttribute('href'), '/practice?kind=due&count=1&go=1');
});

test('the course map opens the module you are in, draws the questions you know, and unfolds on request', { skip }, async t => {
  const { page, app } = await openPage(t, '/', { edit: ({ write }) => write('progress.tsv', '01\tpass\t2026-12-01\n') });
  await page.waitForSelector('.plan.ready');
  // Drill 01 is passed, so the next task is in module 2: that row is open, the others rest.
  const open = () => page.$$eval('.map details[open]', list => list.map(d => d.closest('li').id));
  assert.deepEqual(await open(), ['module-2']);
  assert.match(await page.textContent('#module-2 summary'), /You are here/);
  // How many of a module's questions you know, against the pass mark, and its lessons read.
  assert.match(await page.textContent('#module-1 [data-know-module]'), /0 of 6/);
  assert.equal(await page.locator('#module-1 [data-know-module] .meter .meter-notch').count(), 1);
  assert.match(await page.textContent('#module-1 [data-mod-read]'), /0 of 1 read/);
  assert.equal(await page.getAttribute('#module-2 .mod-practise a', 'href'), '/practice?module=2&go=1');
  assert.match(await page.textContent('#module-2 [data-practise-note]'), /3 not seen yet/);

  await page.click('[data-map-all]');
  assert.equal((await open()).length, await page.locator('.map details').count());
  assert.equal(await page.getAttribute('[data-map-all]', 'aria-pressed'), 'true');
  await page.click('[data-map-all]');
  assert.deepEqual(await open(), ['module-2']);

  // A link to a module (the side menu's "Course map") lands on an open row.
  await page.goto(`${app.origin}/#module-1`);
  await page.waitForSelector('#module-1 details[open]');
});

test('Find ranks every kind of row together, offers practice sessions and forgives a typo', { skip }, async t => {
  const { page } = await openPage(t, '/');
  await page.keyboard.press('/');
  await page.waitForSelector('#finder[open]');
  const shown = () => page.$$eval('#finder li:not([hidden]) > [role="option"] .f-title', list => list.map(el => el.textContent));
  // Before a word is typed: the places to go, the review among them; no list of sessions yet.
  assert.ok((await shown()).includes('Review what is due'));
  assert.equal(await page.isVisible('#sessions'), false);

  await page.fill('#find', 'practise shell');
  const active = page.locator('#finder .active');
  assert.match(await active.textContent(), /Practise module 2: Automate with the shell.*3 questions/s);
  assert.equal(await active.getAttribute('href'), '/practice?module=2&go=1');
  assert.ok((await shown()).some(title => /^Practise task 2\.1/.test(title)));

  // A typo still finds the lesson, and says what kind of page it is.
  await page.fill('#find', 'scirpts');
  assert.match(await active.textContent(), /20: Scripts that fail well.*Lesson, module 2/s);
  await page.fill('#find', 'zzzz');
  assert.equal(await page.isVisible('#empty'), true);

  // Enter opens the active row.
  await page.fill('#find', 'practise lesson 10');
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/practice' && url.searchParams.get('lesson') === LESSON);
  // The session is on the page (and the move between pages is over) before the browser closes.
  await page.waitForSelector('[data-card] .option');
});


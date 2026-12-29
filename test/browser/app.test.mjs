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


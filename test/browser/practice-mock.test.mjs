import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { git } from '../helpers.mjs';
import { closeBrowser, openPage, PHONE, skip } from './helpers.mjs';

after(closeBrowser);

// The app's page-to-page transition is sometimes cancelled by Chromium when a robot clicks the moment
// a page has loaded, and that is reported as an error in the page; without motion there is none.
const STILL = { reducedMotion: 'reduce' };
const ATTEMPT = 'cf.demo.mock.mock-b';
const kept = (page, key = ATTEMPT) => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);

/** The demo's mock B (five questions in eight minutes), started. */
const begin = async (t, context = {}) => {
  const opened = await openPage(t, '/mock/mock-b', { ...STILL, ...context });
  await opened.page.click('[data-mock-start]');
  await opened.page.waitForSelector('[data-live] .option');
  return opened;
};
/** Chooses the right options of the question on the sheet by their keys, or as many wrong ones. */
const choose = async (page, right = true) => {
  const letters = await page.evaluate(want => {
    const bank = JSON.parse(document.getElementById('bank').textContent);
    const live = document.querySelector('[data-live]');
    const q = bank.questions.find(x => x.id === live.closest('[data-question]').dataset.question);
    return [...live.querySelectorAll('.option')].filter(row => q.options.find(o => o.id === row.dataset.option).correct === want)
      .slice(0, q.select).map(row => row.dataset.letter.toLowerCase());
  }, right);
  for (const letter of letters) await page.keyboard.press(letter);
};
/** Answers all five, the first `right` of them correctly, and scores the mock. */
const sit = async (page, right) => {
  for (let i = 0; i < 5; i++) {
    await choose(page, i < right);
    if (i < 4) await page.keyboard.press('Enter');
  }
  await page.click('[data-mock-submit]');
  await page.waitForSelector('.report-head');
};
/** What the sheet shows: where in the mock, which question, and its options in order. */
const place = page => page.evaluate(() => ({
  pos: document.querySelector('[data-mock-pos]').textContent,
  question: document.querySelector('[data-live]').closest('[data-question]').dataset.question,
  order: [...document.querySelectorAll('[data-live] .option')].map(row => row.dataset.option).join(' '),
}));

test('a mock picks up after a reload: answers, flags, ruled-out options, place and a clock that never stopped', { skip }, async t => {
  const { page } = await begin(t);
  await page.keyboard.press('a');
  await page.keyboard.press('n');
  await page.keyboard.press('Shift+B');
  await page.keyboard.press('f');
  const before = await place(page);
  const { deadline } = await kept(page);
  assert.equal(before.pos, 'Question 2 of 5');
  await page.reload();
  assert.match(await page.textContent('[data-mock-resume]'), /An attempt is under way\. 1 of 5 answered, and the clock has [67]:\d\d left\./);
  assert.equal(await page.isVisible('[data-mock-start]'), false, 'one filled button: go on');
  await page.click('[data-mock-resume-go]');
  await page.waitForSelector('[data-live] .option');
  assert.deepEqual(await place(page), before);
  assert.equal(await page.$$eval('[data-live] .option.struck', rows => rows.map(r => r.dataset.letter).join('')), 'B');
  assert.equal(await page.getAttribute('[data-mock-flag]', 'aria-pressed'), 'true');
  assert.equal(await page.textContent('[data-mock-count]'), '1 answered, 1 flagged');
  assert.deepEqual(await page.$$eval('.qcell', cells => cells.map(c => c.className.replace('qcell', '').trim())), ['answered', 'flagged current', '', '', '']);
  assert.equal((await kept(page)).deadline, deadline);
  await page.keyboard.press('p');
  assert.equal(await page.$$eval('[data-live] input:checked', inputs => inputs.length), 1);
});

test('an attempt can be dropped to start anew', { skip }, async t => {
  const { page } = await begin(t);
  await page.keyboard.press('a');
  await page.reload();
  await page.click('[data-mock-anew]');
  assert.equal(await kept(page), null);
  assert.equal(await page.isVisible('[data-mock-resume]'), false);
  await page.click('[data-mock-start]');
  await page.waitForSelector('[data-live] .option');
  assert.equal(await page.textContent('[data-mock-count]'), '0 answered');
  assert.match(await page.textContent('[data-mock-clock]'), /^[78]:\d\d left$/);
});

test('a mock whose time ran out while the page was closed is scored as it stood', { skip }, async t => {
  const { page, reviews } = await begin(t);
  await choose(page);
  // The clock ran out a minute ago, while the page was closed.
  const deadline = await page.evaluate(key => {
    const attempt = JSON.parse(localStorage.getItem(key));
    attempt.deadline = Date.now() - 60_000;
    attempt.t0 = attempt.deadline - 8 * 60_000;
    localStorage.setItem(key, JSON.stringify(attempt));
    return attempt.deadline;
  }, ATTEMPT);
  await page.reload();
  await page.waitForSelector('.report-head');
  assert.equal(await page.textContent('.report-score'), '1 of 5 right, 20%');
  assert.match(await page.textContent('[data-mock-report] .notice'), /Time ran out while you were away, so the mock was scored as it stood\./);
  assert.equal(await kept(page), null, 'the attempt is over');
  const [entry] = await kept(page, 'cf.demo.mocks');
  assert.deepEqual([entry.id, entry.correct, entry.total, entry.ts], ['mock-b', 1, 5, deadline]);
  // Its answer is dated when the clock ran out, not when the page was opened again. The four questions
  // that were never opened count in the score, but are no misses to review.
  let rows = [];
  for (let i = 0; i < 60 && !rows.length; i++) {
    rows = (await readFile(reviews, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    if (!rows.length) await page.waitForTimeout(50);
  }
  assert.deepEqual(rows.map(e => [e.correct, Date.parse(e.ts)]), [[true, deadline]]);
  assert.match(await page.textContent('.report-unopened'), /^You never opened 4 questions\. The score counts them as wrong/);
});

/** Moves the kept attempt's clock so that it ran out a minute ago. */
const runOut = page => page.evaluate(key => {
  const attempt = JSON.parse(localStorage.getItem(key));
  attempt.deadline = Date.now() - 60_000;
  attempt.t0 = attempt.deadline - 8 * 60_000;
  localStorage.setItem(key, JSON.stringify(attempt));
}, ATTEMPT);

test('an attempt with no answers that ran out is dropped, not scored 0%', { skip }, async t => {
  const { page } = await begin(t);
  await runOut(page);
  await page.goto(new URL('/practice', page.url()).href);
  assert.doesNotMatch(await page.textContent('[data-mock-last="mock-b"]'), /See its score/);
  await page.goto(new URL('/mock/mock-b', page.url()).href);
  assert.match(await page.textContent('[data-mock-resume]'), /nothing was answered, so it wasn't scored/);
  assert.equal(await page.isVisible('[data-mock-start]'), true);
  assert.deepEqual([await kept(page), await kept(page, 'cf.demo.mocks')], [null, null]);
  // The same when the clock runs out in front of you, after you went on with an attempt.
  await page.click('[data-mock-start]');
  await page.waitForSelector('[data-live] .option');
  await page.evaluate(key => {
    const attempt = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...attempt, deadline: Date.now() + 2500 }));
  }, ATTEMPT);
  await page.reload();
  await page.click('[data-mock-resume-go]');
  await page.waitForFunction(() => /nothing was answered/.test(document.querySelector('[data-mock-resume]').textContent));
  assert.deepEqual([await page.isVisible('[data-mock-start]'), await page.isVisible('[data-mock-run]')], [true, false]);
});

test('an attempt on questions that have changed since is dropped, and the page says so', { skip }, async t => {
  const { page } = await begin(t);
  await choose(page);
  // As after an update of the course: the form no longer holds the same questions.
  await page.evaluate(key => {
    const attempt = JSON.parse(localStorage.getItem(key));
    attempt.items[4][1] = 'another wording';
    localStorage.setItem(key, JSON.stringify(attempt));
  }, ATTEMPT);
  await page.goto(new URL('/practice', page.url()).href);
  assert.doesNotMatch(await page.textContent('[data-mock-last="mock-b"]'), /Go on with it/);
  await page.goto(new URL('/mock/mock-b', page.url()).href);
  assert.match(await page.textContent('[data-mock-resume]'), /have changed since you started an attempt, so it can't go on, and it wasn't scored/);
  assert.equal(await kept(page), null);
  // A new attempt starts as ever.
  await page.click('[data-mock-start]');
  await page.waitForSelector('[data-live] .option');
  assert.equal(await page.isVisible('[data-mock-resume]'), false);
});

test('one attempt in two tabs: the answers of both are kept, and it is scored once', { skip }, async t => {
  const { page } = await begin(t);
  await choose(page);
  const second = await page.context().newPage();
  await second.goto(page.url());
  await second.waitForSelector('[data-mock-resume-go]');
  // The first tab goes on after the second has loaded; the second picks up all of it.
  await page.keyboard.press('n');
  await choose(page);
  await second.click('[data-mock-resume-go]');
  await second.waitForSelector('[data-live] .option');
  assert.equal(await second.textContent('[data-mock-count]'), '2 answered');
  // And the first follows what the second does.
  await second.keyboard.press('n');
  await choose(second);
  await page.waitForFunction(() => document.querySelector('[data-mock-count]').textContent === '3 answered');
  await second.click('[data-mock-submit]');
  await second.waitForTimeout(600);
  await second.click('[data-mock-submit]');
  await second.waitForSelector('.report-head');
  await page.waitForSelector('[data-mock-past] h2');
  assert.equal(await page.isVisible('[data-mock-run]'), false, 'the other tab starts over');
  assert.equal((await kept(page, 'cf.demo.mocks')).length, 1);
});

test('the answer sheet keeps the keyboard in the question it opens', { skip }, async t => {
  const { page } = await begin(t);
  await page.focus('[data-go="3"]');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('[data-mock-pos]'), 'Question 4 of 5');
  assert.equal(await page.evaluate(() => document.activeElement.matches('[data-card]')), true);
});

test('a double-click on Finish does not skip the question whether to score open questions', { skip }, async t => {
  const { page } = await begin(t);
  await choose(page);
  await page.dblclick('[data-mock-submit]');
  assert.equal(await page.isVisible('[data-mock-confirm]'), true);
  assert.equal(await page.isVisible('.report-head'), false);
});

test('a report can be read again: with Back, from the practice page and from the mock', { skip }, async t => {
  const { page } = await begin(t);
  await sit(page, 2);
  const missed = await page.$$eval('.missed-q', list => list.length);
  await page.click('.weakest-read a');
  await page.waitForURL(url => url.pathname.startsWith('/read/'));
  await page.goBack();
  await page.waitForSelector('.report-head');
  assert.equal(await page.textContent('.report-score'), '2 of 5 right, 40%');
  assert.equal(await page.$$eval('.missed-q', list => list.length), missed);
  assert.equal(await page.$('.report-then'), null, 'it is not compared with itself');
  assert.equal((await kept(page, 'cf.demo.mocks')).length, 1, 'and not scored again');
  await page.goto(new URL('/practice', page.url()).href);
  await page.click('[data-mock-last="mock-b"] a:has-text("See the last report")');
  await page.waitForSelector('.report-head');
  await page.click('[data-retake]');
  await page.click('[data-mock-reread]');
  await page.waitForSelector('.report-head');
  assert.equal(await page.textContent('.report-score'), '2 of 5 right, 40%');
});

test('a mock report leads on: the misses as a session now, the weakest tasks linked, a retake compared', { skip }, async t => {
  const { page } = await begin(t);
  await sit(page, 2);
  assert.equal(await page.textContent('.report-score'), '2 of 5 right, 40%');
  assert.equal(await page.$('.report-then'), null, 'nothing to compare a first attempt with');
  assert.equal(await page.textContent('[data-mock-report] [data-main]'), 'Practise the 3 you missed');
  const weakest = await page.$$eval('.weakest-do > a', links => links.map(a => [a.textContent, a.getAttribute('href')]));
  assert.equal(weakest.length > 0, true);
  for (const [text, href] of weakest) assert.match(`${text} ${href}`, /^Practise task (\d\.\d) \/practice\?task=\1&go=1$/);
  // A retake starts clean, and its report says how it went against the one before.
  await page.click('[data-retake]');
  await page.waitForSelector('[data-mock-past] h2');
  assert.match(await page.textContent('[data-mock-past]'), /Your attempt so far[\s\S]*Not passed yet\s*Last: 40% on/);
  await page.click('[data-mock-start]');
  await page.waitForSelector('[data-live] .option');
  await sit(page, 4);
  assert.match(await page.textContent('.report-then'), /^Up 40 points on your last attempt, 40% on .+\. This is your best so far\.$/);
  assert.match(await page.textContent('[data-mock-report] .ready-rows'), /more than last time/);
  // The practice page shows the mock against its pass mark.
  await page.click('[data-mock-rerun]');
  await page.waitForSelector('[data-live] .option');
  assert.equal(new URL(page.url()).pathname, '/practice');
  assert.equal(await page.textContent('.session-pos'), 'Question 1 of 1');
  await page.click('.session-bar button');
  assert.match(await page.textContent('[data-mock-last="mock-b"]'), /Passed\s*Last: 80% on .+\. Best: 80%, this one\./);
});

test('on a phone the mock keeps Next under the thumb and nothing scrolls sideways', { skip }, async t => {
  const { page } = await begin(t, PHONE);
  // A page wider than the phone's screen would be shown zoomed out, so the window's width tells.
  const fits = () => page.evaluate(() => {
    const box = document.querySelector('[data-mock-next]').getBoundingClientRect();
    return [box.top >= innerHeight / 2 && box.bottom <= innerHeight, innerWidth === screen.width && document.documentElement.scrollWidth <= screen.width];
  });
  assert.deepEqual(await fits(), [true, true]);
  await page.tap('[data-live] .option-pick');
  await page.tap('[data-mock-next]');
  assert.equal(await page.textContent('[data-mock-pos]'), 'Question 2 of 5');
  assert.deepEqual(await fits(), [true, true]);
  // Ruling out has a control of its own, since a phone has no Shift key.
  await page.tap('[data-live] .strike');
  assert.equal(await page.$$eval('[data-live] .option.struck', rows => rows.length), 1);
});

test('a source that is one long address does not widen the report on a phone', { skip }, async t => {
  const address = `https://example.test/${'a'.repeat(140)}.pdf`;
  const mocks = ['d1/m1-integer', 'd1/m1-min-length', 'd1/m1-overlap', 'd1/m1-required', 'd2/m2-exit-status', 'd2/m2-redirect', 'd2/m2-set-e'];
  const { page } = await begin(t, {
    ...PHONE,
    edit: async ({ root, read, write }) => {
      for (const name of mocks) await write(`questions/${name}.yaml`, (await read(`questions/${name}.yaml`)).replace(/^( {2}- url: ).*$/m, `$1${address}`));
      // The app serves the questions Git tracks, as they are in its index.
      git(root, 'add', '-A');
    },
  });
  await page.tap('[data-mock-submit]');
  // Longer than a double tap, which is one decision, not two.
  await page.waitForTimeout(600);
  await page.tap('[data-mock-submit]');
  await page.waitForSelector('.report-head');
  await page.tap('.missed-q > summary');
  assert.match(await page.textContent('.missed-q[open] .source'), /example\.test\/a{140}\.pdf/);
  assert.equal(await page.evaluate(() => innerWidth === screen.width && document.documentElement.scrollWidth <= screen.width), true);
});

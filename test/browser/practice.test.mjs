import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { loadCourse } from '../../lib/course.mjs';
import { loadQuestions } from '../../lib/questions.mjs';
import { DEMO } from '../helpers.mjs';
import { closeBrowser, openPage, PHONE, skip } from './helpers.mjs';

after(closeBrowser);

const DAY = 864e5;
const demo = (await loadQuestions(await loadCourse(DEMO))).questions;
const practised = [...demo.values()].filter(q => q.pool === 'practice');
let made = 0;
/** An answer to a demo question some days ago, as the log keeps it. */
const answered = (qid, daysAgo, correct = true, more = {}) =>
  ({ eid: `t-${String(++made).padStart(8, '0')}`, qid, qhash: demo.get(qid).hash, ts: new Date(Date.now() - daysAgo * DAY).toISOString(), correct, mode: 'practice', ...more });

// For tests that click from page to page. The app's page-to-page transition is sometimes cancelled
// by Chromium when a robot clicks the moment a page has loaded, and that is reported as an error in
// the page; without motion there is no transition to cancel.
const STILL = { reducedMotion: 'reduce' };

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
/** Answers the question on the sheet and waits for the verdict. */
const answer = async (page, right = true, key = 'Enter') => {
  await choose(page, right);
  await page.keyboard.press(key);
  await page.waitForSelector('.q-actions.answered');
};
/** What the sheet shows: where in the session, which question, and its options in order. */
const place = page => page.evaluate(() => ({
  pos: document.querySelector('.session-pos').textContent,
  question: document.querySelector('[data-live]').closest('[data-question]').dataset.question,
  order: [...document.querySelectorAll('[data-live] .option')].map(row => row.dataset.option).join(' '),
}));
/** The answers in the log on this machine, once `count` of them have arrived. */
const logged = async (page, file, count = 1) => {
  for (let i = 0; i < 60; i++) {
    const rows = (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    if (rows.length >= count) return rows;
    await page.waitForTimeout(50);
  }
  throw new Error(`fewer than ${count} answers were saved`);
};
/** True on a phone when nothing is wider than its screen (a wider page would be shown zoomed out). */
const fitsScreen = page => page.evaluate(() => innerWidth === screen.width && document.documentElement.scrollWidth <= screen.width);
/** True when the element is wholly inside the window. */
const inWindow = (page, selector) => page.$eval(selector, node => {
  const box = node.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
});

test('a lesson link starts a session of that lesson, and an answer reaches the log', { skip }, async t => {
  const { page, reviews } = await openPage(t, '/read/docs/20-shell-scripts.md', STILL);
  assert.equal(await page.textContent('.lesson-practice-line'), '3 questions on what you have just read. None answered yet.');
  await page.click('.lesson-practice a.button');
  await page.waitForSelector('[data-card] .option');
  assert.match(await page.textContent('[data-card]'), /Question 1 of 3/);
  // The link said "go"; the address no longer does, so a reload offers this session instead of a new one.
  assert.doesNotMatch(page.url(), /go=1/);
  await page.keyboard.press('a');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.verdict');
  await logged(page, reviews);
});

test('the overview offers what one press can start, each with its real count', { skip }, async t => {
  const events = [answered('d2-arg-count', 5), answered('d2-exit-two', 3, false), answered('d1-enum', 0.01)];
  const { page } = await openPage(t, '/practice', { events });
  assert.equal(await page.textContent('.choice-main .choice-title'), '2 due for review');
  assert.equal(await page.textContent('[data-choices] [data-main]'), 'Review all 2');
  assert.deepEqual(await page.$$eval('.choice-list .choice', rows => rows.map(r => `${r.querySelector('.choice-n').textContent} ${r.querySelector('.choice-name').textContent}`)),
    ['1 missed, to win back', '6 new to you'], 'two answers are too few to name a weakest task');
  assert.equal(await page.textContent('[data-where-sum]'), 'You have seen 3 of 9 questions and know 2. You have not taken a mock exam yet; the pass mark is 72%.');
  assert.equal(await page.$('[data-practice] select'), null, 'nothing to fill in before a session');
  // Each part of the exam is a row to press, with its weight and its task statements a fold away.
  assert.match(await page.textContent('[data-scope="domain:d1"]'), /Tool design\s*60% of the exam/);
  await page.click('[data-scope="domain:d2"] summary');
  assert.match(await page.textContent('[data-scope="domain:d2"] .where-sub'), /2\.1/);
  // "Missed" turns every row into what there is to win back there; an empty one can't be pressed.
  await page.click('[data-kind] label:has(input[value="missed"])');
  assert.equal(await page.textContent('[data-scope="domain:d2"] .where-go'), '1 to win back');
  assert.equal(await page.isDisabled('[data-scope="domain:d1"] .where-go'), true);
  await page.click('[data-scope="domain:d2"] .where-go');
  await page.waitForSelector('[data-live] .option');
  assert.deepEqual(await place(page).then(p => [p.pos, p.question]), ['Question 1 of 1', 'd2-exit-two']);
});

test('the weakest task statement is named once three of its questions are answered', { skip }, async t => {
  const events = [answered('d2-arg-count', 0.03), answered('d2-exit-two', 0.02, false), answered('d2-usage-stderr', 0.01)];
  const { page } = await openPage(t, '/practice', { events });
  const last = page.locator('.choice-list .choice').last();
  assert.match(await last.textContent(), /2\.1.*is your weakest task statement.*you know 2 of 3/);
});

test('an empty record is invited to start, and a finished one is told when the next review is', { skip }, async t => {
  const fresh = await openPage(t, '/practice');
  assert.equal(await fresh.page.textContent('.choice-main .choice-title'), '9 questions to practise');
  assert.equal(await fresh.page.textContent('[data-choices] [data-main]'), 'Try all 9');
  assert.equal(await fresh.page.isHidden('[data-streak-box]'), true, 'no streak to show yet');
  const done = await openPage(t, '/practice', { events: practised.map(q => answered(q.id, 0.01)) });
  assert.equal(await done.page.textContent('.choice-main .choice-title'), 'Nothing is due');
  assert.match(await done.page.textContent('.choice-lede'), /You know every question here\. The next review is tomorrow\./);
  assert.equal(await done.page.textContent('[data-choices] [data-main]'), 'Practise anyway');
});

test('a hands-on exam has rows without weights or a pass mark, and no pace at the end', { skip }, async t => {
  const { page } = await openPage(t, '/practice', {
    edit: async ({ read, write }) => write('course.yaml', (await read('course.yaml'))
      .replace(/^ {2}questions: 20.*\n/m, '')
      .replace(/^ {2}passing:.*\n(?: {4}.*\n)*/m, '')
      .replace(/^ {4}weight: .*\n/gm, '')
      .replace(/^ {2}- (?:id: mock-b|\{id: mock-b).*\n(?: {4}.*\n)*/m, '')
      .replace(/, mock-b\]/, ']')),
  });
  assert.match(await page.textContent('[data-scope="domain:d1"]'), /Tool design/);
  assert.doesNotMatch(await page.textContent('[data-practice]'), /of the exam|pass mark|null|undefined|NaN/);
  await page.click('[data-choices] [data-main]');
  await page.waitForSelector('[data-live] .option');
  await answer(page);
  await page.click('.session-bar button');
  assert.match(await page.textContent('.end'), /1 of 1 right/);
  assert.equal(await page.$('.end .pace'), null);
});

test('the verdict and Next are in view the moment an answer is checked, and the page does not move', { skip }, async t => {
  const { page } = await openPage(t, '/practice?domain=d1&count=5&go=1', PHONE);
  await page.waitForSelector('[data-live] .option');
  for (const step of [1, 2]) {
    assert.equal(await inWindow(page, '.stem'), true, `question ${step} opens with its stem in view`);
    await choose(page, step === 1);
    const before = await page.evaluate(() => scrollY);
    await page.tap('[data-check]');
    await page.waitForSelector('.q-actions.answered');
    assert.equal(await page.evaluate(() => scrollY), before, 'checking an answer leaves the page where it was');
    assert.equal(await inWindow(page, '.verdict'), true);
    assert.equal(await inWindow(page, '.q-actions [data-main]'), true);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Next questionEnter');
    assert.equal(await fitsScreen(page), true, 'nothing to scroll sideways');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-live] .option');
  }
  assert.equal(await page.textContent('.session-pos'), 'Question 3 of 5');
  assert.deepEqual(await page.$$eval('.session-bar .pip', pips => pips.map(p => p.className.replace('pip', '').trim())), ['right', 'wrong', 'at', '', '']);
});

test('G checks an answer as a guess, and a right guess comes back tomorrow', { skip }, async t => {
  const { page, reviews } = await openPage(t, '/practice?lesson=docs%2F20-shell-scripts.md&go=1');
  await page.waitForSelector('[data-live] .option');
  assert.match(await page.textContent('.q-hint'), /A right guess comes back tomorrow/);
  assert.equal(await page.isDisabled('[data-guess]'), true, 'nothing to guess before an answer is chosen');
  await answer(page, true, 'g');
  assert.match(await page.textContent('.verdict'), /Right, by a guess\. It comes back tomorrow, to make sure\./);
  assert.equal(await page.getAttribute('.verdict', 'role'), 'status', 'said to a screen reader as it lands');
  const [event] = await logged(page, reviews);
  assert.deepEqual([event.correct, event.guess, event.mode], [true, true, 'practice']);
  // A plain right answer carries no guess, as before.
  await page.keyboard.press('Enter');
  await answer(page);
  assert.match(await page.textContent('.verdict'), /^Right\. It comes back tomorrow\.$/);
  assert.equal((await logged(page, reviews, 2))[1].guess, undefined);
});

test('an option can be ruled out by its control, Shift and its letter, or a right click, and still be chosen', { skip }, async t => {
  const { page } = await openPage(t, '/practice?lesson=docs%2F20-shell-scripts.md&go=1');
  await page.waitForSelector('[data-live] .option');
  const struck = () => page.$$eval('[data-live] .option.struck', rows => rows.map(r => r.dataset.letter).join(''));
  await page.keyboard.press('Shift+B');
  assert.equal(await struck(), 'B');
  assert.equal(await page.getAttribute('[data-letter="B"] .strike', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('[data-letter="B"] .strike', 'aria-label'), 'Bring back B');
  assert.match(await page.textContent('[data-letter="B"] .option-text'), /\(ruled out\)$/);
  await page.click('[data-letter="C"] .strike');
  await page.click('[data-letter="D"] input', { button: 'right' });
  assert.equal(await struck(), 'BCD');
  await page.keyboard.press('Shift+C');
  assert.equal(await struck(), 'BD');
  // Ruling out is a note to yourself, never a lock: choosing a struck option brings it back.
  assert.equal(await page.isDisabled('[data-check]'), true);
  await page.keyboard.press('b');
  assert.equal(await struck(), 'D');
  assert.equal(await page.isChecked('[data-letter="B"] input'), true);
  assert.equal(await page.isDisabled('[data-check]'), false);
});

test('a choose-two question says how many are left to pick', { skip }, async t => {
  const { page } = await openPage(t, '/practice', { events: practised.filter(q => q.id !== 'd1-strict-choose-two').map(q => answered(q.id, 0.01)) });
  await page.click('[data-choices] [data-main]');
  await page.waitForSelector('[data-live].multi .option');
  const says = () => page.evaluate(() => [document.querySelector('.pick').textContent, document.querySelector('.pick-left').textContent, document.querySelector('[data-check] span').textContent]);
  assert.deepEqual(await says(), ['Choose two', '', 'Pick two']);
  await page.keyboard.press('a');
  assert.deepEqual(await says(), ['Choose two', '1 picked, one more to pick', 'Pick one more']);
  assert.equal(await page.isDisabled('[data-check]'), true);
  await page.keyboard.press('b');
  assert.deepEqual(await says(), ['Choose two', 'both picked', 'Check answer']);
  await page.keyboard.press('c');
  assert.deepEqual(await says(), ['Choose two', '3 picked: one too many', 'One too many']);
  assert.equal(await page.isDisabled('[data-check]'), true);
});

test('the end of a session shows what was missed, and practising it again does not move it up', { skip }, async t => {
  const { page, reviews } = await openPage(t, '/practice?lesson=docs%2F20-shell-scripts.md&go=1');
  await page.waitForSelector('[data-live] .option');
  for (const right of [false, true, false]) {
    await answer(page, right, right ? 'g' : 'Enter');
    await page.keyboard.press('Enter');
  }
  await page.waitForSelector('.end');
  assert.equal(await page.textContent('.session-score'), '1 of 3 right, 1 by a guess');
  assert.equal(await page.textContent('.end-block h3'), 'Missed or guessed (3)');
  assert.deepEqual(await page.$$eval('.end .missed-tag', tags => tags.map(tag => tag.textContent)), ['missed', 'guessed', 'missed']);
  // Folded until asked for: the question with your answer, the right one, why, and the lesson.
  assert.equal(await page.isVisible('.end .missed-q .explain'), false);
  await page.click('.end .missed-q summary');
  for (const part of [/Your answer/, /Right answer/, /Read: 20: Scripts that fail well/]) assert.match(await page.textContent('.end .missed-q[open]'), part);
  assert.match(await page.textContent('.returns-list'), /3 tomorrow/);
  assert.match(await page.textContent('.end .pace'), /a question\. The exam allows 90 seconds/);
  // The same three again, now: all right this time, and all still due tomorrow.
  assert.equal(await page.textContent('[data-rerun]'), 'Practise the 3 I missed or guessed again now');
  await page.click('[data-rerun]');
  await page.waitForSelector('[data-live] .option');
  assert.equal(await page.textContent('.session-pos'), 'Question 1 of 3');
  for (let i = 0; i < 3; i++) {
    await answer(page);
    assert.match(await page.textContent('.verdict'), /It comes back tomorrow\./);
    await page.keyboard.press('Enter');
  }
  await page.waitForSelector('.end');
  assert.equal(await page.textContent('.session-title'), 'Done: what you missed or guessed');
  assert.match(await page.textContent('.session-score'), /3 of 3 right\. Nothing missed\./);
  assert.match(await page.textContent('.returns-list'), /3 tomorrow/);
  assert.equal((await logged(page, reviews, 6)).length, 6);
  await page.click('[data-leave]');
  assert.equal(await page.isVisible('[data-choices]'), true);
  assert.equal(await page.isHidden('[data-card]'), true);
});

test('a reload goes on with the session: the same questions, place and order of options', { skip }, async t => {
  const { page } = await openPage(t, '/practice', STILL);
  await page.click('[data-count] label:has(input[value="5"])');
  await page.click('[data-choices] [data-main]');
  await page.waitForSelector('[data-live] .option');
  await answer(page);
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-live] .option');
  const before = await place(page);
  assert.equal(before.pos, 'Question 2 of 5');
  // A reload goes on with it; coming from another page, the overview offers it.
  await page.reload();
  await page.waitForSelector('[data-live] .option');
  assert.deepEqual(await place(page), before);
  await page.goto(new URL('/', page.url()).href);
  await page.goto(new URL('/practice', page.url()).href);
  assert.equal(await page.textContent('.choice-main .choice-title'), 'Question 2 of 5 is waiting');
  assert.match(await page.textContent('.choice-lede'), /A session, started a moment ago: 1 of 1 right so far\./);
  // The dashboard knows about it too.
  await page.goto(new URL('/', page.url()).href);
  await page.click('[data-card-next] a:has-text("Pick up where you left off")');
  await page.waitForSelector('[data-live] .option');
  assert.deepEqual(await place(page), before);
  assert.doesNotMatch(page.url(), /#resume/);
  // Letting it go is one press, and then the overview offers what it would have.
  await page.goto(new URL('/', page.url()).href);
  await page.goto(new URL('/practice', page.url()).href);
  await page.click('[data-discard]');
  assert.equal(await page.textContent('.choice-main .choice-title'), '8 new to you');
  assert.equal(await page.evaluate(() => localStorage.getItem('cf.demo.session')), null);
});

/** Every width and text size in which the page would have to be scrolled sideways. */
const tooWide = async page => {
  const bad = [];
  for (const size of ['', 'large']) {
    await page.evaluate(s => (s ? (document.documentElement.dataset.text = s) : delete document.documentElement.dataset.text), size);
    for (const width of [320, 360, 390, 600, 740, 768, 800, 900, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const need = await page.evaluate(() => document.documentElement.scrollWidth);
      if (need > width) bad.push(`${width} ${size}: ${need}`);
    }
  }
  return bad;
};

test('the course page, practice and a mock fit every width, with larger text too', { skip }, async t => {
  const { page } = await openPage(t, '/', { ...STILL, events: [answered('d1-enum', 2)] });
  for (const path of ['/', '/practice', '/mock/mock-b', '/practice?go=1&count=5']) {
    await page.goto(new URL(path, page.url()).href);
    assert.deepEqual(await tooWide(page), [], path);
  }
});

test('without motion a question opens under the header, and an option chosen by its key is in view', { skip }, async t => {
  const { page } = await openPage(t, '/practice?go=1&count=5', { ...STILL, viewport: { width: 1024, height: 480 } });
  await page.waitForSelector('[data-live] .option');
  const clear = selector => page.$eval(selector, node => {
    const box = node.getBoundingClientRect();
    return [box.top >= document.querySelector('.site').getBoundingClientRect().bottom - 1, box.bottom <= document.querySelector('.q-actions').getBoundingClientRect().top + 1];
  });
  assert.equal((await clear('.session-bar'))[0], true);
  for (const key of ['c', 'a']) {
    await page.keyboard.press(key);
    assert.deepEqual(await clear('[data-live] .option:has(input:checked) .option-key'), [true, true], `option ${key}`);
  }
});

test('a running drill timer stays off the buttons of a session and of the phone\'s bar', { skip }, async t => {
  const { page } = await openPage(t, '/practice', { ...STILL, ...PHONE });
  // The pill as the timer draws it.
  await page.evaluate(() => {
    const pill = document.createElement('aside');
    pill.className = 'timer-pill';
    pill.textContent = 'Drill 01 03:12';
    document.body.append(pill);
  });
  const [pill, bar] = await page.evaluate(() => ['.timer-pill', '.dock'].map(s => document.querySelector(s).getBoundingClientRect().toJSON()));
  assert.equal(pill.bottom <= bar.top, true);
  await page.click('[data-choices] [data-main]');
  await page.waitForSelector('[data-live] .option');
  assert.equal(await page.isVisible('.timer-pill'), false);
});

test('a double-click on Check answer leaves the explanation up', { skip }, async t => {
  const { page } = await openPage(t, '/practice?count=5&go=1', STILL);
  await page.waitForSelector('[data-live] .option');
  await choose(page);
  await page.dblclick('[data-check]');
  await page.waitForTimeout(100);
  assert.equal(await page.isVisible('.q-actions.answered .verdict'), true);
  assert.match(await page.textContent('.session-pos'), /Question 1 of 5/);
});

test('answers given in two tabs are all kept', { skip }, async t => {
  const { page } = await openPage(t, '/practice', STILL);
  const second = await page.context().newPage();
  await second.goto(page.url());
  for (const tab of [page, second]) {
    await tab.click('[data-choices] [data-main]');
    await tab.waitForSelector('[data-live] .option');
    await answer(tab);
  }
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cf.demo.reviews')).length), 2);
});

test('nothing is answered or left by a key or a click meant for the screen before', { skip }, async t => {
  const { page, reviews } = await openPage(t, '/practice?lesson=docs%2F20-shell-scripts.md&count=1&go=1', STILL);
  await page.waitForSelector('[data-live] .option');
  await answer(page);
  // A double-click on "See how it went" shows how it went, and does not press what appears there.
  await page.dblclick('.q-actions [data-main]');
  await page.waitForSelector('.session-title');
  await page.waitForTimeout(100);
  assert.equal(await page.isVisible('.session-title'), true);
  // G answers a question; at the end there is none.
  await page.keyboard.press('g');
  assert.equal((await logged(page, reviews)).length, 1);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('cf.demo.reviews')).length), 1);
});

test('a browser that cannot save says so, and it stays said', { skip }, async t => {
  const { page } = await openPage(t, '/practice', STILL);
  await page.evaluate(() => (Storage.prototype.setItem = () => { throw new Error('full'); }));
  await page.click('[data-choices] [data-main]');
  await page.waitForSelector('[data-live] .option');
  await answer(page);
  // In sight during the session, over everything, until it is read.
  assert.equal(await inWindow(page, '[data-unsaved]'), true);
  await page.click('[data-unsaved] button');
  await page.click('.session-bar button');
  await page.click('[data-leave]');
  assert.match(await page.textContent('[data-unsaved]'), /This browser can't save/);
});

test('the dashboard card and the end of a lesson say what is due and start it', { skip }, async t => {
  const events = [answered('d2-arg-count', 5), answered('d2-exit-two', 3, false), answered('d2-usage-stderr', 0.01)];
  const { page } = await openPage(t, '/', { events, ...STILL });
  assert.equal(await page.textContent('[data-card-next] .choice-title'), '2 due for review');
  assert.doesNotMatch(await page.textContent('[data-practice-summary]'), /null|undefined/);
  assert.equal(await page.getAttribute('[data-card-next] a.button', 'href'), '/practice?kind=due&count=10&go=1');
  await page.goto(new URL('/read/docs/20-shell-scripts.md', page.url()).href);
  assert.equal(await page.textContent('.lesson-practice-line'), 'You know 2 of 3. 2 reviews are due.');
  assert.deepEqual(await page.$$eval('.lesson-practice a', links => links.map(a => a.textContent)), ['Review the 2 that are due', 'Practise this lesson']);
  await page.click('.lesson-practice a.button');
  await page.waitForSelector('[data-live] .option');
  assert.equal(await page.textContent('.session-pos'), 'Question 1 of 2');
});

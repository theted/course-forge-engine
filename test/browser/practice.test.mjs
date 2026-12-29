import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { closeBrowser, openPage, skip } from './helpers.mjs';

after(closeBrowser);

test('a lesson link starts a session of that lesson, and an answer reaches the log', { skip }, async t => {
  const { page, reviews } = await openPage(t, '/read/docs/20-shell-scripts.md');
  await page.click('.lesson-practice a.button');
  await page.waitForSelector('[data-card] .option');
  assert.match(await page.textContent('[data-card]'), /Question 1 of 3/);
  await page.keyboard.press('a');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.verdict');
  await assert.doesNotReject(async () => {
    for (let i = 0; !(await readFile(reviews, 'utf8')).trim(); i++) {
      if (i > 40) throw new Error('no answer was saved');
      await page.waitForTimeout(50);
    }
  });
});

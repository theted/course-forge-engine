// The study app in a real browser. Uses a Chrome or Chromium that is already installed (CHROME_PATH, or
// one of the usual places); without one the tests are skipped, so `npm test` needs none.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startStudy } from '../../study/server.mjs';
import { demoCourse } from '../helpers.mjs';

export const CHROME = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path)) ?? null;
export const skip = CHROME ? false : 'no Chrome or Chromium found (set CHROME_PATH)';

let browser = null;
export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

/**
 * The demo course's study app with a page open on `path`, past the welcome page. `edit` may change the
 * course's files first. Fails the test on any error in the page. Returns {page, app, root, reviews}.
 */
export const openPage = async (t, path = '/', { edit = null, events = [], ...context } = {}) => {
  const root = await demoCourse(t);
  await edit?.({ root, read: file => readFile(join(root, file), 'utf8'), write: (file, text) => writeFile(join(root, file), text) });
  const reviews = join(root, 'reviews.jsonl');
  await writeFile(reviews, events.map(e => JSON.stringify(e) + '\n').join(''));
  const app = await startStudy({ root, port: 0, file: join(root, 'progress.tsv'), reviews });
  browser ??= await chromium.launch({ executablePath: CHROME });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...context });
  const page = await ctx.newPage();
  const errors = [];
  // Leaving a page during its view transition makes the browser report the cancelled transition: not our error.
  page.on('pageerror', e => { if (!/transition/i.test(e.message)) errors.push(e.message); });
  t.after(async () => {
    await ctx.close();
    await app.close();
    if (errors.length) throw new Error(`errors in the page: ${errors.join('; ')}`);
  });
  await page.goto(`${app.origin}/start`);
  await page.goto(app.origin + path);
  return { page, app, root, reviews };
};

/** Closes the shared browser: call it in an `after` hook of each test file. */
export const closeBrowser = async () => {
  await browser?.close();
  browser = null;
};

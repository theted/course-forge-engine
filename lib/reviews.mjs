// The answer log on this machine: one JSON event per line, appended, never rewritten. The browser
// keeps its own copy in localStorage; the two merge by event id (export from one, import in the other).
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mergeEvents, validEvent } from '../study/public/practice.mjs';

/** COURSE_REVIEWS, else ~/.course-forge/<slug>/reviews.jsonl. */
export const reviewsFile = course =>
  process.env.COURSE_REVIEWS || join(homedir(), '.course-forge', course.slug, 'reviews.jsonl');

/** Reads the log. A missing file is an empty log; unreadable lines are counted, not fatal. */
export const readReviews = async file => {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { events: [], bad: 0 };
    throw e;
  }
  const events = [];
  let bad = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (validEvent(e)) events.push(e);
      else bad++;
    } catch {
      bad++;
    }
  }
  return { events: mergeEvents(events), bad };
};

/** Appends the events this log doesn't hold yet. Returns how many were added. /dev/null keeps nothing. */
export const addReviews = async (file, events) => {
  if (file === '/dev/null') return 0;
  const { events: existing } = await readReviews(file);
  const known = new Set(existing.map(e => e.eid));
  const fresh = mergeEvents(events).filter(e => !known.has(e.eid));
  if (!fresh.length) return 0;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, fresh.map(e => JSON.stringify({ eid: e.eid, qid: e.qid, qhash: e.qhash, ts: e.ts, correct: e.correct, mode: e.mode, ...(e.guess ? { guess: true } : {}) }) + '\n').join(''));
  return fresh.length;
};

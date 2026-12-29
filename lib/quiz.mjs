// Question practice in the terminal: `course quiz`, `course mock <id>` and `course reviews`. Answers go
// to the same append-only log the study app can import, so the terminal and the browser share boxes.
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { CourseError } from './course.mjs';
import { assembleForms } from './mockform.mjs';
import { progressFile, recordProgress } from './progress.mjs';
import { loadQuestions } from './questions.mjs';
import { addReviews, readReviews, reviewsFile } from './reviews.mjs';
import { isCorrect, newEvent, practiceSet, readiness, reviewPool, reviewState, scoreForm, seeded, shuffle, tally, validEvent } from '../study/public/practice.mjs';

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
// Keeps the authored order: shuffle() with this swaps every item with itself.
const IN_ORDER = () => 0.999999;

/** Markdown to terminal text: no emphasis markers, links as their text. Code stays in backticks. */
export const plain = md => md.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s*\n\s*/g, ' ').trim();

// What ask() resolves to when its time limit ran out before the learner answered.
const TIME_UP = Symbol('time up');

const lineReader = input => {
  const rl = createInterface({ input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  return {
    // With limitMs, resolves TIME_UP once it passes, without waiting for a line.
    async ask(prompt, { limitMs } = {}) {
      process.stdout.write(prompt);
      let timer;
      const next = lines.next();
      const raced = limitMs === undefined ? next : Promise.race([next, new Promise(resolve => { timer = setTimeout(resolve, limitMs, TIME_UP); })]);
      const result = await raced.finally(() => clearTimeout(timer));
      if (result === TIME_UP) {
        process.stdout.write('\n');
        return TIME_UP;
      }
      if (result.done) {
        process.stdout.write('\n');
        return null;
      }
      return result.value.trim();
    },
    close: () => rl.close(),
  };
};

const flag = (args, name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  args.splice(i, 1);
  return true;
};
const option = (args, name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined) throw new CourseError(`${name} needs a value`);
  args.splice(i, 2);
  return value;
};

const domainName = (course, id) => course.domains.find(d => d.id === id)?.name ?? id;

// Asks one question. Returns the chosen option ids, [] for a skip, null to stop, or TIME_UP when `limitMs` ran out.
const ask = async (reader, q, order, { header, limitMs, onGuess }) => {
  console.log(`\n${header}`);
  console.log(plain(q.stem));
  order.forEach((o, i) => console.log(`  ${String.fromCharCode(65 + i)}) ${plain(o.text)}`));
  const last = String.fromCharCode(64 + order.length);
  const how = `${q.select === 1 ? `Choose one (A-${last})` : `Choose ${NUMBER_WORDS[q.select] ?? q.select} (like A,C)`}${onGuess ? ', with ? if you guess' : ''}`;
  for (;;) {
    const answer = await reader.ask(`${how}, Enter to skip, q to stop: `, { limitMs });
    if (answer === TIME_UP) return TIME_UP;
    if (answer === null || /^q(uit)?$/i.test(answer)) return null;
    if (answer === '') return [];
    const guess = Boolean(onGuess) && /\?$/.test(answer);
    const letters = answer.replace(/\?$/, onGuess ? '' : '?').toUpperCase().split(/[\s,]+/).filter(Boolean);
    const indexes = letters.map(l => l.charCodeAt(0) - 65);
    if (letters.some(l => l.length !== 1) || indexes.some(i => i < 0 || i >= order.length) || new Set(indexes).size !== q.select) {
      console.log(`  Answer with ${q.select === 1 ? 'one letter' : `${q.select} different letters`} from A to ${last}.`);
      continue;
    }
    if (guess) onGuess();
    return indexes.map(i => order[i].id);
  }
};

const explain = (q, order, chosen, scenarios) => {
  const right = isCorrect(q, chosen);
  const letters = ids => order.map((o, i) => (ids.includes(o.id) ? String.fromCharCode(65 + i) : null)).filter(Boolean).join(', ');
  console.log(right ? '  Correct.' : `  Not quite: the answer is ${letters(q.options.filter(o => o.correct).map(o => o.id))}.`);
  order.forEach((o, i) => {
    const mark = o.correct ? '✓' : chosen.includes(o.id) ? '✗' : ' ';
    console.log(`  ${mark} ${String.fromCharCode(65 + i)}) ${plain(o.why)}`);
  });
  if (q.trap) console.log(`  Exam trap: ${plain(q.trap)}`);
  if (q.apiDrift) console.log(`  Today: ${plain(q.apiDrift)}`);
  if (q.lesson) console.log(`  Read: ${q.lesson}`);
  for (const s of q.sources) console.log(`  Source: ${s.url}`);
  if (q.scenario && scenarios.has(q.scenario)) console.log(`  Scenario: ${scenarios.get(q.scenario).path}`);
  return right;
};

const scenarioIntro = (q, scenarios, shown) => {
  if (!q.scenario || shown.has(q.scenario)) return;
  shown.add(q.scenario);
  const s = scenarios.get(q.scenario);
  if (s) console.log(`\n${s.title} (read it in ${s.path})`);
};

const bankOrFail = async course => {
  const bank = await loadQuestions(course);
  if (bank.problems.length)
    console.error(`${bank.problems.length} question file${bank.problems.length === 1 ? ' has' : 's have'} problems and ${bank.problems.length === 1 ? 'is' : 'are'} left out (bin/course audit lists them).`);
  if (!bank.questions.size) throw new CourseError('This course has no questions yet (questions/<domain>/<id>.yaml).');
  return bank;
};

/** course quiz [DOMAIN|TASK|LESSON] [--due | --missed | --new] [--n N] [--in-order] */
export const quizCommand = async (course, argv, { input = process.stdin } = {}) => {
  const args = [...argv];
  const kinds = ['due', 'missed', 'new'].filter(k => flag(args, `--${k}`));
  if (kinds.length > 1) throw new CourseError(`--${kinds.join(' and --')}: choose one`);
  const kind = kinds[0] ?? 'mixed';
  const inOrder = flag(args, '--in-order');
  const count = Number(option(args, '--n') ?? 10);
  if (!Number.isInteger(count) || count < 1) throw new CourseError('--n: how many questions, 1 or more');
  const [scope] = args;
  const lesson = /^\d\d$/.test(scope ?? '') && course.modules.some(m => m.docs.includes(scope));
  if (scope && !lesson && !course.domains.some(d => d.id === scope) && !course.tasks.has(scope))
    throw new CourseError(`${scope} is neither a domain (${course.domains.map(d => d.id).join(', ')}) nor a task statement, nor a lesson's number`);
  const bank = await bankOrFail(course);
  const file = reviewsFile(course);
  const all = [...bank.questions.values()];
  const states = reviewState((await readReviews(file)).events, all);
  const practice = reviewPool(all, states);
  const filter = q => !scope || q.domain === scope || q.task === scope || (lesson && q.lesson?.startsWith(`docs/${scope}-`));
  const set = practiceSet(practice, states, { count, kind, filter, random: inOrder ? IN_ORDER : Math.random });
  if (!set.length) {
    console.log({ due: 'Nothing is due. Come back later, or practise without --due.', missed: 'Nothing to win back: you got each one right on the last try.', new: 'You have seen every question here.' }[kind] ?? 'No practice questions match.');
    return 0;
  }
  const reader = lineReader(input);
  const shown = new Set();
  let answered = 0, right = 0;
  try {
    for (const [i, q] of set.entries()) {
      const s = states.get(q.id);
      const status = s.seen ? `box ${s.box}` : 'new';
      scenarioIntro(q, bank.scenarios, shown);
      const order = shuffle(q.options, inOrder ? IN_ORDER : Math.random);
      let guess = false;
      const chosen = await ask(reader, q, order, { onGuess: () => { guess = true; }, header: `Question ${i + 1} of ${set.length} · ${domainName(course, q.domain)} · task ${q.task} · ${status}` });
      if (chosen === null) break;
      if (!chosen.length) {
        console.log('  Skipped: it comes back in a later round.');
        continue;
      }
      const ok = explain(q, order, chosen, bank.scenarios);
      answered++;
      if (ok) right++;
      // Each answer is saved at once, so stopping early keeps what was done.
      if (guess && ok) console.log('  A right guess comes back tomorrow, like a miss.');
      await addReviews(file, [newEvent(q, ok, 'practice', new Date(), { guess })]);
    }
  } finally {
    reader.close();
  }
  const after = reviewState((await readReviews(file)).events, all);
  const { due, fresh } = tally(reviewPool(all, after), after);
  console.log(`\n${answered} answered, ${right} right. ${due} due for review now, ${fresh} not seen yet.`);
  return 0;
};

/** course mock ID [--in-order]: a timed questions mock; a passing score records the mock as passed. */
export const mockCommand = async (course, argv, { input = process.stdin, now = () => Date.now() } = {}) => {
  const args = [...argv];
  const inOrder = flag(args, '--in-order');
  const [id] = args;
  const mock = course.mocks.find(m => m.id === id);
  if (!mock) throw new CourseError(`usage: bin/course mock ID, one of: ${course.mocks.filter(m => m.kind === 'questions').map(m => m.id).join(', ') || '(no questions mocks)'}`);
  if (mock.kind !== 'questions') throw new CourseError(`${id} is graded from your drills: bin/course check ${id}`);
  const bank = await bankOrFail(course);
  const { forms, problems } = assembleForms(course, bank);
  const form = forms.get(id);
  if (!form) throw new CourseError(`${id} has no form: ${problems.filter(p => p.startsWith(`${id}:`)).join('; ')}`);
  const items = form.items.map(qid => bank.questions.get(qid));
  console.log(`${mock.title}: ${items.length} questions in ${form.minutes} minutes. Answers are shown at the end; Enter skips, and you can't go back.`);
  const deadline = now() + form.minutes * 60_000;
  const reader = lineReader(input);
  const answers = {};
  const orders = new Map();
  const shown = new Set();
  let quit = false;
  try {
    for (const [i, q] of items.entries()) {
      const left = deadline - now();
      if (left <= 0) {
        console.log('\nTime is up. Submitting your answers.');
        break;
      }
      const order = shuffle(q.options, inOrder ? IN_ORDER : seeded(`${course.slug}/${id}/${q.id}`));
      orders.set(q.id, order);
      scenarioIntro(q, bank.scenarios, shown);
      const chosen = await ask(reader, q, order, { header: `Question ${i + 1} of ${items.length} · ${Math.ceil(left / 60_000)} min left`, limitMs: left });
      // An answer that arrives after the deadline is discarded: the mock submits at the deadline.
      if (chosen === TIME_UP || now() >= deadline) {
        console.log('\nTime is up. That answer came too late and is not counted; submitting the rest.');
        break;
      }
      if (chosen === null) {
        quit = true;
        break;
      }
      answers[q.id] = chosen;
    }
    if (quit) {
      // Ctrl-D closes the input, so there is nothing to answer with: that submits, as only an explicit `a` abandons.
      const answered = Object.keys(answers).length;
      let choice = 'submit';
      for (;;) {
        const reply = await reader.ask(`\nStopped with ${answered} of ${items.length} answered. Submit what you have for scoring, or abandon without recording anything? [s/a]: `);
        if (reply === null) break;
        if (/^s(ubmit)?$/i.test(reply)) choice = 'submit';
        else if (/^a(bandon)?$/i.test(reply)) choice = 'abandon';
        else continue;
        break;
      }
      if (choice === 'abandon') {
        console.log('Abandoned: nothing was scored or recorded.');
        return 1;
      }
    }
  } finally {
    reader.close();
  }
  const tasks = Object.fromEntries([...course.tasks.values()].map(t => [t.id, t.text]));
  const report = scoreForm({ exam: course.exam, domains: course.domains, tasks },
    items.map(q => ({ ...q, lessonUrl: q.lesson, lessonLabel: q.lesson })), answers);
  const pct = Math.round(report.raw * 100);
  console.log(`\nScore: ${report.correct} of ${report.total} (${pct}%).${report.scaled !== null ? ` Estimated scaled score: ${report.scaled} (pass mark ${course.exam.passing.score}).` : ''} ${report.passed ? 'Passed.' : 'Not passed yet.'}`);
  console.log('By domain (share of the exam):');
  for (const d of report.domains) console.log(`  ${d.id} ${d.name} (${d.weight}%): ${d.correct} of ${d.total}`);
  if (report.weakest.length) {
    console.log('Weakest task statements:');
    for (const t of report.weakest.slice(0, 5)) console.log(`  ${t.task} ${t.text} (${t.correct} of ${t.total})${t.lessons.length ? `: read ${t.lessons.map(l => l.url).join(', ')}` : ''}`);
  }
  if (report.missed.length) {
    console.log('\nWhat you missed:');
    for (const qid of report.missed) {
      const q = bank.questions.get(qid);
      const order = orders.get(qid) ?? q.options;
      console.log(`\n${plain(q.stem)}`);
      explain(q, order, answers[qid] ?? [], bank.scenarios);
    }
  }
  // Every question of the form counts in the score. For review, a question that was skipped is a miss
  // (box 1); one that was never reached is not, since nothing was learned about it.
  await addReviews(reviewsFile(course), items.filter(q => orders.has(q.id)).map(q => newEvent(q, isCorrect(q, answers[q.id] ?? []), 'mock')));
  if (report.passed && (await recordProgress(course, progressFile(course), id, 'pass'))) console.log(`\nRecorded ${id} as passed.`);
  return report.passed ? 0 : 1;
};

/** course reviews [status] | export [FILE] | import FILE */
export const reviewsCommand = async (course, [sub = 'status', path]) => {
  const file = reviewsFile(course);
  const { events, bad } = await readReviews(file);
  if (sub === 'export') {
    const text = JSON.stringify({ course: course.slug, events }, null, 1) + '\n';
    if (path) await writeFile(path, text);
    else process.stdout.write(text);
    if (path) console.log(`Wrote ${events.length} answers to ${path}.`);
    return 0;
  }
  if (sub === 'import') {
    if (!path) throw new CourseError('usage: bin/course reviews import FILE (an export from the study app or another machine)');
    let data;
    try {
      data = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      throw new CourseError(`${path}: not a reviews export (${e.message})`);
    }
    if (data?.course !== course.slug) throw new CourseError(`${path} is an export for ${JSON.stringify(data?.course)}, not ${course.slug}`);
    const list = Array.isArray(data.events) ? data.events : [];
    const added = await addReviews(file, list);
    const skipped = list.filter(e => !validEvent(e)).length;
    console.log(`Imported ${added} new answer${added === 1 ? '' : 's'} into ${file}${skipped ? `; ${skipped} malformed entries skipped` : ''}.`);
    return 0;
  }
  if (sub !== 'status') throw new CourseError('usage: bin/course reviews [status | export [FILE] | import FILE]');
  const bank = await loadQuestions(course);
  const all = [...bank.questions.values()];
  const states = reviewState(events, all);
  const practice = reviewPool(all, states);
  console.log(`${events.length} answers in ${file}${bad ? ` (${bad} unreadable lines skipped)` : ''}.`);
  const { due, fresh, missed, guessed } = tally(practice, states);
  console.log(`${due} due for review now, ${missed + guessed} to win back, ${fresh} of ${practice.length} not seen yet${practice.length > all.filter(q => q.pool === 'practice').length ? ' (including mock questions you have met)' : ''}.`);
  const { rows, recommend } = readiness(course.domains, practice, states);
  for (const r of rows)
    console.log(`  ${r.id.padEnd(4)} ${r.name.padEnd(28)} ${r.weight === null ? '' : `${String(r.weight).padStart(3)}% of the exam   `}${r.seen} of ${r.total} seen, ${r.right} right on the last try`);
  if (recommend) console.log(`Practise next: ${recommend}, ${domainName(course, recommend)}   (bin/course quiz ${recommend})`);
  return 0;
};

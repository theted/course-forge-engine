#!/usr/bin/env node
// bin/course: the course's command line. Run it from anywhere inside a course repository.
import { access, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { audit } from './lib/audit.mjs';
import { allTasks, CourseError, DRILL_ID, loadCourse, MOCK_ID } from './lib/course.mjs';
import { copyStart, gradeTask, runScript, workDir } from './lib/harness.mjs';
import { importProgress, mergeRecords, progressFile, progressSnapshot, readProgress, recordProgress, removeProgress, viaLab } from './lib/progress.mjs';
import { mockCommand, quizCommand, reviewsCommand } from './lib/quiz.mjs';
import { selftest } from './lib/selftest.mjs';

const HELP = `Usage: bin/course <command> [arguments]

Learning
  progress [status]      where you are, module by module, and what to do next
  progress next          only the next step
  progress mark ID       record a task you passed elsewhere      progress unmark ID   remove a record
  progress raw           the record file as stored
  progress import FILE   merge another machine's record file (- reads stdin); better records win
  setup ID [--force]     copy the drill's starting files into work/ID (never overwrites without --force)
  check ID... | all      grade drills (or a drills mock) and record passes
  reset ID --yes         delete work/ID and start the drill over (your progress record stays)
  reset all --yes        also undo what every drill built on the machine (drills/fixtures/reset.sh)
  quiz [DOMAIN|TASK|LESSON]  practice questions: due ones first, mixed across domains
       [--due|--missed|--new] [--n N]   only one kind; how many (default 10)
  mock ID                a timed mock exam from the held-out questions; a pass is recorded
  reviews [status]       answers so far, what is due, and readiness per exam domain
  reviews export [FILE]  your answers as JSON      reviews import FILE   merge answers from the study app
  study [--port N]       open the study guide in your browser (local app)
  study --readonly --host NAME [--bind ADDR]   the public read-only copy

Authoring
  selftest [ID...]       fresh state must fail, reference solution must pass, each mutant must fail
           [--live-aws] [--live-claude] [--host] [--verbose] [--keep]
  audit                  structure, exam-task coverage, question lint, mock forms and links

Environment: COURSE_PROGRESS (record file), COURSE_REVIEWS (answer log), COURSE_ENV (where results
are earned), CHECK_DEBUG=1.`;

const exists = path => access(path).then(() => true, () => false);
// `bin/course progress | head` closes the pipe early: that's not an error.
for (const stream of [process.stdout, process.stderr]) stream.on('error', e => { if (e.code === 'EPIPE') process.exit(0); throw e; });

const findRoot = async (from = process.cwd()) => {
  if (process.env.COURSE_ROOT) return resolve(process.env.COURSE_ROOT);
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (await exists(join(dir, 'course.yaml'))) return dir;
    if (dirname(dir) === dir) throw new CourseError('No course.yaml here or above: run this inside a course repository');
  }
};

const normaliseId = (course, raw) => {
  if (MOCK_ID.test(raw)) return raw;
  if (/^\d{1,2}$/.test(raw)) return raw.padStart(2, '0');
  throw new CourseError(`not a drill or mock id: ${raw}`);
};

const MARK = { pass: '[x]', partial: '[~]' };

const snapshot = async course => {
  const file = progressFile(course);
  const snap = progressSnapshot(course, mergeRecords(course, await readProgress(file)));
  if (snap.warning) console.error(`warning: ${snap.warning}`);
  return { file, snap };
};

const taskTitle = (course, id) => (MOCK_ID.test(id) ? course.mocks.find(m => m.id === id)?.title : course.drills.get(id)?.title) ?? id;

const nextStep = async (course, snap) => {
  const id = snap.next;
  if (!id) {
    if (!snap.total) {
      console.log('No core drills or mock exams yet: read the lessons, and practise questions with bin/course quiz.');
      return;
    }
    console.log(snap.done === snap.total
      ? 'Every core drill and mock exam is done. Book the exam, and retake a mock a few days before it.'
      : 'Every core task has a record. Finish the partial passes ([~]), then retake the mocks.');
    return;
  }
  const mod = course.modules.find(m => m.core.includes(id));
  console.log(`Next: ${id}, ${taskTitle(course, id)}   (module ${mod.id}: ${mod.title})`);
  const docs = [];
  for (const d of mod.docs) {
    const name = (await readdir(join(course.root, 'docs'))).find(n => n.startsWith(`${d}-`));
    docs.push(name ? `docs/${name}` : `docs/${d}-MISSING.md`);
  }
  if (docs.length) console.log(`  Read first:  ${docs.join('  ')}`);
  if (MOCK_ID.test(id)) {
    const mock = course.mocks.find(m => m.id === id);
    console.log(`  Task:        mocks/${id}.md`);
    console.log(mock.kind === 'drills' ? `  Check:       bin/course check ${id}` : `  Take it:     in the study app (bin/course study), or bin/course mock ${id}`);
    return;
  }
  const d = course.drills.get(id);
  console.log(`  Task:        ${d.sheet}${d.minutes ? `   (target time ${d.minutes} min)` : ''}`);
  if (await exists(join(course.root, 'drills/fixtures', id))) console.log(`  Setup:       bin/course setup ${id}`);
  if (d.kind !== 'host' || (await exists(join(course.root, 'drills/fixtures', id, 'start')))) console.log(`  Work in:     work/${id}/`);
  console.log(`  Check:       bin/course check ${id}`);
};

const progressCommand = async (course, [sub = 'status', arg]) => {
  const { file, snap } = await snapshot(course);
  if (sub === 'raw') {
    process.stdout.write(await readProgress(file));
    return 0;
  }
  if (sub === 'next') {
    await nextStep(course, snap);
    return 0;
  }
  if (sub === 'import') {
    if (!arg) throw new CourseError('usage: bin/course progress import FILE   (- reads stdin)');
    const text = arg === '-' ? await new Promise(done => { let t = ''; process.stdin.setEncoding('utf8').on('data', d => { t += d; }).on('end', () => done(t)); }) : await readFile(arg, 'utf8');
    let changed;
    try {
      changed = await importProgress(course, file, text);
    } catch (e) {
      throw new CourseError(`${arg === '-' ? 'stdin' : arg}: ${e.message}`);
    }
    console.log(changed ? `Imported ${changed} record${changed === 1 ? '' : 's'} into ${file}.` : `Nothing new: ${file} already has these records or better ones.`);
    return 0;
  }
  if (sub === 'mark' || sub === 'unmark') {
    if (!arg) throw new CourseError(`usage: bin/course progress ${sub} ID`);
    const id = normaliseId(course, arg);
    if (!allTasks(course).some(t => t.id === id)) throw new CourseError(`no task ${id} in course.yaml`);
    if (sub === 'mark') console.log((await recordProgress(course, file, id, 'pass')) ? `Recorded ${id} as passed.` : `${id} already has an equal or better record.`);
    else console.log((await removeProgress(file, id)) ? `Removed the record for ${id}.` : `${id} had no record.`);
    return 0;
  }
  if (sub !== 'status') throw new CourseError(`unknown progress command: ${sub}`);
  console.log(`${course.exam.code} course progress   (records: ${file})`);
  for (const m of course.modules) {
    console.log('');
    if (!m.core.length && !m.twins.length) {
      console.log(`Module ${m.id}  ${m.title}   (reading${m.extra ? ', beyond the exam' : ''}, no drills)`);
      continue;
    }
    const passed = m.core.filter(id => snap.records[id]?.status === 'pass').length;
    console.log(`Module ${m.id}  ${m.title}   ${passed}/${m.core.length}`);
    for (const id of [...m.core, ...m.twins]) {
      const rec = snap.records[id];
      const label = `${taskTitle(course, id)}${m.twins.includes(id) ? (id.startsWith('mock-') ? ' (optional)' : ' (optional twin)') : ''}`;
      console.log(`  ${MARK[rec?.status] ?? '[ ]'} ${id.padEnd(7)} ${label.padEnd(46)} ${rec ? `${rec.date} (${rec.env})` : ''}`.trimEnd());
    }
  }
  console.log('');
  console.log('[x] passed   [~] nothing failed, but some checks were skipped on that machine   [ ] to do');
  console.log(`${snap.done} of ${snap.total} core drills and mock exams passed (optional ones not counted).`);
  console.log('');
  await nextStep(course, snap);
  return 0;
};

const check = async (course, args) => {
  const ids = args[0] === 'all'
    ? [...allTasks(course).map(t => t.id).filter(id => DRILL_ID.test(id) && course.drills.has(id))]
    : args.map(a => normaliseId(course, a));
  if (!ids.length) throw new CourseError('usage: bin/course check ID... | all');
  const file = progressFile(course);
  let worst = 0;
  for (const id of ids) {
    if (!allTasks(course).some(t => t.id === id)) throw new CourseError(`no task ${id} in course.yaml`);
    const r = await gradeTask(course, id, { progressFile: file });
    if (r.status !== 'pass') worst = 1;
    if (ids.length > 1) console.log('');
  }
  if (ids.length === 1) console.log('(your progress: bin/course progress)');
  return worst;
};

const setup = async (course, [raw, ...flags]) => {
  if (!raw) throw new CourseError('usage: bin/course setup ID [--force]');
  const id = normaliseId(course, raw);
  if (!course.drills.has(id)) throw new CourseError(`no drill ${id}`);
  const drill = course.drills.get(id);
  const dir = workDir(course.root, id);
  const hasStart = await exists(join(course.root, 'drills/fixtures', id, 'start'));
  const copied = drill.kind !== 'host' || hasStart ? await copyStart(course.root, id, dir, { overwrite: flags.includes('--force') }) : [];
  if (copied.length) console.log(`Copied ${copied.length} starting file${copied.length === 1 ? '' : 's'} into work/${id}/: ${copied.join(', ')}`);
  else if (drill.kind !== 'host' || hasStart)
    console.log(`work/${id}/ is ready${flags.includes('--force') ? '' : ' (existing files were kept; --force restores the starting files)'}.`);
  const script = join(course.root, 'drills/fixtures', id, 'setup.sh');
  if (await exists(script)) {
    const lab = viaLab(course, drill);
    if (lab) console.log(`Setting up drill ${id} in the ${course.lab.env} (COURSE_LOCAL=1 sets up this machine).`);
    const r = await runScript(course, id, script, dir, { out: line => console.log(line), lab });
    if (r.code !== 0) {
      console.error(`Setup for drill ${id} failed (exit ${r.code}).`);
      return 1;
    }
  }
  console.log(`Now do the task in ${course.drills.get(id).sheet}, then: bin/course check ${id}`);
  return 0;
};

const resetAll = async (course, flags) => {
  const script = join(course.root, 'drills/fixtures/reset.sh');
  const has = await exists(script);
  if (!flags.includes('--yes')) {
    console.log(`This deletes work/ and everything you wrote there${has ? ', and undoes what the drills built on the machine (drills/fixtures/reset.sh)' : ''}. Your progress record stays. Run again with --yes.`);
    return 2;
  }
  let code = 0;
  if (has) {
    const lab = viaLab(course, { kind: 'host' });
    if (lab) console.log(`Resetting the ${course.lab.env} (COURSE_LOCAL=1 resets this machine).`);
    const r = await runScript(course, 'all', script, join(course.root, 'work'), { out: line => console.log(line), lab });
    if (r.code !== 0) {
      console.error(`drills/fixtures/reset.sh failed (exit ${r.code}).`);
      code = 1;
    }
  }
  await rm(join(course.root, 'work'), { recursive: true, force: true });
  console.log('Deleted work/.');
  return code;
};

const reset = async (course, [raw, ...flags]) => {
  if (!raw) throw new CourseError('usage: bin/course reset ID --yes | all --yes');
  if (raw === 'all') return resetAll(course, flags);
  const id = normaliseId(course, raw);
  if (!course.drills.has(id)) throw new CourseError(`no drill ${id}`);
  if (!flags.includes('--yes')) {
    console.log(`This deletes work/${id}/ and everything you wrote there. Your progress record stays. Run again with --yes.`);
    return 2;
  }
  await rm(workDir(course.root, id), { recursive: true, force: true });
  console.log(`Deleted work/${id}/. Start again with: bin/course setup ${id}`);
  return 0;
};

const selftestCommand = async (course, args) => {
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const ids = args.filter(a => !a.startsWith('--')).map(a => normaliseId(course, a));
  const results = await selftest(course, ids.length ? ids : undefined, {
    liveAws: flags.has('--live-aws'),
    liveClaude: flags.has('--live-claude'),
    host: flags.has('--host'),
    verbose: flags.has('--verbose'),
    keep: flags.has('--keep'),
  });
  const failed = results.filter(r => !r.ok);
  const skipped = results.filter(r => r.skipped);
  console.log('');
  console.log(`Selftest: ${results.length - failed.length - skipped.length} drills verified, ${failed.length} failed, ${skipped.length} skipped`);
  for (const r of failed) console.log(`  drill ${r.id}: ${r.notes.join('; ')}`);
  return failed.length ? 1 : 0;
};

const auditCommand = async course => {
  let catalog = null;
  const { createCatalog, gitCheckout } = await import('./study/catalog.mjs');
  if (await gitCheckout(course.root)) catalog = await createCatalog(course.root, course);
  const { errors, warnings, matrix } = await audit(course, { catalog });
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  console.log(`Coverage of the ${plural(matrix.length, 'exam task statement')} (lessons / drills / practice questions / mock questions):`);
  for (const row of matrix) {
    const ok = row.lessons.length && (row.drills.length || row.questions);
    const n = (v, w) => String(v).padStart(w);
    console.log(`  ${ok ? '✓' : '✗'} ${row.task.padEnd(5)} ${n(row.lessons.length, 2)} / ${n(row.drills.length, 2)} / ${n(row.questions, 3)} / ${n(row.mock, 3)}   ${row.text.slice(0, 64)}`);
  }
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  console.log(errors.length ? `\nAudit failed: ${errors.length} error${errors.length === 1 ? '' : 's'}.` : `\nAudit passed${warnings.length ? ` with ${warnings.length} warning${warnings.length === 1 ? '' : 's'}` : ''}: ${plural(course.drills.size, 'drill')}, ${plural(matrix.length, 'task statement')} covered.`);
  return errors.length ? 1 : 0;
};

const study = async (course, args) => {
  const { startStudy } = await import('./study/server.mjs');
  const opt = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const readOnly = args.includes('--readonly');
  const app = await startStudy({
    root: course.root,
    port: opt('--port') ? Number(opt('--port')) : undefined,
    readOnly,
    publicHost: opt('--host'),
    bind: opt('--bind') ?? '127.0.0.1',
  });
  console.log(readOnly ? `Read-only study guide on ${app.url} (Host: ${opt('--host')})` : `Open this local link in your browser:\n${app.url}\nCtrl-C stops the study guide.`);
  await new Promise(resolveStop => {
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, resolveStop);
  });
  await app.close();
  return 0;
};

const main = async argv => {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return cmd ? 0 : 2;
  }
  const course = await loadCourse(await findRoot());
  switch (cmd) {
    case 'progress': return progressCommand(course, args);
    case 'check': return check(course, args);
    case 'setup': return setup(course, args);
    case 'reset': return reset(course, args);
    case 'selftest': return selftestCommand(course, args);
    case 'audit': return auditCommand(course);
    case 'study': return study(course, args);
    case 'quiz': return quizCommand(course, args);
    case 'mock': return mockCommand(course, args);
    case 'reviews': return reviewsCommand(course, args);
    default:
      console.error(`unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
};

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => {
  if (e instanceof CourseError || e instanceof SyntaxError) {
    console.error(e.message);
    process.exitCode = 2;
  } else {
    console.error(e);
    process.exitCode = 1;
  }
});

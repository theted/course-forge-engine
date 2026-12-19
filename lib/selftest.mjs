// Proves each drill's checker grades what its sheet asks, in throwaway workspaces:
//   1. fresh     the starting state must NOT pass (a checker that passes anything is useless)
//   2. solution  the reference solution must pass, with no failures
//   3. mutants   every known-wrong answer must fail at the check it names
// Nothing here touches the learner's work/ or progress record.
//
// Host drills (selftest --host) change one shared machine, or the course's lab, so they run in
// order on it instead: drills/fixtures/reset.sh once, then per drill the setup, the fresh state,
// the solution and the mutants (each mutant is followed by the solution again, for the drills that
// build on it). Drills marked `persist` are graded once more after lab.reboot.
//
// Layout per drill:
//   drills/fixtures/NN/start/      files the learner starts from (copied by `course setup NN`)
//   drills/fixtures/NN/setup.sh    optional extra setup, run with WORK set
//   drills/solutions/NN/files/     the reference answer, copied over the start files
//   drills/solutions/NN/apply.sh   optional: builds the answer (run with WORK set)
//   drills/mutants/NN-<name>/      files/ and/or apply.sh, applied on top of the solution,
//                                  plus `expect`: text from the FAIL line that must catch it
import { access, cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { checkerFor, copyStart, runChecker, runScript } from './harness.mjs';
import { viaLab } from './progress.mjs';

const exists = path => access(path).then(() => true, () => false);

const applyAnswer = async (course, id, dir, work, log, { lab = false } = {}) => {
  const files = join(dir, 'files');
  if (await exists(files)) {
    if (lab) throw new Error(`${files.slice(course.root.length + 1)}: a drill that runs in the lab builds its answer with apply.sh`);
    await cp(files, work, { recursive: true, force: true });
  }
  const apply = join(dir, 'apply.sh');
  if (await exists(apply)) {
    const r = await runScript(course, id, apply, work, { out: log, lab });
    if (r.code !== 0) throw new Error(`${apply.slice(course.root.length + 1)} exited ${r.code}`);
  }
};

const prepare = async (course, id, work, log, { lab = false } = {}) => {
  await copyStart(course.root, id, work, { overwrite: true });
  const setup = join(course.root, 'drills', 'fixtures', id, 'setup.sh');
  if (await exists(setup)) {
    const r = await runScript(course, id, setup, work, { out: log, lab });
    if (r.code !== 0) throw new Error(`drills/fixtures/${id}/setup.sh exited ${r.code}`);
  }
};

/** Whether a claude-api drill has recorded replies (drills/fixtures/NN/replay/*.json) to replay. */
export const hasRecordings = async (root, id) =>
  (await readdir(join(root, 'drills', 'fixtures', id, 'replay')).catch(() => [])).some(f => f.endsWith('.json'));

/**
 * Which kinds run where. Live kinds cost money or need credentials, so they are opt-in. A
 * claude-api drill with recorded replies runs by replaying them (free); `recorded` says so.
 */
export const runnable = (drill, { liveAws = false, liveClaude = false, host = false, recorded = false } = {}) => {
  if (drill.kind === 'aws-live' && !liveAws) return 'live AWS drill: run with --live-aws';
  if (drill.kind === 'claude-api' && !liveClaude && !recorded)
    return 'Claude API drill with no recorded replies: run selftest with --live-claude once to record them';
  if (drill.kind === 'host' && !host) return 'host drill: changes this machine, run with --host (in a lab)';
  return null;
};

/** Runs a course command (lab.reboot) from the course root. Resolves its exit code. */
const runCommand = (course, [cmd, ...args], out) => new Promise(done => {
  const child = spawn(cmd.includes('/') ? resolve(course.root, cmd) : cmd, args, { cwd: course.root, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', d => d.split('\n').filter(Boolean).forEach(out));
  child.on('error', e => { out(e.message); done(127); });
  child.on('close', code => done(code ?? 1));
});

/** The fresh state must fail at least one check: "not a pass" also covers a checker that crashed or ran nothing. */
const freshVerdict = (r, accepts) => {
  const { pass, fail, skip } = r.counts;
  if (r.status === 'pass') return { ok: false, note: `fresh state PASSES (${pass} checks): the checker accepts ${accepts}` };
  if (!fail) {
    const why = r.status === 'error' ? `the checker crashed (${r.signal ? `signal ${r.signal}` : `exit code ${r.code}`})` : `${pass} passed, 0 failed, ${skip} skipped`;
    return { ok: false, note: `fresh state fails no check (${why}): it must reject the starting state` };
  }
  return { ok: true, note: `  ✓ fresh state does not pass (${pass} passed, ${fail} failed, ${skip} skipped)` };
};

/** A host drill, in order on the shared machine (or lab): fresh, solution, mutants. */
const hostDrill = async (course, id, checker, { lab, base, env, log, out, failNote }) => {
  const work = join(base, id);
  const grade = () => runChecker(course, id, checker, { work, env, onLine: log, lab }).done;
  const solutionDir = join(course.root, 'drills', 'solutions', id);
  const hasSolution = await exists(solutionDir);
  const solve = async () => {
    await prepare(course, id, work, log, { lab });
    await applyAnswer(course, id, solutionDir, work, log, { lab });
  };
  let solved = false;
  try {
    await prepare(course, id, work, log, { lab });
    const r = await grade();
    const v = freshVerdict(r, 'what setup leaves');
    (v.ok ? out : failNote)(v.note);
  } catch (e) {
    failNote(`fresh state: ${e.message}`);
  }
  if (!hasSolution) failNote(`no reference solution in drills/solutions/${id}/`);
  else {
    try {
      await applyAnswer(course, id, solutionDir, work, log, { lab });
      const r = await grade();
      if (r.counts.fail || !r.counts.pass) failNote(`solution: ${r.counts.pass} passed, ${r.counts.fail} failed${r.counts.failed.length ? `: ${r.counts.failed.join('; ')}` : ''}`);
      else {
        solved = true;
        out(`  ✓ solution passes (${r.counts.pass} checks${r.counts.skip ? `, ${r.counts.skip} skipped here` : ''})`);
      }
    } catch (e) {
      failNote(`solution: ${e.message}`);
    }
  }
  const mutantsDir = join(course.root, 'drills', 'mutants');
  const mutants = (await readdir(mutantsDir).catch(() => [])).filter(n => n.startsWith(`${id}-`)).sort();
  for (const name of mutants) {
    try {
      const expect = (await readFile(join(mutantsDir, name, 'expect'), 'utf8').catch(() => '')).trim();
      if (!expect) throw new Error('no `expect` file naming the check that must fail');
      await applyAnswer(course, id, join(mutantsDir, name), work, log, { lab });
      const r = await grade();
      if (r.counts.failed.some(f => f.includes(expect))) out(`  ✓ mutant ${name} fails at "${expect}"`);
      else failNote(`mutant ${name} was not caught by "${expect}" (${r.status}; failed: ${r.counts.failed.join('; ') || 'nothing'})`);
    } catch (e) {
      failNote(`mutant ${name}: ${e.message}`);
    }
    // Back to the reference state: later drills may build on it.
    if (hasSolution) await solve().catch(e => failNote(`solution after mutant ${name}: ${e.message}`));
  }
  return { solved, mutants: mutants.length };
};

/**
 * Selftests the given drills (default: all). Resolves a list of {id, ok, notes[]}.
 * `out` receives progress lines; `verbose` also streams checker output.
 */
export const selftest = async (course, ids = [...course.drills.keys()], opts = {}) => {
  const out = opts.out ?? (line => console.log(line));
  const results = [];
  const base = await mkdtemp(join(tmpdir(), `course-selftest-${course.slug}-`));
  const env = { ...opts.env, COURSE_PROGRESS: '/dev/null', COURSE_SELFTEST: '1' };
  let reset = false;
  const persisting = [];
  try {
    for (const id of ids) {
      const drill = course.drills.get(id);
      const notes = [];
      const result = { id, ok: true, skipped: false, notes };
      results.push(result);
      if (!drill) {
        result.ok = false;
        notes.push(`no task sheet for drill ${id}`);
        continue;
      }
      const why = runnable(drill, { ...opts, recorded: drill.kind === 'claude-api' && (await hasRecordings(course.root, id)) });
      if (why) {
        result.skipped = true;
        notes.push(why);
        out(`### drill ${id}: skipped (${why})`);
        continue;
      }
      const checker = await checkerFor(course.root, id);
      if (!checker) {
        result.ok = false;
        notes.push('no checker');
        continue;
      }
      out(`### drill ${id}: ${drill.title}`);
      const log = opts.verbose ? line => out(`    ${line}`) : () => {};
      // claude-api: only the reference solution may call the API (and records it); the fresh state
      // and the mutants replay, so a request the solution never made fails instead of costing money.
      const claudeMode = step => (drill.kind !== 'claude-api' ? {} : { CLAUDE_MODE: step === 'solution' && opts.liveClaude ? 'record' : 'replay' });
      const grade = (work, step) => runChecker(course, id, checker, { work, env: { ...env, ...claudeMode(step) }, onLine: log }).done;
      const failNote = text => { result.ok = false; notes.push(text); out(`  ✗ ${text}`); };

      if (drill.kind === 'host') {
        const lab = viaLab(course, drill);
        if (!reset) {
          reset = true;
          const script = join(course.root, 'drills', 'fixtures', 'reset.sh');
          if (await exists(script)) {
            const r = await runScript(course, 'all', script, base, { out: log, lab });
            if (r.code !== 0) out(`  (drills/fixtures/reset.sh exited ${r.code}; carrying on)`);
          }
        }
        const { solved, mutants } = await hostDrill(course, id, checker, { lab, base, env, log, out, failNote });
        if (!mutants) notes.push('no mutants');
        if (drill.persist && solved) persisting.push({ id, checker, lab, result });
        continue;
      }

      // 1. Fresh state.
      const fresh = join(base, `${id}-fresh`);
      try {
        await prepare(course, id, fresh, log);
        const r = await grade(fresh, 'fresh');
        const v = freshVerdict(r, 'an untouched workspace');
        (v.ok ? out : failNote)(v.note);
      } catch (e) {
        failNote(`fresh state: ${e.message}`);
      }

      // 2. Reference solution.
      const solutionDir = join(course.root, 'drills', 'solutions', id);
      const solution = join(base, `${id}-solution`);
      if (!(await exists(solutionDir))) failNote(`no reference solution in drills/solutions/${id}/`);
      else {
        try {
          await prepare(course, id, solution, log);
          await applyAnswer(course, id, solutionDir, solution, log);
          const r = await grade(solution, 'solution');
          if (r.counts.fail || !r.counts.pass) failNote(`solution: ${r.counts.pass} passed, ${r.counts.fail} failed${r.counts.failed.length ? `: ${r.counts.failed.join('; ')}` : ''}`);
          else {
            out(`  ✓ solution passes (${r.counts.pass} checks${r.counts.skip ? `, ${r.counts.skip} skipped on this host` : ''})`);
            if (r.counts.skip) notes.push(`${r.counts.skip} checks skipped on this host`);
          }
        } catch (e) {
          failNote(`solution: ${e.message}`);
        }
      }

      // 3. Mutants: known-wrong answers.
      const mutantsDir = join(course.root, 'drills', 'mutants');
      const mutants = (await readdir(mutantsDir).catch(() => [])).filter(n => n.startsWith(`${id}-`)).sort();
      for (const name of mutants) {
        const dir = join(mutantsDir, name);
        const work = join(base, name);
        try {
          const expect = (await readFile(join(dir, 'expect'), 'utf8').catch(() => '')).trim();
          if (!expect) throw new Error('no `expect` file naming the check that must fail');
          await prepare(course, id, work, log);
          if (await exists(solutionDir)) await applyAnswer(course, id, solutionDir, work, log);
          await applyAnswer(course, id, dir, work, log);
          const r = await grade(work, 'mutant');
          const caught = r.counts.failed.some(f => f.includes(expect));
          if (caught) out(`  ✓ mutant ${name} fails at "${expect}"`);
          else failNote(`mutant ${name} was not caught by "${expect}" (${r.status}; failed: ${r.counts.failed.join('; ') || 'nothing'})`);
        } catch (e) {
          failNote(`mutant ${name}: ${e.message}`);
        }
      }
      if (!mutants.length) notes.push('no mutants');
    }

    // What must survive a reboot: reboot the lab, then grade the solutions again, untouched.
    if (persisting.length) {
      const list = persisting.map(p => p.id).join(' ');
      if (course.lab?.reboot && persisting.every(p => p.lab)) {
        out('');
        out(`### rebooting the ${course.lab.env}, then re-checking what must survive a reboot: ${list}`);
        const code = await runCommand(course, course.lab.reboot, opts.verbose ? line => out(`    ${line}`) : () => {});
        for (const p of persisting) {
          const fail = text => { p.result.ok = false; p.result.notes.push(text); out(`  ✗ drill ${p.id}: ${text}`); };
          if (code !== 0) {
            fail(`${course.lab.reboot.join(' ')} exited ${code}`);
            continue;
          }
          const r = await runChecker(course, p.id, p.checker, { work: join(base, p.id), env, onLine: opts.verbose ? line => out(`    ${line}`) : () => {}, lab: p.lab }).done;
          if (r.counts.fail || !r.counts.pass) fail(`after a reboot: ${r.counts.pass} passed, ${r.counts.fail} failed${r.counts.failed.length ? `: ${r.counts.failed.join('; ')}` : ''}`);
          else out(`  ✓ drill ${p.id} still passes after the reboot (${r.counts.pass} checks)`);
        }
      } else {
        out('');
        out(`Not re-checked after a reboot (that needs the course's lab and lab.reboot): ${list}`);
        for (const p of persisting) p.result.notes.push('not re-checked after a reboot');
      }
    }
  } finally {
    if (!opts.keep) await rm(base, { recursive: true, force: true });
    else out(`Workspaces kept in ${base}`);
  }
  return results;
};

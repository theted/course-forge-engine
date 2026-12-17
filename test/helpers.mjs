// Test fixtures: a throwaway copy of examples/demo-course as its own Git checkout, wired to this
// engine. Tests never touch this repo's working tree or the learner's real progress record.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENGINE = fileURLToPath(new URL('../', import.meta.url));
export const DEMO = fileURLToPath(new URL('../examples/demo-course/', import.meta.url));
export const CLI = join(ENGINE, 'cli.mjs');

const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
export const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: gitEnv(), stdio: 'pipe' }).toString();

/** A Git checkout of the demo course in a temp dir, with node_modules/course-forge-engine linked to this engine. */
export const demoCourse = async (t, { commit = false } = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'course-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(DEMO, dir, {
    recursive: true,
    filter: src => !/\/(node_modules|work)$/.test(src),
  });
  await mkdir(join(dir, 'node_modules'));
  await symlink(ENGINE.replace(/\/$/, ''), join(dir, 'node_modules', 'course-forge-engine'));
  git(dir, 'init', '--quiet');
  git(dir, 'add', '-A');
  if (commit) git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '--quiet', '-m', 'demo');
  return dir;
};

/** Runs the CLI in a course, with `input` on stdin. Returns {code, stdout, stderr}. */
export const cli = (dir, args, env = {}, input = '') => {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd: dir, env: { ...process.env, COURSE_COLOR: '0', ...env }, encoding: 'utf8', stdio: 'pipe', input,
    });
    return { code: 0, stdout, stderr: '' };
  } catch (e) {
    return { code: e.status, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
};

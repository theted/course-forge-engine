// The migrations forge sync runs: each is safe to run twice and leaves unrelated files alone.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ENGINE } from './helpers.mjs';

const tempDir = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'migration-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('every migration names its engine version, a summary and a migrate function', async () => {
  const pkg = JSON.parse(await readFile(join(ENGINE, 'package.json'), 'utf8'));
  for (const file of (await readdir(join(ENGINE, 'migrations'))).filter(f => f.endsWith('.mjs'))) {
    assert.match(file, /^\d{3}-[a-z0-9-]+\.mjs$/, file);
    const m = await import(join(ENGINE, 'migrations', file));
    assert.match(m.engine, /^\d+\.\d+\.\d+$/, `${file}: engine`);
    assert.ok(m.engine.localeCompare(pkg.version, undefined, { numeric: true }) <= 0, `${file}: engine ${m.engine} is newer than ${pkg.version}`);
    assert.equal(typeof m.summary, 'string', `${file}: summary`);
    assert.equal(typeof m.migrate, 'function', `${file}: migrate`);
  }
});

test('001 removes the "Engine access" deploy-key step from course CI, once', async t => {
  const { migrate } = await import(join(ENGINE, 'migrations', '001-public-engine.mjs'));
  const dir = await tempDir(t);
  assert.deepEqual(await migrate(dir), [], 'no workflow: nothing to do');

  const file = join(dir, '.github/workflows/course.yml');
  await mkdir(join(dir, '.github/workflows'), { recursive: true });
  const before = `name: course
jobs:
  check:
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # The engine is a private repo. The secret ENGINE_DEPLOY_KEY is a read-only deploy key on it,
      # set up by the forge: forge ci <course-dir>.
      - name: Engine access
        env:
          ENGINE_DEPLOY_KEY: \${{ secrets.ENGINE_DEPLOY_KEY }}
        run: |
          mkdir -p ~/.ssh

          git config --global url."ssh://git@github.com/".insteadOf "https://github.com/"
      - run: npm ci
      - run: bin/course audit
`;
  await writeFile(file, before);
  assert.equal((await migrate(dir)).length, 1);
  assert.equal(await readFile(file, 'utf8'), `name: course
jobs:
  check:
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: bin/course audit
`);
  assert.deepEqual(await migrate(dir), [], 'a second run changes nothing');
});

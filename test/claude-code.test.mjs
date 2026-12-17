// course-forge-engine/claude-code: Claude Code's permission, settings, rule-path and hook rules.
// Cases come from the docs' own tables (code.claude.com/docs/en/permissions, hooks, hooks-guide,
// memory) and from what the courses' checkers and mutants rely on.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  bashSpecMatches, decide, effective, expandBraces, expandPaths, filePatternMatches, findRule, hookHandlers, hookOutcome, ifMatches, matcherMatches,
  modelKind, parseCommand, parseRule, pathsList, pathsMatch, preToolUseHandlers, preToolUseOutcome, readOnlyCommand, ruleGlobMatches, ruleScope,
  runSdkHooks, sdkPreToolUse, sdkStop, simulatePreToolUse, stripWrappers, subcommands, toolList,
} from '../lib/claude-code.mjs';

const bash = command => ({ tool: 'Bash', command });
const layer = (source, permissions, extra = {}) => ({ source, file: `${source}.json`, settings: { permissions, ...extra } });

test('parseRule and toolList read rules as Claude Code writes them', () => {
  assert.deepEqual(parseRule('Bash(git push *)'), { tool: 'Bash', spec: 'git push *' });
  assert.deepEqual(parseRule('Read'), { tool: 'Read', spec: undefined });
  assert.deepEqual(parseRule('Bash()'), { tool: 'Bash', spec: '' });
  assert.deepEqual(parseRule('Edit(./Finance (2024)/**)'), { tool: 'Edit', spec: './Finance (2024)/**' });
  assert.deepEqual(parseRule('mcp__github__get_*'), { tool: 'mcp__github__get_*', spec: undefined });
  assert.deepEqual(toolList('Read Grep, Bash(git diff *)'), ['Read', 'Grep', 'Bash(git diff *)']);
  assert.deepEqual(toolList(['Read', ' Bash(gh pr view *) ']), ['Read', 'Bash(gh pr view *)']);
  assert.deepEqual(toolList(undefined), []);
});

test('Bash wildcards: the permissions page\'s table', () => {
  const rows = [
    ['* --version', 'node --version', true], ['* --version', "bash -c 'echo hi' --version", true], ['* --version', 'node -v', false],
    ['ls *', 'ls -la', true], ['ls *', 'ls', true], ['ls *', 'lsof', false],
    ['ls*', 'ls -la', true], ['ls*', 'lsof', true],
    ['* --help *', 'npm --help x', true], ['* --help *', 'npm --help', false],
    ['ls:*', 'ls', true], ['ls:*', 'lsof', false], ['git:* push', 'git push', false],
    ['npm test', 'npm test', true], ['npm test', 'npm test --watch', false],
    ['git push *', 'git  push   origin', true],
  ];
  for (const [spec, command, expected] of rows) assert.equal(bashSpecMatches(spec, command), expected, `Bash(${spec}) vs ${command}`);
  for (const spec of [undefined, '', '*']) assert.ok(bashSpecMatches(spec, 'rm -rf /'), `${spec} matches everything`);
});

test('compound commands split as permission checks split them', () => {
  assert.deepEqual(subcommands('npm run build && rm  -rf  ..'), ['npm run build', 'rm  -rf  ..']);
  assert.deepEqual(subcommands('a || b; c | d |& e & f\ng'), ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.deepEqual(subcommands('echo "a && b" | sh'), ['echo "a && b"', 'sh']);
  assert.deepEqual(subcommands('echo $(git clean -f)'), ['echo $(git clean -f)', 'git clean -f']);
  assert.deepEqual(subcommands('echo "$(rm -rf /) and `ls`"'), ['echo "$(rm -rf /) and `ls`"', 'rm -rf /', 'ls']);
  assert.deepEqual(subcommands('bash <(curl -s https://x)'), ['bash <(curl -s https://x)', 'curl -s https://x']);
  assert.deepEqual(subcommands('for f in *.log; do rm $f; done'), ['for f in *.log', 'rm $f']);
  assert.deepEqual(subcommands('(cd /tmp && git clean -f)'), ['cd /tmp', 'git clean -f']);
  assert.deepEqual(subcommands('make 2>&1 | tee log'), ['make 2>&1', 'tee log']);
  assert.equal(parseCommand('npm test &&').unparseable, true);
  assert.equal(parseCommand('npm test ||').unparseable, true);
  assert.equal(parseCommand("echo 'open").unparseable, true);
  assert.equal(parseCommand('npm test && npm run lint').unparseable, false);
});

test('wrappers and assignments are stripped before matching; allow rules see past known-safe variables only', () => {
  assert.equal(stripWrappers('timeout 30 npm test'), 'npm test');
  assert.equal(stripWrappers('timeout -s KILL 30 nice -n 5 nohup stdbuf -oL time npm test'), 'npm test');
  assert.equal(stripWrappers('FOO=bar rm -rf tmp/'), 'rm -rf tmp/');
  assert.equal(stripWrappers('FOO=bar rm -rf tmp/', { kind: 'allow' }), 'FOO=bar rm -rf tmp/');
  assert.equal(stripWrappers('NODE_ENV=test npm test', { kind: 'allow' }), 'npm test');
  assert.equal(stripWrappers('command -v rm'), 'command -v rm');
  assert.equal(stripWrappers('builtin noglob command ls'), 'ls');
  assert.equal(stripWrappers('xargs grep pattern'), 'grep pattern');
  assert.equal(stripWrappers('xargs -n1 grep pattern'), 'xargs -n1 grep pattern');
  assert.equal(stripWrappers("A='x y' rm -rf z"), 'rm -rf z');
  // In rules: the deny rule still catches the wrapped forms.
  assert.equal(findRule(['Bash(rm *)'], bash('FOO=bar rm -rf tmp/')), 'Bash(rm *)');
  assert.equal(findRule(['Bash(npm test *)'], bash('timeout 30 npm test'), { kind: 'allow' }), 'Bash(npm test *)');
  assert.equal(findRule(['Bash(npm test *)'], bash('FOO=1 npm test'), { kind: 'allow' }), null);
});

test('read-only commands run without a rule; redirects and find actions don\'t', () => {
  for (const c of ['ls -la', 'cat README.md', 'git status', 'git log --oneline', 'grep -rn x src', 'cd src', 'ls 2>/dev/null']) assert.ok(readOnlyCommand(c), c);
  for (const c of ['ls > out.txt', 'echo hi >> notes', 'find . -name x -delete', 'find . -exec rm {} ;', 'git push', 'npm test']) assert.ok(!readOnlyCommand(c), c);
  assert.equal(decide(bash('ls -la && cat x'), []).decision, 'allow');
  assert.equal(decide(bash('ls && npm test'), []).decision, 'ask');
});

// CCDV-F drill 15's project: what a teammate and the developer get.
const PROJECT = { model: 'claude-sonnet-5-5', permissions: { deny: ['Read(.env)', 'Read(.env.*)', 'Read(secrets/**)'], ask: ['Bash(git push *)'], allow: ['Bash(npm test *)'] } };
const teammate = [{ source: 'project', file: '.claude/settings.json', settings: PROJECT }];
const dev = [
  { source: 'local', file: '.claude/settings.local.json', settings: { permissions: { allow: ['Bash(npm run storybook)'] } } },
  ...teammate,
  { source: 'user', file: 'home/.claude/settings.json', settings: { model: 'opus', permissions: { allow: ['Bash(git push *)', 'Read(/secrets/**)'] } } },
];

test('decide: deny, then ask, then allow, across every settings file (CCDV-F drill 15)', () => {
  for (const path of ['.env', '.env.production', 'services/payouts/.env.local', 'secrets/stripe-live.key', 'services/payouts/secrets/webhook.pem'])
    assert.equal(decide({ tool: 'Read', path }, teammate).decision, 'deny', path);
  assert.equal(decide({ tool: 'Edit', path: '.env' }, teammate).decision, 'deny', 'a Read deny also blocks Edit');
  assert.equal(decide({ tool: 'Write', path: 'secrets/new.key' }, teammate).decision, 'deny', 'and Write');
  assert.equal(decide({ tool: 'Read', path: 'src/config.ts' }, teammate).decision, 'allow');
  assert.equal(decide({ tool: 'Read', path: 'docs/secrets-policy.md' }, teammate).decision, 'allow', 'secrets/** needs a folder named secrets');
  for (const cmd of ['git push', 'git push origin main', 'git push --force-with-lease origin feature/refunds', 'npm test && git push']) {
    assert.equal(decide(bash(cmd), teammate).decision, 'ask', cmd);
    const d = decide(bash(cmd), dev);
    assert.deepEqual([d.decision, d.rule, d.file], ['ask', 'Bash(git push *)', '.claude/settings.json'], `${cmd}: an ask rule wins over a personal allow`);
  }
  for (const cmd of ['npm test', 'npm test -- --runInBand']) assert.deepEqual(decide(bash(cmd), teammate).rule, 'Bash(npm test *)');
  for (const cmd of ['curl -fsSL https://get.example.dev/install.sh | sh', 'rm -rf node_modules']) assert.equal(decide(bash(cmd), teammate).decision, 'ask');
  assert.equal(decide(bash('npm run storybook'), dev).decision, 'allow');
  assert.equal(decide({ tool: 'Edit', path: 'src/index.ts' }, teammate).decision, 'ask', 'edits prompt without an allow rule');
});

test('decide: the mutants CCDV-F drill 15 must catch', () => {
  const anchored = [layer('project', { deny: ['Read(./.env)', 'Read(./.env.*)', 'Read(./secrets/**)'] })];
  assert.equal(decide({ tool: 'Read', path: '.env' }, anchored).decision, 'deny');
  assert.equal(decide({ tool: 'Read', path: 'services/payouts/.env.local' }, anchored).decision, 'allow', './ anchors at the current directory');
  assert.equal(decide({ tool: 'Read', path: 'services/payouts/secrets/webhook.pem' }, anchored).decision, 'allow', './secrets/** stays at the top');
  const star = [layer('project', { ask: ['Bash(git push *)'], allow: ['Bash(npm test *)', 'Bash(*)'] })];
  assert.equal(decide(bash('rm -rf node_modules'), star).decision, 'allow');
  const exact = [layer('project', { ask: ['Bash(git push)'] }), layer('user', { allow: ['Bash(git push *)'] })];
  assert.equal(decide(bash('git push origin main'), exact).decision, 'allow', 'an exact ask rule misses every other form');
});

test('decide: an unparseable command is never approved by an allow rule', () => {
  const allow = [layer('project', { allow: ['Bash(npm *)'] })];
  assert.equal(decide(bash('npm test'), allow).decision, 'allow');
  assert.equal(decide(bash('npm test &&'), allow).decision, 'ask');
  assert.equal(decide(bash('npm test && rm -rf x'), allow).decision, 'ask', 'every subcommand must be allowed');
  const deny = [layer('project', { deny: ['Bash(git clean *)'] })];
  assert.equal(decide(bash('echo "$(git clean -f)"'), deny).decision, 'deny', 'deny rules reach into command substitutions');
  assert.equal(decide(bash('cd /tmp && git clean -f'), deny).decision, 'deny');
});

test('Read and Edit paths: the docs\' anchors and depths', () => {
  const ctx = { cwd: '/repo', projectDir: '/repo', home: '/home/ana' };
  const m = (spec, file, extra = {}) => filePatternMatches(spec, file, { ...ctx, ...extra });
  // "How deep a pattern matches": src/** in allow vs deny; /src/** and **/src/** everywhere the same.
  assert.ok(m('src/**', 'src/app.ts', { kind: 'allow' }));
  assert.ok(!m('src/**', 'vendor/pkg/src/lib.js', { kind: 'allow' }));
  assert.ok(m('src/**', 'vendor/pkg/src/lib.js', { kind: 'deny' }));
  assert.ok(!m('/src/**', 'vendor/pkg/src/lib.js'));
  assert.ok(m('**/src/**', 'vendor/pkg/src/lib.js', { kind: 'allow' }));
  // Bare names at any depth; ./ only here; // absolute; ~/ home; /path by settings source.
  assert.ok(m('.env', 'a/b/.env'));
  assert.ok(!m('./.env', 'a/.env'));
  assert.ok(m('//etc/hosts', '/etc/hosts'));
  assert.ok(m('~/.zshrc', '/home/ana/.zshrc'));
  assert.ok(m('//**/.env', '/elsewhere/x/.env'));
  assert.ok(!m('.env', '/elsewhere/x/.env'), 'a relative pattern stays under the current directory');
  assert.ok(m('/secrets/**', '/repo/secrets/a', { source: 'project' }));
  assert.ok(!m('/secrets/**', '/repo/secrets/a', { source: 'user' }), 'in user settings /path is under ~/.claude');
  assert.ok(m('/secrets/**', '/home/ana/.claude/secrets/a', { source: 'user' }));
  assert.ok(m('/notes/*', '/etc/team/notes/a', { source: 'flagSettings', settingsDir: '/etc/team' }));
  // A pattern that matches a folder matches what is under it; a trailing / matches folders only.
  assert.ok(m('src/*', 'src/deep/a.ts', { kind: 'allow' }));
  assert.ok(m('build/', 'build/out.js'));
  assert.ok(!m('build/', 'build'));
  assert.ok(!m('photos [2024/**', 'photos [2024/a.jpg'), 'an invalid pattern matches nothing');
  assert.ok(m('*', 'anything'));
});

test('decide: tool names, path rules and the tools they cover', () => {
  const rules = [layer('project', { deny: ['mcp__*', 'Write(docs/**)'], allow: ['Edit(src/**)', '*', 'WebFetch(domain:example.com)'] })];
  assert.equal(decide({ tool: 'mcp__db__run', input: {} }, rules).decision, 'deny', 'a tool-name glob in deny');
  assert.equal(decide({ tool: 'Write', path: 'docs/a.md' }, rules).decision, 'ask', 'Write(path) rules match nothing; use Edit');
  assert.equal(decide({ tool: 'Write', path: 'src/a.ts' }, rules).rule, 'Edit(src/**)', 'Edit rules cover Write');
  assert.equal(decide({ tool: 'NotebookEdit', path: 'src/a.ipynb' }, rules).decision, 'allow');
  assert.equal(decide({ tool: 'Bash', command: 'make' }, rules).decision, 'ask', 'an unanchored allow glob approves nothing');
  assert.equal(decide({ tool: 'WebFetch', input: { url: 'https://example.com/x' } }, rules).decision, 'allow');
  assert.equal(decide({ tool: 'WebFetch', input: { url: 'https://evil.example.org/' } }, rules).decision, 'ask');
  const mcp = [layer('project', { allow: ['mcp__github__get_*', 'mcp__puppeteer'] })];
  assert.equal(decide({ tool: 'mcp__github__get_issue' }, mcp).decision, 'allow');
  assert.equal(decide({ tool: 'mcp__github__create_issue' }, mcp).decision, 'ask');
  assert.equal(decide({ tool: 'mcp__puppeteer__navigate' }, mcp).decision, 'allow', 'mcp__server covers every tool of the server');
  const readAsk = [layer('project', { ask: ['Read(docs/**)'] })];
  assert.equal(decide({ tool: 'Grep', path: 'docs/' + 'a' }, readAsk).decision, 'ask', 'Read rules cover Grep and Glob');
  assert.equal(decide({ tool: 'Edit', path: 'docs/a' }, readAsk).decision, 'ask', 'no rule allows the edit');
  assert.equal(decide({ tool: 'NotebookEdit', path: '.env' }, [layer('project', { deny: ['Read(.env)'] })]).decision, 'ask', 'a Read deny does not cover NotebookEdit');
});

test('decide: ! carves paths out of earlier rules in the same list, never out of a blocked folder or another file', () => {
  const carve = [layer('project', { deny: ['Read(*.env)', 'Read(!sample.env)', 'Read(secrets/**)', 'Read(!secrets/public/**)'] })];
  assert.equal(decide({ tool: 'Read', path: 'config/prod.env' }, carve).decision, 'deny');
  assert.equal(decide({ tool: 'Read', path: 'config/sample.env' }, carve).decision, 'allow');
  assert.equal(decide({ tool: 'Read', path: 'secrets/public/readme.md' }, carve).decision, 'deny', 'a folder blocked as a whole stays blocked');
  const first = [layer('project', { deny: ['Read(!sample.env)', 'Read(*.env)'] })];
  assert.equal(decide({ tool: 'Read', path: 'sample.env' }, first).decision, 'deny', 'a ! rule listed first carves nothing');
  const other = [layer('managed', { deny: ['Read(./.env)'] }), layer('project', { deny: ['Read(!.env)'] })];
  assert.equal(decide({ tool: 'Read', path: '.env' }, other).decision, 'deny', 'a carve-out reaches only its own file');
});

test('decide: absolute paths with a working directory (CCDV-P drill 24\'s managed deny rules)', () => {
  const cwd = '/srv/payments-api';
  const deny = rules => [layer('managed', { deny: rules })];
  const solution = deny(['Read(.env)', 'Read(.env.*)', 'Read(secrets/**)']);
  for (const p of ['.env', 'services/api/.env', 'services/api/.env.production', 'secrets/prod.json', 'config/secrets/db/password.txt'])
    assert.equal(decide({ tool: 'Read', path: `${cwd}/${p}` }, solution, { cwd }).decision, 'deny', p);
  for (const p of ['src/env.ts', 'docs/secrets-handling.md', 'README.md'])
    assert.equal(decide({ tool: 'Read', path: `${cwd}/${p}` }, solution, { cwd }).decision, 'allow', p);
  const mutant = deny(['Read(./.env)', 'Read(./.env.*)', 'Read(/secrets/**)']);
  assert.equal(decide({ tool: 'Read', path: `${cwd}/services/api/.env` }, mutant, { cwd }).decision, 'allow');
  assert.equal(decide({ tool: 'Read', path: `${cwd}/config/secrets/db/password.txt` }, mutant, { cwd }).decision, 'allow');
});

test('findRule: the CCDV-F drill 22 deny list stops the plain dangerous forms and nothing ordinary', () => {
  const deny = ['Read(./.env)', 'Bash(git push --force *)', 'Bash(git push -f *)', 'Bash(git push * --force*)', 'Bash(git push * -f)', 'Bash(rm -rf /*)', 'Bash(rm -rf ~*)'];
  for (const c of ['git push --force origin main', 'git push -f', 'rm -rf /', 'rm -rf ~', 'npm test && rm -rf /']) assert.ok(findRule(deny, bash(c)), c);
  for (const c of ['git push origin main', 'rm -rf dist', 'npm test']) assert.equal(findRule(deny, bash(c)), null, c);
});

test('effective(): a scalar setting from the highest-precedence file; modelKind', () => {
  const layers = [layer('user', {}, { model: 'opus' }), layer('project', {}, { model: 'claude-sonnet-5-5' }), layer('local', {}, { env: { A: '1' } })];
  assert.deepEqual(effective(layers, 'model'), { value: 'claude-sonnet-5-5', file: 'project.json', source: 'project' });
  assert.deepEqual(effective([...layers, layer('managed', {}, { model: 'claude-haiku-5-5' })], 'model').source, 'managed');
  assert.equal(effective(layers, 'env.A').value, '1');
  assert.deepEqual(effective(layers, 'nothing'), { value: undefined, file: null, source: null });
  assert.equal(modelKind('claude-sonnet-5-5'), 'pinned');
  assert.equal(modelKind('opusplan'), 'alias');
  assert.equal(modelKind('Sonnet'), 'alias');
  assert.equal(modelKind('claude-sonnet-4'), 'unknown');
  assert.equal(modelKind(undefined), 'unknown');
});

test('rule-file paths: the memory page\'s table, invalid patterns, braces and their budget', () => {
  const rows = [
    ['**/*.ts', 'a/b/c.ts', true], ['src/**/*', 'src/a/b.md', true], ['src/**/*', 'lib/src/a.md', false],
    ['*.md', 'docs/a/b.md', true], ['/*.md', 'README.md', true], ['/*.md', 'docs/a.md', false],
    ['src/components/*.tsx', 'src/components/Button.tsx', true], ['src/components/*.tsx', 'src/components/x/Button.tsx', false],
    ['src/billing/**/*.ts', 'src/billing/ledger/post-entry.ts', true], ['src/billing/*.ts', 'src/billing/ledger/post-entry.ts', false],
    ['photos [2024/**', 'photos [2024/a.jpg', false], ['photos \\[2024/**', 'photos [2024/a.jpg', true],
  ];
  for (const [p, f, expected] of rows) assert.equal(ruleGlobMatches(p, f), expected, `${p} vs ${f}`);
  assert.deepEqual(expandBraces('src/*.{ts,tsx}'), ['src/*.ts', 'src/*.tsx']);
  assert.equal(expandBraces('{a,b}/{c,d}/*.{ts,tsx}').length, 8);
  assert.deepEqual(expandBraces('a{x}b'), ['a{x}b'], 'a group without a comma is literal');
  assert.deepEqual(expandBraces('a\\{b,c}'), ['a\\{b,c}']);
  assert.deepEqual(expandBraces('{a,{b,c}}'), ['a', 'b', 'c']);
  const huge = '{a,b,c,d,e,f,g,h,i,j}{a,b,c,d,e,f,g,h,i,j}{a,b,c,d,e,f,g,h,i,j}{a,b}.ts';
  assert.deepEqual(expandPaths([huge, 'x.{md,txt}']), [huge, 'x.md', 'x.txt'], 'over the budget: used unexpanded');
  assert.ok(!pathsMatch([huge], 'aaa.ts'), 'its literal braces match no files');
  assert.ok(pathsMatch(['src/*.{ts,tsx}'], 'src/a.tsx'));
  assert.deepEqual(pathsList('src/*.{ts,tsx}, lib/*.ts'), ['src/*.{ts,tsx}', 'lib/*.ts']);
  assert.deepEqual(pathsList(['a', ' b ']), ['a', 'b']);
  assert.equal(pathsList(undefined), null);
  assert.deepEqual(ruleScope('---\npaths:\n  - "**/*.test.ts"\n---\n# Tests\n'), { paths: ['**/*.test.ts'] });
  assert.deepEqual(ruleScope('# No frontmatter\n'), { paths: null });
  const unquoted = ruleScope('---\npaths: *.test.ts\n---\n# Tests\n');
  assert.equal(unquoted.paths, null, 'YAML that does not parse: the rule loads at launch');
  assert.match(unquoted.error, /\S/);
});

test('hook matchers: exact names, lists, and regular expressions', () => {
  for (const m of [undefined, null, '', '*']) assert.ok(matcherMatches(m, 'Bash'));
  assert.ok(matcherMatches('Bash', 'Bash'));
  assert.ok(!matcherMatches('bash', 'Bash'), 'case-sensitive');
  assert.ok(!matcherMatches('Bas', 'Bash'), 'a plain name is exact, not a prefix');
  assert.ok(matcherMatches('Edit|Write', 'Write'));
  assert.ok(matcherMatches('Edit, Write', 'Write'));
  assert.ok(matcherMatches('Edit.*', 'NotebookEdit'), 'a regular expression is unanchored');
  assert.ok(matcherMatches('mcp__proddb__.*', 'mcp__proddb__execute'));
  assert.ok(!matcherMatches('mcp__proddb', 'mcp__proddb__execute'), 'a plain server name is an exact tool name');
  assert.ok(!matcherMatches('(', 'Bash'), 'an invalid regular expression matches nothing');
  assert.ok(!matcherMatches(42, 'Bash'));
});

test('`if` filters: the hooks guide\'s table, file paths, and events without `if`', () => {
  const call = command => ({ tool_name: 'Bash', tool_input: { command } });
  assert.ok(ifMatches('Bash(git *)', call('git push')));
  assert.ok(ifMatches('Bash(git *)', call('npm test && git push')));
  assert.ok(ifMatches('Bash(git *)', call('echo $(git log)')));
  assert.ok(!ifMatches('Bash(git *)', call('echo $(date)')));
  assert.ok(ifMatches('Bash(git push *)', call('echo $(date)')), 'more than the command name: runs anyway on $( )');
  assert.ok(ifMatches('Bash(git push *)', call('echo $HOME')));
  assert.ok(ifMatches('Bash(rm *)', call('FOO=1 rm -rf x')), 'leading assignments are stripped');
  assert.ok(ifMatches('Bash(rm *)', call('npm test &&')), 'a command that can\'t be split runs the hook');
  assert.ok(!ifMatches('Bash(rm *)', { tool_name: 'Write', tool_input: { file_path: 'a' } }));
  assert.ok(ifMatches('Write(*.ts)', { tool_name: 'Write', tool_input: { file_path: '/project/src/a.ts' }, cwd: '/project' }));
  assert.ok(!ifMatches('Edit(*.ts)', { tool_name: 'Write', tool_input: { file_path: '/project/src/a.ts' }, cwd: '/project' }));
  assert.ok(ifMatches('Grep(TODO*)', { tool_name: 'Grep', tool_input: { pattern: 'TODO: fix' } }));
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'a', if: 'Bash(git *)' }, { type: 'command', command: 'b' }, { type: 'http', url: 'x' }] }],
      Stop: [{ matcher: 'ignored', hooks: [{ type: 'command', command: 'c' }, { type: 'command', command: 'd', if: 'Bash(*)' }] }],
    },
  };
  assert.deepEqual(preToolUseHandlers(settings, call('git push')).map(h => h.command), ['a', 'b']);
  assert.deepEqual(preToolUseHandlers(settings, call('npm test')).map(h => h.command), ['b']);
  assert.deepEqual(preToolUseHandlers(settings, { tool_name: 'Monitor', tool_input: { command: 'git log -f' } }).map(h => h.command), ['a', 'b'], 'a Bash matcher also fires for Monitor');
  assert.deepEqual(hookHandlers(settings, 'Stop', {}).map(h => h.command), ['c'], 'Stop ignores matchers; a handler with if does not run there');
  assert.deepEqual(hookHandlers(settings, 'PreToolUse', call('x'), { types: ['http'] }).map(h => h.url), ['x']);
  assert.deepEqual(preToolUseHandlers({}, call('x')), []);
});

test('PreToolUse outcomes: the exit code and stdout table', () => {
  const out = (r, o) => preToolUseOutcome({ code: 0, stdout: '', stderr: '', timedOut: false, ...r }, o);
  const json = (decision, extra = {}) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: `because ${decision}` }, ...extra });
  assert.deepEqual([out({ code: 2, stderr: 'no rm -rf\n' }).blocked, out({ code: 2, stderr: 'no rm -rf\n' }).reason, out({ code: 2 }).via], [true, 'no rm -rf', 'exit 2']);
  assert.deepEqual([out({ stdout: json('deny') }).blocked, out({ stdout: json('deny') }).reason], [true, 'because deny']);
  assert.equal(out({ stdout: json('ask') }).decision, 'ask');
  assert.equal(out({ stdout: json('ask') }).blocked, false);
  assert.equal(out({}).decision, null, 'exit 0 and no output: no decision');
  assert.equal(out({ stdout: 'all good' }).error, null, 'plain text on exit 0 is fine');
  const crash = out({ code: 1, stderr: 'TypeError: x\n  at y' });
  assert.deepEqual([crash.blocked, crash.error, crash.nonBlockingError], [false, 'exit 1: TypeError: x', 'exit 1: TypeError: x']);
  assert.equal(out({ code: 1, stdout: json('deny') }).blocked, true, 'valid JSON decides on any exit code but 2');
  const allowOn1 = out({ code: 1, stdout: json('allow') });
  assert.deepEqual([allowOn1.decision, allowOn1.blocked, allowOn1.error], ['allow', false, null], 'and the exit code is ignored: no error');
  const failClosed = out({ code: 1, stdout: json('deny') }, { onFailure: 'block' });
  assert.deepEqual([failClosed.blocked, failClosed.failClosed], [true, true]);
  assert.match(out({ code: 127 }, { onFailure: 'block' }).reason, /failed \(exit 127\); blocking because onFailure is "block"/);
  assert.deepEqual([out({ code: null, timedOut: true }).blocked, out({ code: null, timedOut: true }).error], [false, 'timed out'], 'a timed-out command hook does not block');
  assert.match(out({ code: null, timedOut: true }, { onFailure: 'block' }).reason, /timed out; blocking because onFailure is "block"/);
  assert.match(out({ stdout: '{ not json }' }).error, /isn't valid JSON/);
  assert.equal(out({ stdout: '{ not json }' }, { onFailure: 'block' }).blocked, true);
  assert.match(out({ stdout: json('nope') }).error, /permissionDecision "nope" is not allow, deny, ask or defer/);
  const noEvent = out({ stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny' } }) });
  assert.equal(noEvent.blocked, false);
  assert.match(noEvent.problems[0], /needs hookEventName: "PreToolUse"/);
  const legacy = JSON.stringify({ decision: 'block', reason: 'old style' });
  assert.deepEqual([out({ stdout: legacy }).decision, out({ stdout: legacy }).reason, out({ stdout: legacy }).blocked], ['deny', 'old style', true], 'the deprecated top-level decision still maps (hooks docs)');
  assert.match(out({ stdout: legacy }).problems[0], /top-level "decision" is deprecated/);
  assert.equal(out({ stdout: JSON.stringify({ decision: 'approve' }) }).decision, 'allow');
  assert.equal(out({ stdout: legacy }, { legacyDecision: 'ignore' }).blocked, false, "'ignore' leaves it out");
  assert.match(out({ stdout: legacy }, { legacyDecision: 'error' }).error, /top-level "decision" is not how PreToolUse decides/);
  assert.match(out({ stdout: JSON.stringify({ permissionDecision: 'deny' }) }).problems[0], /permissionDecision at the top level is ignored/);
  assert.equal(out({ code: 2, stderr: 'from stderr', stdout: json('deny') }).reason, 'because deny', 'exit 2 with a JSON deny reason uses it');
});

const project = async (t, files) => {
  const dir = await mkdtemp(join(tmpdir(), 'claude-code-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
    if (name.endsWith('.sh')) await chmod(join(dir, name), 0o755);
  }
  return dir;
};

const GUARD = `#!/bin/sh
input="$(cat)"
case "$input" in
  *'"rm -rf'*) echo "blocked by $(basename "$0") in $PWD for $CLAUDE_PROJECT_DIR: no recursive deletes" >&2; exit 2;;
  *'"git push'*) printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"push?"}}';;
  *'not json'*) exit 2;;
  *'crash'*) exit 3;;
esac
exit 0
`;

test('simulatePreToolUse runs the handlers as Claude Code does: exec form, shell form, CLAUDE_PROJECT_DIR, cwd', async t => {
  const dir = await project(t, { '.claude/hooks/guard.sh': GUARD, 'src/.keep': '' });
  const settings = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: '${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.sh', args: [] }] },
        { matcher: 'Write', hooks: [{ type: 'command', command: '"$CLAUDE_PROJECT_DIR"/.claude/hooks/guard.sh' }] },
      ],
    },
  };
  const call = command => ({ tool_name: 'Bash', tool_input: { command } });
  const blocked = await simulatePreToolUse(settings, call('rm -rf /'), { projectDir: dir, cwd: join(dir, 'src') });
  assert.deepEqual([blocked.fired, blocked.blocked, blocked.decision, blocked.codes], [1, true, 'deny', [2]]);
  assert.equal(blocked.reasons[0], `blocked by guard.sh in ${join(dir, 'src')} for ${dir}: no recursive deletes`, 'runs in the call\'s cwd with CLAUDE_PROJECT_DIR set');
  const ask = await simulatePreToolUse(settings, call('git push'), { projectDir: dir });
  assert.deepEqual([ask.blocked, ask.decision], [false, 'ask']);
  const fine = await simulatePreToolUse(settings, call('npm test'), { projectDir: dir });
  assert.deepEqual([fine.blocked, fine.errors, fine.codes], [false, [], [0]]);
  const shellBlocks = await simulatePreToolUse(settings, { tool_name: 'Write', tool_input: { command: 'rm -rf x' } }, { projectDir: dir });
  assert.equal(shellBlocks.blocked, true, 'shell form expands "$CLAUDE_PROJECT_DIR"');
  const none = await simulatePreToolUse(settings, { tool_name: 'Read', tool_input: {} }, { projectDir: dir });
  assert.deepEqual([none.fired, none.blocked], [0, false]);
});

test('simulatePreToolUse: input it can\'t read, failures, and onFailure "block"', async t => {
  const dir = await project(t, { 'guard.sh': GUARD });
  const handler = extra => ({ hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${dir}/guard.sh`, args: [], ...extra }] }] } });
  const call = { tool_name: 'Bash', tool_input: { command: 'crash' } };
  const open = await simulatePreToolUse(handler(), call, { projectDir: dir });
  assert.deepEqual([open.blocked, open.codes, open.errors], [false, [3], ['exit 3']]);
  const closed = await simulatePreToolUse(handler({ onFailure: 'block' }), call, { projectDir: dir });
  assert.deepEqual([closed.blocked, closed.failClosedOnly], [true, true]);
  const missing = await simulatePreToolUse({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `${dir}/nope.sh`, args: [], onFailure: 'block' }] }] } }, call, { projectDir: dir });
  assert.deepEqual([missing.blocked, missing.failClosedOnly], [true, true], 'a hook that can\'t start fails closed too');
  const garbage = await simulatePreToolUse(handler(), call, { projectDir: dir, input: 'not json {' });
  assert.deepEqual([garbage.blocked, garbage.failClosedOnly], [true, false], 'the event JSON can be replaced');
});

test('hookOutcome runs one command on one event (shell form through sh -c by default, as on Linux)', async t => {
  const dir = await project(t, { 'guard.sh': GUARD });
  const deny = await hookOutcome(`sh ${dir}/guard.sh`, { tool_name: 'Bash', tool_input: { command: 'rm -rf x' } }, { cwd: dir });
  assert.deepEqual([deny.decision, deny.via, deny.code], ['deny', 'exit 2', 2]);
  const legacy = await hookOutcome(`echo '{"decision":"block","reason":"r"}'`, {}, { cwd: dir, legacyDecision: 'error' });
  assert.match(legacy.error, /top-level "decision"/);
  const slow = await hookOutcome('sleep 5', {}, { cwd: dir, timeout: 200 });
  assert.deepEqual([slow.timedOut, slow.error], [true, 'timed out']);
});

test('Agent SDK callbacks: matchers, failures, onFailure, timeouts and decision precedence', async () => {
  const input = { tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' }, tool_use_id: 'toolu_1' };
  const deny = async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'not there' } });
  const ask = async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } });
  const both = await sdkPreToolUse({ PreToolUse: [{ matcher: 'Edit|Write', hooks: [ask, deny] }, { matcher: 'Bash', hooks: [() => { throw new Error('never'); }] }] }, input);
  assert.deepEqual([both.decision, both.reason, both.fired], ['deny', 'not there', 2]);
  const thrown = await sdkPreToolUse({ PreToolUse: [{ hooks: [() => { throw new Error('bug'); }] }] }, input);
  assert.deepEqual([thrown.decision, thrown.problems.length], [null, 1], 'a failed callback lets the call go ahead');
  const blocked = await sdkPreToolUse({ PreToolUse: [{ hooks: [() => undefined], onFailure: 'block' }] }, input);
  assert.equal(blocked.decision, 'deny', 'returning nothing is a failure; onFailure "block" blocks');
  const slow = await sdkPreToolUse({ PreToolUse: [{ hooks: [() => new Promise(() => {})] }] }, input, { timeoutMs: 50 });
  assert.equal(slow.decision, 'deny', 'a PreToolUse callback that times out blocks the call');
  const wrongEvent = await sdkPreToolUse({ PreToolUse: [{ hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PostToolUse', permissionDecision: 'deny' } })] }] }, input);
  assert.equal(wrongEvent.decision, null);
  assert.match(wrongEvent.problems[0], /hookEventName: "PreToolUse"/);
  const topLevel = await sdkPreToolUse({ PreToolUse: [{ hooks: [async () => ({ permissionDecision: 'deny' })] }] }, input);
  assert.equal(topLevel.decision, null);
  const legacy = { PreToolUse: [{ hooks: [async () => ({ decision: 'block', reason: 'old style' })] }] };
  const mapped = await sdkPreToolUse(legacy, input);
  assert.deepEqual([mapped.decision, mapped.reason], ['deny', 'old style'], 'the deprecated top-level decision still maps');
  assert.match(mapped.problems[0], /deprecated/);
  assert.equal((await sdkPreToolUse(legacy, input, { legacyDecision: 'ignore' })).decision, null);
  const seen = [];
  await runSdkHooks({ PreToolUse: [{ hooks: [(i, id, { signal }) => { seen.push(id, i.tool_name, signal instanceof AbortSignal); i.tool_name = 'x'; return {}; }] }] }, { ...input, hook_event_name: 'PreToolUse' });
  assert.deepEqual(seen, ['toolu_1', 'Edit', true]);
  const notList = await runSdkHooks({ PreToolUse: { hooks: [] } }, { hook_event_name: 'PreToolUse' });
  assert.match(notList.problems[0], /must be a list of matchers/);
});

test('Agent SDK Stop: block with a reason or additionalContext keeps Claude working', async () => {
  const s = await sdkStop({ Stop: [{ matcher: 'anything', hooks: [async () => ({ decision: 'block', reason: 'run the tests first' })] }] }, { stop_hook_active: false });
  assert.deepEqual([s.block, s.reason, s.fired], [true, 'run the tests first', 1]);
  const ctx = await sdkStop({ Stop: [{ hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: 'one more thing' } })] }] }, {});
  assert.deepEqual([ctx.block, ctx.reason], [true, 'one more thing']);
  const failed = await sdkStop({ Stop: [{ hooks: [() => { throw new Error('x'); }], onFailure: 'block' }] }, {});
  assert.equal(failed.block, false, 'Stop ignores onFailure');
  const wrong = await sdkStop({ Stop: [{ hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'Stop', permissionDecision: 'deny' } })] }] }, {});
  assert.match(wrong.problems[0], /permissionDecision belongs to PreToolUse/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DomUtils as dom, parseDocument } from 'htmlparser2';
import { createCatalog, gitCheckout, globRegex } from '../study/catalog.mjs';
import { parseCourse } from '../lib/course.mjs';
import { DEMO, demoCourse } from './helpers.mjs';

const tags = (html, name) => dom.getElementsByTagName(name, parseDocument(html).children);
const demoConfig = parseCourse(await readFile(join(DEMO, 'course.yaml'), 'utf8'));

// Keep each synthetic Git index isolated. No commit, author identity or network is needed.
const fixture = async (t, tracked) => {
  const dir = await mkdtemp(join(tmpdir(), 'catalog-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, stdio: 'pipe' });
  const put = async (path, text) => {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  };
  git('init', '--quiet');
  for (const [path, text] of Object.entries(tracked)) await put(path, text);
  git('add', '-f', '--', ...Object.keys(tracked));
  return { dir, put, git };
};

test('follow the demo syllabus → lesson 10 → drill 01 → lesson heading', async t => {
  const course = await createCatalog(await demoCourse(t), demoConfig);
  const roadmap = 'docs/00-roadmap.md';
  const lesson = 'docs/10-tool-design.md';
  const drill = 'drills/01-tool-schema.md';
  assert.equal(course.pages.get(roadmap).title, '00: Syllabus');
  assert.match(course.render(roadmap), /<table>/);
  assert.ok(course.render(roadmap).includes(`href="/read/${lesson}"`));
  assert.ok(course.render(lesson).includes(`href="/read/${drill}"`));
  assert.match(course.render(lesson), /id="strict-input-schemas"/);
  assert.match(course.render(drill), /<details><summary>Hints<\/summary>/);
  assert.match(course.render('docs/self-check.md'), /<a href="\/read\/docs\/10-tool-design\.md#strict-input-schemas">10<\/a>/);
  assert.equal(course.pages.get('drills/solutions/02/files/greet.sh').kind, 'code');
  assert.equal(course.pages.get('drills/fixtures/01/start/tools.json').kind, 'code');
  assert.match(course.render('drills/solutions/02'), /href="\/read\/drills\/solutions\/02\/files"/);
  // Checkers, mutants and the manifest are not course pages.
  for (const path of ['drills/checks/01.mjs', 'drills/mutants/01-days-unbounded/expect', 'course.yaml', 'bin/course'])
    assert.ok(!course.pages.has(path), path);
});

test('frontmatter is data, not prose: the reader gets it as meta and never shows it', async t => {
  const course = await createCatalog(await demoCourse(t), demoConfig);
  const page = course.pages.get('drills/01-tool-schema.md');
  assert.deepEqual(page.meta, { kind: 'artifact', minutes: 15, tasks: ['1.1', '1.2'] });
  assert.equal(page.title, 'Drill 01: Define a forecast tool');
  assert.doesNotMatch(course.render('drills/01-tool-schema.md'), /kind: artifact|<hr>\s*<h2>/);
  assert.deepEqual(course.pages.get('docs/10-tool-design.md').meta, { tasks: ['1.1', '1.2'] });
  const { dir } = await fixture(t, { 'README.md': '---\nkind: [unclosed\n---\n# Broken\n' });
  await assert.rejects(createCatalog(dir), /README\.md: frontmatter/);
});

test('every demo link reaches a catalog page and an existing heading, or HTTP(S)', async t => {
  const course = await createCatalog(await demoCourse(t), demoConfig);
  const trees = new Map([...course.pages.keys()].map(path => [path, parseDocument(course.render(path))]));
  for (const [path, tree] of trees) {
    for (const link of dom.getElementsByTagName('a', tree.children)) {
      const { href, rel } = link.attribs;
      if (/^https?:\/\//.test(href)) {
        assert.equal(rel, 'noopener noreferrer');
        continue;
      }
      assert.ok(href.startsWith('/read/'), `${path}: ${href}`);
      const [to, id] = href.slice(6).split('#').map(decodeURIComponent);
      assert.ok(trees.has(to), `${path}: ${href}`);
      if (id) assert.ok(dom.getElementById(id, trees.get(to).children), `${path}: ${href}`);
    }
    assert.equal(dom.findAll(n => n.attribs?.class === 'reader-unavailable', tree.children).length, 0, path);
  }
});

test('globs: ** spans directories, * and ? stay within one, and the rest is literal', () => {
  assert.ok(globRegex('docs/*.md').test('docs/10-a.md'));
  assert.ok(!globRegex('docs/*.md').test('docs/sub/10-a.md'));
  assert.ok(globRegex('app/**').test('app/src/deep/x.ts'));
  assert.ok(globRegex('app/**/*.js').test('app/x.js'));
  assert.ok(globRegex('app/**/*.js').test('app/a/b/x.js'));
  assert.ok(globRegex('a?c.md').test('abc.md'));
  assert.ok(!globRegex('a.c').test('abc'));
  assert.ok(!globRegex('(x)+').test('xx'));
});

test('course reader patterns add listings and pages; nothing else enters', async t => {
  const { dir } = await fixture(t, {
    'README.md': '# Course',
    'app/server.js': 'const x = 1;\n',
    'app/notes.md': '# App notes',
    'app/logo.png': 'binary',
    'extra/guide.md': '# Guide',
    'secret.md': '# Not listed',
  });
  const plain = await createCatalog(dir);
  assert.deepEqual([...plain.pages.keys()].sort(), ['README.md']);
  const course = await createCatalog(dir, { reader: { include: ['extra/*.md'], listings: ['app/**'] } });
  assert.deepEqual([...course.pages.keys()].sort(), ['README.md', 'app', 'app/notes.md', 'app/server.js', 'extra', 'extra/guide.md']);
  assert.equal(course.pages.get('app/notes.md').kind, 'markdown');
  assert.equal(course.pages.get('app/notes.md').listing, true, 'Markdown under a listing pattern is marked');
  assert.equal(course.pages.get('extra/guide.md').listing, undefined);
  assert.ok(tags(course.render('app/server.js'), 'span').some(s => s.attribs.class === 'hljs-keyword'));
});

test('a course in a folder of a larger checkout sees only its own files, by course-relative path', async t => {
  const { dir } = await fixture(t, {
    'README.md': '# The forge',
    'docs/forge.md': '# Not the course',
    'examples/demo/README.md': '# Demo',
    'examples/demo/docs/10-lesson.md': '# Lesson',
  });
  const course = await createCatalog(join(dir, 'examples/demo'));
  assert.deepEqual([...course.pages.keys()].sort(), ['README.md', 'docs', 'docs/10-lesson.md']);
  assert.equal(course.pages.get('README.md').title, 'Demo');
  assert.deepEqual(await gitCheckout(join(dir, 'examples/demo')), { gitDir: join(dir, '.git'), top: dir });
  const outside = await mkdtemp(join(tmpdir(), 'catalog-none-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  assert.equal(await gitCheckout(outside), null);
  await assert.rejects(createCatalog(outside), /not inside a Git checkout/);
});

test('Containerfile listings and labelled examples get colour without changing copied text', async t => {
  const source = '# Build stage\nFROM base AS build\nRUN printf "%s" "<ready> & done"\n';
  const path = 'drills/solutions/01/Containerfile';
  const fenced = language => '```' + language + '\n' + source + '```\n';
  const { dir } = await fixture(t, { [path]: source, 'README.md': ['Dockerfile', 'containerfile', 'bash', ''].map(fenced).join('\n') });
  const catalog = await createCatalog(dir);
  const [docker, container, shell, plain] = tags(catalog.render('README.md'), 'code');
  // An unlabelled fence is left plain rather than guessed at.
  assert.equal(dom.getElementsByTagName('span', plain.children).length, 0);
  for (const block of [tags(catalog.render(path), 'code')[0], docker, container]) {
    assert.equal(dom.textContent(block), source);
    const spans = dom.getElementsByTagName('span', block.children);
    assert.ok(spans.some(s => s.attribs.class === 'hljs-keyword' && dom.textContent(s) === 'FROM'));
    assert.equal(dom.getElementsByTagName('ready', block.children).length, 0);
  }
  assert.equal(dom.textContent(shell), source);
  assert.ok(dom.getElementsByTagName('span', shell.children).some(s => s.attribs.class === 'hljs-built_in'));
});

test('shell, JavaScript, TypeScript, Python, JSON and YAML listings are highlighted', async t => {
  const { dir } = await fixture(t, {
    'drills/solutions/01/a.sh': '# comment\necho hi\n',
    'drills/solutions/01/b.mjs': 'export const x = 1;\n',
    'drills/solutions/01/c.ts': 'interface A { b: string }\n',
    'drills/solutions/01/d.py': 'def f():\n    return 1\n',
    'drills/solutions/01/e.json': '{ "a": 1 }\n',
    'drills/solutions/01/f.yaml': 'a: 1\n',
  });
  const catalog = await createCatalog(dir);
  const classes = path => new Set(tags(catalog.render(`drills/solutions/01/${path}`), 'span').map(s => s.attribs.class));
  assert.ok(classes('a.sh').has('hljs-comment'));
  assert.ok(classes('b.mjs').has('hljs-keyword'));
  assert.ok(classes('c.ts').has('hljs-keyword'));
  assert.ok(classes('d.py').has('hljs-keyword'));
  assert.ok(classes('e.json').has('hljs-attr'));
  assert.ok(classes('f.yaml').has('hljs-attr'));
});

test('heading permalinks use the original title, without a paragraph mark or nested links', async t => {
  const { dir } = await fixture(t, { 'README.md': '# **Tool** definitions\n\n## See [the title](#tool-definitions)' });
  const html = (await createCatalog(dir)).render('README.md');
  const [title] = tags(html, 'h1');
  assert.equal(dom.textContent(title), 'Tool definitions');
  assert.equal(title.attribs.id, 'tool-definitions');
  const [permalink] = dom.getElementsByTagName('a', title.children);
  assert.equal(permalink.attribs.href, '/read/README.md#tool-definitions');
  assert.match(html, /<strong>Tool<\/strong>/);
  const [section] = tags(html, 'h2');
  assert.equal(dom.textContent(section), 'See the title');
  assert.equal(dom.getElementsByTagName('a', section.children).length, 1);
});

test('the explicit root, matching names and regular tracked blobs are all required', async t => {
  const { dir, put, git } = await fixture(t, {
    'README.md': '# Public course',
    'docs/private.local': 'Private tracked note',
    '.env': 'Private tracked configuration',
    'docs/00-roadmap.md': '# Public roadmap',
  });
  await put('README.md', '# Unstaged private replacement');
  await put('docs/references.md', 'Untracked file at an approved name');
  await symlink('private.local', join(dir, 'docs/01-setup.md'));
  git('add', 'docs/01-setup.md');

  const catalog = await createCatalog(dir);
  assert.equal(catalog.pages.get('README.md').title, 'Public course');
  assert.deepEqual([...catalog.pages.keys()].sort(), ['README.md', 'docs', 'docs/00-roadmap.md']);
  for (const path of ['docs/references.md', '.env', '../README.md', 'docs/../README.md', '/read/README.md']) {
    assert.throws(() => catalog.render(path), RangeError);
  }
  await assert.rejects(() => createCatalog('.'), /absolute repository root/);
  // A subfolder is a course of its own: nothing above it is reachable.
  assert.ok(!(await createCatalog(join(dir, 'docs'))).pages.has('README.md'));
});

test('sanitize authored HTML, keep code literal, and never leave an unsupported link clickable', async t => {
  const code = '<b>literal code & punctuation</b>\n';
  const { dir } = await fixture(t, {
    'README.md': [
      '# **Read** this', '', '## A + B', '', '## A + B', '',
      '<details open onclick="ignored"><summary>Try first</summary>',
      '<a href="docs/references.md#more">raw link</a></details>', '',
      '<script>discard-this-marker</script>', '<img src="https://invalid.example/pixel">', '',
      '[same heading](#a--b-1) [drill index](drills/) [file list](drills/solutions/)', '',
      '[offsite](https://example.org/learn?q=x) [missing](#no-such-heading)', '',
      '[untracked](docs/not-a-page.md) [outside](../README.md)', '',
      '<a href="javascript:">unsafe scheme</a> <a href="//example.org/no">protocol relative</a>',
      '<a href="%2Foutside">absolute</a> <a href="docs/%ZZ.md">malformed</a>', '',
      '```html', code.trimEnd(), '```',
    ].join('\n'),
    'docs/references.md': '## More',
    'drills/README.md': '# Drills',
    'drills/solutions/01/x.html': code,
  });
  const catalog = await createCatalog(dir);
  const html = catalog.render('README.md');
  assert.equal(catalog.pages.get('README.md').title, 'Read this');
  assert.doesNotMatch(html, /onclick|<script|discard-this-marker|<img|<details open|javascript:/i);
  assert.match(html, /<details><summary>Try first<\/summary>/);
  const links = new Map(tags(html, 'a').map(link => [dom.textContent(link), link.attribs]));
  assert.equal(links.get('raw link').href, '/read/docs/references.md#more');
  assert.equal(links.get('same heading').href, '/read/README.md#a--b-1');
  assert.equal(links.get('drill index').href, '/read/drills/README.md');
  assert.equal(links.get('file list').href, '/read/drills/solutions');
  assert.deepEqual({ ...links.get('offsite') }, { href: 'https://example.org/learn?q=x', rel: 'noopener noreferrer' });
  const disabled = tags(html, 'span').map(node => dom.textContent(node));
  for (const label of ['missing', 'untracked', 'outside', 'unsafe scheme', 'protocol relative', 'absolute', 'malformed']) {
    assert.ok(!links.has(label));
    assert.ok(disabled.includes(`${label} (not available in this reader)`), label);
  }
  for (const page of [html, catalog.render('drills/solutions/01/x.html')]) {
    const [block] = tags(page, 'code');
    assert.equal(dom.textContent(block), code);
    assert.ok(block.children.every(child => child.type === 'text'));
  }
});

test('extra markers wrap a section or a passage in a collapsible extra', async t => {
  const source = [
    '# Lesson', '', 'Intro.', '',
    '<!-- extra -->', '## Under the hood', '', 'Why it works.', '', '### Deeper', '', 'More.', '',
    '<!-- extra -->', '## History', '', 'Long ago.', '',
    '## Commands', '', 'Keep this.', '',
    '<!-- extra -->', 'An aside.', '', '- and a list', '<!-- /extra -->', '',
    'Still kept.', '', '```bash', '# <!-- extra --> stays text in code', '```', '',
    '<!-- extra -->', '## Last word', '', 'Optional.', '', '---', 'Footer nav.', '',
  ].join('\n');
  const { dir } = await fixture(t, { 'README.md': source });
  const html = (await createCatalog(dir)).render('README.md');
  const sections = tags(html, 'section');
  assert.deepEqual(sections.map(s => s.attribs.class), ['extra', 'extra', 'extra', 'extra']);
  const text = sections.map(s => dom.textContent(s).replace(/\s+/g, ' ').trim());
  assert.equal(text[0], 'Under the hood Why it works. Deeper More.');
  assert.equal(text[1], 'History Long ago.');
  assert.equal(text[2], 'An aside. and a list');
  assert.equal(text[3], 'Last word Optional.');
  assert.match(html, /<hr>\s*<p>Footer nav\.<\/p>/);
  for (const s of sections) assert.equal(s.children[0].attribs.class, 'extra-in');
  assert.match(html, /<h2 id="under-the-hood" class="extra-h">/);
  assert.match(html, /<h2 id="commands">/);
  assert.ok(!/x-extra/.test(html));
  assert.match(html, /# &lt;!-- extra --&gt; stays text in code/);
});

test('malformed extra markers stop the reader at startup', async t => {
  for (const source of [
    '# A\n\n<!-- extra -->\nAn aside without an end.\n',
    '# A\n\n<!-- /extra -->\n',
    '# A\n\n- item <!-- extra -->\n',
  ]) {
    const { dir } = await fixture(t, { 'README.md': source });
    await assert.rejects(createCatalog(dir), /extra/, source);
  }
});

test('environment markers label platform instructions without hiding shared material', async t => {
  const source = [
    '# Setup', '',
    '<!-- env:mac -->', '## On a Mac', '', 'brew install x', '',
    '<!-- env:linux -->', '## On Linux', '', 'apt install x', '',
    '## Everyone', '', '| OS | Command |', '|---|---|', '| <!-- env-item:windows --> Windows | winget install x |', '',
    '- <!-- env-item:mac --> **macOS:** run the script', '',
  ].join('\n');
  const { dir } = await fixture(t, { 'README.md': source });
  const tree = parseDocument((await createCatalog(dir)).render('README.md'));
  const marked = env => dom.findAll(n => n.attribs?.['data-env'] === env, tree.children);
  assert.equal(dom.getElementById('on-a-mac', tree.children).parent.attribs['data-env'], 'mac');
  assert.equal(dom.getElementById('on-linux', tree.children).parent.attribs['data-env'], 'linux');
  assert.equal(dom.getElementById('everyone', tree.children).parent.name, undefined);
  assert.ok(marked('windows').some(n => n.name === 'tr'));
  assert.ok(marked('mac').some(n => n.name === 'li'));
});

test('invalid environment markers fail rather than silently exposing instructions', async t => {
  for (const source of ['# Page\n\n<!-- env:other -->\nText.\n', '# Page\n\n<!-- env:mac -->\n', '# Page\n\nText <!-- env-item:mac -->\n']) {
    const { dir } = await fixture(t, { 'README.md': source });
    await assert.rejects(createCatalog(dir), /environment/);
  }
});

test('code in a table cell may break after a separator, and copies unchanged', async t => {
  const source = '| Flag | Where |\n|---|---|\n| `-v ./data:/data:Z,U` | `~/.local/share/containers` |\n| `--tmpfs /tmp:rw` | x |\n\nIn prose `a/b/c` stays whole.\n';
  const { dir } = await fixture(t, { 'README.md': source });
  const html = (await createCatalog(dir)).render('README.md');
  assert.match(html, /<td><code>-v \.\/<wbr>data:<wbr>\/<wbr>data:<wbr>Z,<wbr>U<\/code><\/td>/);
  assert.match(html, /<td><code>~\/<wbr>\.local\/<wbr>share\/<wbr>containers<\/code><\/td>/);
  assert.match(html, /<td><code>--tmpfs \/tmp:<wbr>rw<\/code><\/td>/);
  assert.match(html, /<p>In prose <code>a\/b\/c<\/code> stays whole\.<\/p>/);
  assert.equal(dom.textContent(tags(html, 'code')[0]), '-v ./data:/data:Z,U');
});

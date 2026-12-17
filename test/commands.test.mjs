import assert from 'node:assert/strict';
import test from 'node:test';
import { DomUtils as dom, parseDocument } from 'htmlparser2';
import { createCatalog } from '../study/catalog.mjs';
import { commandIndexPath, parseCommandIndex } from '../study/commands.mjs';
import { scoreRecord, tokens } from '../study/public/search.mjs';
import { demoCourse, git } from './helpers.mjs';

const demo = async t => {
  const course = await createCatalog(await demoCourse(t));
  // Titles of the best matches for a query, in the order the Find dialog would show them.
  const search = query => {
    const words = tokens(query);
    return course.commands
      .map((entry, i) => ({ title: entry.title, score: scoreRecord(words, course.commandRecords[i]), i }))
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map(r => r.title);
  };
  return { course, search };
};

test('the index parses into exam and extra entries with man or help pointers', async t => {
  const { course } = await demo(t);
  assert.deepEqual(course.commands.map(e => [e.title, e.scope]), [
    ['Validate a tool schema against sample input', 'exam'],
    ['Send a usage message to stderr', 'exam'],
    ['Upper-case text', 'extra'],
  ]);
  for (const entry of course.commands) {
    assert.ok(entry.man.length || entry.help, entry.title);
    assert.ok(entry.keywords.length >= 2, entry.title);
    assert.ok(entry.show, entry.title);
  }
});

test('each entry links to its own anchor, and extras sit inside the reader\'s extra section', async t => {
  const { course } = await demo(t);
  const tree = parseDocument(course.render(commandIndexPath));
  for (const entry of course.commands) {
    const heading = dom.getElementById(entry.anchor, tree.children);
    assert.ok(heading, `no heading with id ${entry.anchor}`);
    let inExtra = false;
    for (let node = heading; node; node = node.parent) if (node.name === 'section' && node.attribs?.class === 'extra') inExtra = true;
    assert.equal(inExtra, entry.scope === 'extra', entry.title);
  }
});

test('search finds entries by keyword, by what you would type, despite typos and word order', async t => {
  const { course, search } = await demo(t);
  assert.equal(search('stderr')[0], 'Send a usage message to stderr');
  assert.equal(search('exit code usage')[0], 'Send a usage message to stderr');
  assert.equal(search('usage exit code')[0], 'Send a usage message to stderr');
  assert.equal(search('schema validate')[0], 'Validate a tool schema against sample input');
  assert.ok(search('uppercsae').includes('Upper-case text'));
  assert.ok(search('tr').includes('Upper-case text'));
  assert.equal(search('').length, course.commands.length);
  assert.deepEqual(search('qzxwvk'), []);
});

test('a malformed entry stops the parser with its line number', () => {
  const base = '# Index\n\n### Entry one\n- Scope: exam\n- Keywords: a, b\n- Man: bash(1)\n\n```bash\necho x\n```\n';
  assert.equal(parseCommandIndex('t.md', base)[0].title, 'Entry one');
  assert.throws(() => parseCommandIndex('t.md', base.replace('- Scope: exam', '- Scope: sometimes')), /t\.md:3: .*Scope/);
  assert.throws(() => parseCommandIndex('t.md', base.replace('- Man: bash(1)\n', '')), /needs a Man or Help/);
  assert.throws(() => parseCommandIndex('t.md', base.replace('```bash\necho x\n```\n', '')), /no command block/);
  assert.throws(() => parseCommandIndex('t.md', base + '\n### Entry one\n- Scope: exam\n- Keywords: a, b\n- Man: x\n\n```bash\ny\n```\n'), /duplicate entry/);
  assert.throws(() => parseCommandIndex('t.md', base.replace('- Keywords: a, b', '- Keywrds: a, b')), /unknown field/);
});

test('a course without a command index still has a catalog, with no commands', async t => {
  const root = await demoCourse(t);
  git(root, 'rm', '--quiet', '--cached', commandIndexPath);
  const course = await createCatalog(root);
  assert.ok(!course.pages.has(commandIndexPath));
  assert.deepEqual(course.commands, []);
  assert.ok(course.pages.has('docs/10-tool-design.md'));
});

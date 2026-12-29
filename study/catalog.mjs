import { execFile } from 'node:child_process';
import { isAbsolute, join, posix } from 'node:path';
import { Element, Text } from 'domhandler';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import typescript from 'highlight.js/lib/languages/typescript';
import yaml from 'highlight.js/lib/languages/yaml';
import { DomUtils as dom, parseDocument } from 'htmlparser2';
import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';
import { splitFrontmatter } from '../lib/course.mjs';
import { commandIndexPath, parseCommandIndex, searchRecords } from './commands.mjs';

// A content manifest, not a filesystem browser: a file enters the reader only when it is tracked
// in Git AND matches one of these patterns (plus the course's reader.include and reader.listings).
const markdownPatterns = ['README.md', 'docs/*.md', 'drills/*.md', 'mocks/*.md', 'questions/scenarios/*.md'];
const listingPatterns = ['drills/solutions/**', 'drills/fixtures/*/start/**'];
const diagramPatterns = ['docs/diagrams/*.svg'];

/** A glob as a whole-path RegExp: ** spans directories, * and ? stay within one. */
export const globRegex = glob => {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'u');
};

const manifestFor = course => {
  const listings = [...listingPatterns, ...(course?.reader?.listings ?? [])].map(globRegex);
  const rules = [
    ...[...markdownPatterns, ...(course?.reader?.include ?? [])].map(g => [globRegex(g), 'markdown']),
    ...diagramPatterns.map(g => [globRegex(g), 'image']),
    ...listings.map(re => [re, 'code']),
  ];
  const classify = path => {
    if (path === commandIndexPath) return 'markdown';
    // The question bank: data for the practice pages, never a page of its own.
    if (/^questions\/[a-z0-9-]+\/[^/]+\.yaml$/.test(path)) return 'data';
    for (const [re, kind] of rules) if (re.test(path)) {
      // Markdown under a listing pattern is still a page; SVGs only count as diagrams.
      if (kind === 'code' && path.endsWith('.md')) return 'markdown';
      if (kind === 'code' && /\.(?:png|jpe?g|gif|svg|ico|woff2?|zip|gz|tar)$/i.test(path)) return null;
      return kind;
    }
    return null;
  };
  // Files under a listing pattern (solutions, start files): readable when linked, never offered in Find.
  classify.isListing = path => listings.some(re => re.test(path));
  return classify;
};

const gitEnv = () => {
  // A caller (e.g. a Git hook) may export its own index or object store.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  env.GIT_ALLOW_PROTOCOL = '';
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
};

/**
 * The Git checkout holding the course: its own, or one it sits inside (the engine's demo course
 * is a folder of the engine repo). Null when there is none. Commands then run from the course
 * folder, so ls-files sees only the course's files, with paths relative to it.
 */
export const gitCheckout = root => new Promise(resolve => {
  execFile('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--path-format=absolute', '--git-dir', '--show-toplevel'],
    { cwd: root, env: gitEnv(), encoding: 'utf8' }, (err, output) => {
      const [gitDir, top] = err ? [] : output.trim().split('\n');
      resolve(gitDir && top ? { gitDir, top } : null);
    });
});

const git = (checkout, root, args, stdin = '') => new Promise((resolve, reject) => {
  const child = execFile('git', [
    '--no-optional-locks', '--no-replace-objects', '--literal-pathspecs',
    `--git-dir=${checkout.gitDir}`, `--work-tree=${checkout.top}`, '-c', 'core.fsmonitor=false', ...args,
  ], { cwd: root, env: gitEnv(), encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (err, output) => {
    if (err) reject(new Error('Cannot read the course Git index at the supplied root', { cause: err }));
    else resolve(output);
  });
  // git may exit before reading stdin (ls-files never does); its exit status is what counts.
  child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err); });
  if (stdin) child.stdin.end(stdin);
  else child.stdin.end();
});

const courseSources = async (root, kindOf) => {
  // Read regular stage-zero *blobs*, never files reached by working-tree
  // paths. Local edits, symlinks, Git filters and untracked notes stay private.
  const checkout = await gitCheckout(root);
  if (!checkout) throw new Error('Cannot read the course Git index at the supplied root: not inside a Git checkout');
  const index = await git(checkout, root, ['ls-files', '--stage', '-z']);
  const entries = [];
  for (const record of index.toString().split('\0')) {
    const match = /^100(?:644|755) ([0-9a-f]+) 0\t(.+)$/u.exec(record);
    if (match && kindOf(match[2])) entries.push({ oid: match[1], path: match[2], kind: kindOf(match[2]) });
  }
  if (!entries.length) return new Map();
  const batch = await git(checkout, root, ['cat-file', '--batch'], entries.map(e => e.oid + '\n').join(''));
  const sources = new Map();
  let offset = 0;
  for (const { oid, path, kind } of entries) {
    const newline = batch.indexOf(10, offset);
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(batch.toString('ascii', offset, newline));
    if (header?.[1] !== oid) throw new Error('Invalid Git blob in course index');
    const start = newline + 1;
    const end = start + Number(header[2]);
    if (batch[end] !== 10) throw new Error('Incomplete course source');
    sources.set(path, { kind, source: batch.toString('utf8', start, end) });
    offset = end + 1;
  }
  return sources;
};

hljs.registerLanguage('bash', bash); // The Dockerfile grammar delegates shell instructions too.
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('ini', ini); // Quadlet units and registries.conf
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('python', python);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('yaml', yaml);
// Only fences labelled with one of these names, and listings with a known name, get color:
// an unlabelled block stays plain rather than guessed at.
const fenceLanguages = new Map([
  ['dockerfile', 'dockerfile'], ['containerfile', 'dockerfile'],
  ['bash', 'bash'], ['sh', 'bash'], ['shell', 'bash'], ['console', 'bash'],
  ['ini', 'ini'], ['toml', 'ini'], ['json', 'json'], ['jsonc', 'json'], ['yaml', 'yaml'], ['yml', 'yaml'],
  ['javascript', 'javascript'], ['js', 'javascript'], ['mjs', 'javascript'],
  ['typescript', 'typescript'], ['ts', 'typescript'], ['python', 'python'], ['py', 'python'],
  ['markdown', 'markdown'], ['md', 'markdown'],
]);
const listingLanguage = name => {
  if (/^(?:Containerfile|Dockerfile)(?:\.|$)/i.test(name)) return 'dockerfile';
  if (/\.sh$/.test(name)) return 'bash';
  if (/\.ya?ml$/.test(name)) return 'yaml';
  if (/\.[cm]?js$/.test(name)) return 'javascript';
  if (/\.[cm]?ts$/.test(name)) return 'typescript';
  if (/\.py$/.test(name)) return 'python';
  if (/\.json$/.test(name)) return 'json';
  if (/\.(?:container|volume|network|pod|kube|image|build)$/.test(name)) return 'ini';
  return null;
};
const highlight = (source, language) => hljs.highlight(source, { language }).value;
const md = new MarkdownIt({
  html: true,
  highlight: (source, label) => {
    const language = fenceLanguages.get(label.toLowerCase());
    return language ? highlight(source, language) : '';
  },
});
const sanitizer = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'em', 'strong', 's',
    'blockquote', 'ul', 'ol', 'li', 'pre', 'code', 'kbd', 'a', 'img', 'table', 'thead',
    'tbody', 'tr', 'th', 'td', 'details', 'summary', 'sup', 'sub', 'span',
  ],
  allowedAttributes: { a: ['href'], img: ['src', 'alt'], ol: ['start'] },
  // Highlighter token classes only (hljs-*, plus the modifiers it adds such as function_), and a
  // fence's language on its <code> (the code bar shows it).
  allowedClasses: { span: ['hljs-*', 'function_', 'class_', 'language_', 'x-env-item-*'], hr: ['x-extra', 'x-extra-end', 'x-env-*'], code: ['language-*'] },
  allowedSchemes: ['https', 'http'],
  allowProtocolRelative: false,
};
const readUrl = path => '/read/' + path.split('/').map(encodeURIComponent).join('/');
const escape = md.utils.escapeHtml;
const fragmentUrl = (path, id) => `${readUrl(path)}#${encodeURIComponent(id)}`;

// Material beyond the exam, marked in the Markdown with HTML comments (invisible on GitHub):
// "<!-- extra -->" before a heading marks its section, up to the next heading of the same or a
// higher level or a "---" rule; before anything else it marks a passage up to "<!-- /extra -->".
// The sanitizer drops comments, so they become sentinel rules first. In code they are escaped.
const extraMarker = /<!--\s*extra\s*-->/g;
const extraEnd = /<!--\s*\/extra\s*-->/g;
const isMarker = (node, cls) => node?.type === 'tag' && node.name === 'hr' && node.attribs.class === cls;
const headingLevel = node => (node?.type === 'tag' && /^h([1-6])$/.exec(node.name)?.[1]) || null;

const wrapExtras = (path, tree) => {
  const stray = dom.findAll(n => isMarker(n, 'x-extra') || isMarker(n, 'x-extra-end'), tree.children)
    .find(n => n.parent !== tree);
  if (stray) throw new Error(`${path}: an extra marker must be on its own line between blocks, not inside one`);
  const nodes = tree.children;
  for (let i = 0; i < nodes.length; i++) {
    if (isMarker(nodes[i], 'x-extra-end')) throw new Error(`${path}: <!-- /extra --> without <!-- extra -->`);
    if (!isMarker(nodes[i], 'x-extra')) continue;
    let first = i + 1;
    while (first < nodes.length && nodes[first].type !== 'tag') first++;
    const level = headingLevel(nodes[first]);
    let end = first + 1;
    if (level) {
      nodes[first].attribs.class = 'extra-h';
      const stop = n => (headingLevel(n) && headingLevel(n) <= level) || (n.type === 'tag' && n.name === 'hr' && !n.attribs.class) || isMarker(n, 'x-extra');
      while (end < nodes.length && !stop(nodes[end])) end++;
      if (isMarker(nodes[end], 'x-extra-end')) throw new Error(`${path}: <!-- /extra --> after a marked heading`);
    } else {
      while (end < nodes.length && !isMarker(nodes[end], 'x-extra-end')) {
        if (isMarker(nodes[end], 'x-extra')) throw new Error(`${path}: extras can't be nested`);
        end++;
      }
      if (end >= nodes.length) throw new Error(`${path}: <!-- extra --> passage without <!-- /extra -->`);
    }
    const section = new Element('section', { class: 'extra' });
    const inner = new Element('div', { class: 'extra-in' });
    dom.appendChild(section, inner);
    for (const node of nodes.slice(i + 1, end)) dom.appendChild(inner, node);
    const marker = nodes[i];
    dom.replaceElement(marker, section);
    if (isMarker(nodes[i + 1], 'x-extra-end')) dom.removeElement(nodes[i + 1]);
  }
};

// Environment markers precede a block or heading; inline markers label a table row or list item.
const markEnvironments = (path, tree) => {
  const environments = new Set(['mac', 'windows', 'linux']);
  const markers = dom.findAll(n => n.type === 'tag' && n.name === 'hr' && n.attribs?.class?.startsWith('x-env-'), tree.children);
  for (const marker of markers) {
    const env = marker.attribs.class.slice('x-env-'.length);
    if (!environments.has(env)) throw new Error(`${path}: invalid environment marker`);
    const nodes = marker.parent.children;
    const start = nodes.indexOf(marker);
    let first = start + 1;
    while (first < nodes.length && nodes[first].type !== 'tag') first++;
    if (first === nodes.length) throw new Error(`${path}: environment marker without a block`);
    const level = headingLevel(nodes[first]);
    if (!level) {
      nodes[first].attribs['data-env'] = env;
      dom.removeElement(marker);
      continue;
    }
    let end = first + 1;
    while (end < nodes.length && !(headingLevel(nodes[end]) && headingLevel(nodes[end]) <= level)
      && !(nodes[end].type === 'tag' && nodes[end].name === 'hr')) end++;
    const section = new Element('section', { 'data-env': env });
    for (const node of nodes.slice(start + 1, end)) dom.appendChild(section, node);
    dom.replaceElement(marker, section);
  }
  const inline = dom.findAll(n => n.name === 'span' && n.attribs?.class?.startsWith('x-env-item-'), tree.children);
  for (const marker of inline) {
    const env = marker.attribs.class.slice('x-env-item-'.length);
    let item = marker.parent;
    while (item && !['tr', 'li'].includes(item.name)) item = item.parent;
    if (!environments.has(env) || !item) throw new Error(`${path}: environment item marker must be in a table row or list item`);
    item.attribs['data-env'] = env;
    dom.removeElement(marker);
  }
};

// Code in a narrow table cell may wrap after a path or option separator, never mid-word.
const softBreaks = tree => {
  const cells = dom.findAll(n => (n.name === 'code') && /^t[dh]$/.test(n.parent?.name ?? ''), tree.children);
  for (const code of cells)
    for (const text of code.children.filter(n => n.type === 'text')) {
      const parts = text.data.split(/(?<=\S[/=,:])(?=.)/);
      if (parts.length < 2) continue;
      for (const [i, part] of parts.entries()) {
        if (i) dom.prepend(text, new Element('wbr', {}));
        dom.prepend(text, new Text(part));
      }
      dom.removeElement(text);
    }
};

const parsePage = (path, source) => {
  const html = md.render(source)
    .replace(extraMarker, '<hr class="x-extra">').replace(extraEnd, '<hr class="x-extra-end">')
    .replace(/<!--\s*env:([a-z]+)\s*-->/g, '<hr class="x-env-$1">')
    .replace(/<!--\s*env-item:([a-z]+)\s*-->/g, '<span class="x-env-item-$1"></span>');
  const tree = parseDocument(sanitizeHtml(html, sanitizer));
  wrapExtras(path, tree);
  markEnvironments(path, tree);
  softBreaks(tree);
  const headings = dom.findAll(node => /^h[1-6]$/.test(node.name), tree.children);
  const ids = new Set();
  const title = headings.find(node => node.name === 'h1');
  for (const heading of headings) {
    const text = dom.textContent(heading).trim().toLowerCase();
    const base = text.replace(/[^\p{L}\p{M}\p{N}\w -]/gu, '').replaceAll(' ', '-') || 'section';
    let id = base;
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    // The id first, so the reader can read "<h2 id=…" whatever else the heading carries.
    heading.attribs = { id, ...heading.attribs };
  }
  return { tree, headings, ids, title: title ? dom.textContent(title).trim() : path };
};

const resolveLink = (href, from, pages, documents) => {
  if (!href || /[\u0000-\u001f\u007f\\]/u.test(href)) return;
  if (/^https?:\/\//i.test(href)) {
    const url = URL.parse(href);
    if (url && !url.username && !url.password) return { href: url.href, rel: 'noopener noreferrer' };
    return;
  }
  // Decode before validating. A repository reference is not a request path;
  // a leading slash, scheme, query or walk above the root is never followed.
  const hash = href.indexOf('#');
  let relative, fragment;
  try {
    relative = decodeURIComponent(hash < 0 ? href : href.slice(0, hash));
    fragment = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1));
  } catch {
    return;
  }
  if (/^\/|[\\:?\u0000-\u001f\u007f]/u.test(relative)) return;
  let target = relative ? posix.join(posix.dirname(from), relative).replace(/\/$/, '') : from;
  if (target === '.') target = '';
  if (target === '..' || target.startsWith('../')) return;
  const prefix = target ? `${target}/` : '';
  const readme = ['README.md', 'readme.md'].map(name => prefix + name).find(path => pages.has(path));
  target = readme || target;
  if (!pages.has(target) || (fragment && !documents.get(target)?.ids.has(fragment))) return;
  return { href: fragment ? fragmentUrl(target, fragment) : readUrl(target) };
};

// An image is a diagram in the manifest, next to the page that shows it. Anything else is unavailable.
const resolveImage = (src, from, images) => {
  if (!src || /[\u0000-\u001f\u007f\\]/u.test(src)) return;
  let relative;
  try {
    relative = decodeURIComponent(src);
  } catch {
    return;
  }
  if (/^\/|[:?#]/u.test(relative)) return;
  const target = posix.join(posix.dirname(from), relative);
  return images.has(target) ? target : undefined;
};
const imageUrl = path => '/image/' + path.split('/').map(encodeURIComponent).join('/');

const renderDocument = (path, doc, pages, documents, images) => {
  for (const image of dom.getElementsByTagName('img', doc.tree.children)) {
    const target = resolveImage(image.attribs.src, path, images);
    if (target) image.attribs = { src: imageUrl(target), alt: image.attribs.alt ?? '' };
    else {
      image.name = 'span';
      image.attribs = { class: 'reader-unavailable' };
      dom.appendChild(image, new Text('(diagram not available in this reader)'));
    }
  }
  for (const link of dom.getElementsByTagName('a', doc.tree.children)) {
    const attributes = resolveLink(link.attribs.href, path, pages, documents);
    if (attributes) link.attribs = attributes;
    else {
      link.name = 'span';
      link.attribs = { class: 'reader-unavailable' };
      dom.appendChild(link, new Text(' (not available in this reader)'));
    }
  }
  // Use the heading text itself as the permalink, without nesting authored links.
  for (const heading of doc.headings) {
    if (dom.getElementsByTagName('a', heading.children).length) continue;
    const link = new Element('a', { href: fragmentUrl(path, heading.attribs.id), class: 'heading-link' });
    for (const child of [...heading.children]) dom.appendChild(link, child);
    dom.appendChild(heading, link);
  }
  return dom.getInnerHTML(doc.tree, { encodeEntities: 'utf8' });
};

const wordsOf = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1);
const tally = (words) => words.reduce((counts, word) => counts.set(word, (counts.get(word) ?? 0) + 1), new Map());

/**
 * The sections of a page (its title, h2 and h3) and the words in each, for searching inside lessons.
 * `often` has the words a section keeps coming back to, `words` the others.
 */
const sectionsOf = ({ tree, headings }) => {
  const starts = new Set(headings.filter(h => /^h[123]$/.test(h.name)));
  const sections = [];
  const walk = (node, outside) => {
    const extra = outside || /^extra(-h)?$/.test(node.attribs?.class ?? '');
    if (starts.has(node)) sections.push({ id: node.attribs.id, title: dom.textContent(node).trim(), extra, text: [] });
    else if (node.type === 'text') sections.at(-1)?.text.push(node.data);
    else for (const child of node.children ?? []) walk(child, extra);
  };
  walk(tree, false);
  return sections.map(({ id, title, extra, text }) => {
    const counts = [...tally(wordsOf(text.join(' ')))];
    const list = (keep) => counts.filter(([, n]) => keep(n)).map(([word]) => word).join(' ');
    return { id, title, extra, often: list(n => n >= 3), words: list(n => n < 3) };
  });
};

/**
 * Snapshot the course's tracked files: a Git checkout, or a folder inside one. render() takes an
 * exact pages key, not a URL.
 * `course` (from course.yaml) adds its reader.include and reader.listings patterns.
 */
export const createCatalog = async (root, course = null) => {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new TypeError('Expected an absolute repository root');
  const pages = new Map();
  const documents = new Map();
  const rendered = new Map();
  const images = new Map();
  // Tracked question files and scenarios, as text, for the question bank.
  const data = new Map();
  let commandSource = null;
  const manifest = manifestFor(course);
  for (const [path, { kind, source: raw }] of await courseSources(root, manifest)) {
    if (kind === 'data' || path.startsWith('questions/scenarios/')) data.set(path, raw);
    if (kind === 'data') continue;
    if (kind === 'image') {
      images.set(path, raw);
    } else if (kind === 'markdown') {
      // Task sheets and lessons may carry YAML frontmatter (kind, minutes, tasks): data, not prose.
      let meta = {}, source = raw;
      try {
        ({ meta, body: source } = splitFrontmatter(raw));
      } catch (e) {
        throw new Error(`${path}: ${e.message}`);
      }
      if (path === commandIndexPath) commandSource = source;
      const doc = parsePage(path, source);
      documents.set(path, doc);
      pages.set(path, { path, kind, title: doc.title, meta, ...(manifest.isListing(path) ? { listing: true } : {}) });
    } else {
      const source = raw;
      pages.set(path, { path, kind, title: path });
      const language = listingLanguage(posix.basename(path));
      const code = language ? highlight(source, language) : escape(source);
      rendered.set(path, `<h1>${escape(path)}</h1><p>Read-only source listing</p><pre><code${language ? ` class="language-${language}"` : ''}>${code}</code></pre>`);
    }
  }

  // Virtual directories contain only direct catalog children, never readdir().
  const children = new Map();
  for (const file of [...pages.keys()]) {
    let child = file;
    for (let dir = posix.dirname(child); dir !== '.'; dir = posix.dirname(child)) {
      if (!children.has(dir)) children.set(dir, new Set());
      children.get(dir).add(child);
      child = dir;
    }
  }
  for (const [dir, names] of children) {
    pages.set(dir, { path: dir, kind: 'directory', title: `${dir}/` });
    const items = [...names].sort().map(path => {
      const name = posix.basename(path) + (children.has(path) ? '/' : '');
      return `<li><a href="${readUrl(path)}">${escape(name)}</a></li>`;
    });
    rendered.set(dir, `<h1>${escape(dir)}/</h1><p>Files in the reader</p><ul>${items.join('')}</ul>`);
  }
  // Before rendering, which gives the headings their links.
  const sections = new Map([...documents].filter(([path]) => /^docs\/\d\d-[^/]+\.md$/.test(path)).map(([path, doc]) => [path, sectionsOf(doc)]));
  for (const [path, doc] of documents) rendered.set(path, renderDocument(path, doc, pages, documents, images));
  // Each command entry must be reachable from search: its anchor has to exist on the rendered page.
  const commands = commandSource === null ? [] : parseCommandIndex(commandIndexPath, commandSource);
  const indexIds = documents.get(commandIndexPath)?.ids ?? new Set();
  for (const entry of commands)
    if (!indexIds.has(entry.anchor)) throw new Error(`${commandIndexPath}: no anchor for "${entry.title}"`);
  return {
    pages,
    images,
    data,
    commands,
    commandRecords: searchRecords(commands),
    /** Whether a page has a heading with this id. */
    hasSection: (path, id) => documents.get(path)?.ids.has(id) ?? false,
    /** Lesson path → its sections, each {id, title, extra, often, words}. */
    sections,
    render(path) {
      if (!rendered.has(path)) throw new RangeError('Page is not in this catalog');
      return rendered.get(path);
    },
    /**
     * Markdown that is not a page, such as a question's stem or an option's explanation, rendered and
     * sanitised like a page. Links resolve from `from` (a path in the course; the root by default).
     * Returns {html, broken}: the labels of links the reader can't follow, which are shown as text.
     */
    fragment(source, { from = 'README.md', inline = false } = {}) {
      const tree = parseDocument(sanitizeHtml(inline ? md.renderInline(source) : md.render(source), sanitizer));
      const broken = [];
      for (const image of dom.getElementsByTagName('img', tree.children)) {
        image.name = 'span';
        image.attribs = { class: 'reader-unavailable' };
      }
      for (const link of dom.getElementsByTagName('a', tree.children)) {
        const attributes = resolveLink(link.attribs.href, from, pages, documents);
        if (attributes) link.attribs = attributes;
        else {
          broken.push(dom.textContent(link));
          link.name = 'span';
          link.attribs = { class: 'reader-unavailable' };
        }
      }
      return { html: dom.getInnerHTML(tree, { encodeEntities: 'utf8' }), broken };
    },
    /** The reader URL for a course link such as docs/10-x.md#heading, or null if it goes nowhere. */
    link(href, from = 'README.md') {
      return resolveLink(href, from, pages, documents)?.href ?? null;
    },
  };
};

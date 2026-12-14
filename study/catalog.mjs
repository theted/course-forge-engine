import { execFile } from 'node:child_process';
import { isAbsolute, join, posix } from 'node:path';
import { Element, Text } from 'domhandler';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';
import { DomUtils as dom, parseDocument } from 'htmlparser2';
import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';
import { commandIndexPath, parseCommandIndex, searchRecords } from './commands.mjs';

// A content manifest, not a filesystem browser. A new course file must be
// both tracked and reviewed here before it can enter the reader.
const lessons = `
  00-roadmap 01-environments 02-first-run 10-containerfile 20-run-inspect-logs
  21-lifecycle 30-volumes 31-rootless-security 40-registries 41-tags-and-backups
  42-image-trust 50-networks-pods 51-secrets-config 52-compose 53-stack-three-ways
  60-persistence-quadlet 61-expose-apps 70-troubleshooting 80-exam-strategy
  81-cheat-sheet 82-command-cheat-sheets 90-kubernetes-bridge 91-openshift
  92-rosa-capstone references self-check
`.trim().split(/\s+/);
const drills = `
  01-containerfile 02-run-and-expose 03-volumes 04-registries 05-image-backup
  06-inspect-logs 07-network-stack 08-pod-secrets 09-kube-yaml
  10-quadlet-persistence 11-troubleshooting 12-firewall-expose 13-events
  14-security 15-configuration 16-tls-registry 17-registries-conf 18-lifecycle
  19-dependencies 20-fix-kube-yaml 21-advanced-containerfile 22-compose
  23-connect-and-debug 24-cli-image 25-restore-volume 26-repair-dns
  27-kube-and-rootful
`.trim().split(/\s+/);
const markdownPaths = [
  'README.md', 'drills/README.md', 'drills/mock2/README.md', commandIndexPath,
  'exercises/09-openshift-on-aws/09.01-s3-workload-identity/problem/readme.md',
  ...lessons.map(name => `docs/${name}.md`),
  ...drills.map(name => `drills/${name}.md`),
];
const listingPaths = [
  'app/Containerfile', 'app/server.js',
  'containerfiles/Containerfile.custom-runtime', 'containerfiles/Containerfile.multistage',
  'drills/mock2/solution.sh', 'drills/modules.tsv',
  ...drills.map(name => `drills/solutions/${name.slice(0, 2)}.sh`),
  'k8s/hpa.yaml', 'k8s/loadgen.yaml', 'k8s/base/deployment.yaml', 'k8s/base/service.yaml',
  'k8s/minikube/namespace.yaml', 'openshift/route.yaml', 'rosa/s3-probe.yaml',
  'stack/compose.yaml', 'stack/hello-kube.yaml', 'stack/run.sh',
  'stack/quadlet/hello-app.container', 'stack/quadlet/hello-db.container',
  'stack/quadlet/hello-db.volume', 'stack/quadlet/hello.network',
];
// Rendered from docs/diagrams/*.mmd by ci/render-diagrams.sh. Shown as pictures, never as pages.
const diagramPaths = [
  'docs/diagrams/backup-choices.svg', 'docs/diagrams/container-lifecycle.svg', 'docs/diagrams/entrypoint-cmd.svg',
  'docs/diagrams/firewalld-runtime-permanent.svg', 'docs/diagrams/lab-nesting.svg', 'docs/diagrams/network-dns.svg',
  'docs/diagrams/packet-path.svg', 'docs/diagrams/permission-denied-checks.svg', 'docs/diagrams/pod-composition.svg',
  'docs/diagrams/quadlet-boot.svg', 'docs/diagrams/quadlet-flow.svg', 'docs/diagrams/registry-login.svg',
  'docs/diagrams/registry-resolution.svg', 'docs/diagrams/troubleshoot-loop.svg', 'docs/diagrams/volume-sharing.svg',
];
const manifest = new Map([
  ...markdownPaths.map(path => [path, 'markdown']),
  ...listingPaths.map(path => [path, 'code']),
  ...diagramPaths.map(path => [path, 'image']),
]);

function git(root, args, stdin = '') {
  return new Promise((resolve, reject) => {
    // A caller (e.g. a Git hook) may export its own index or object store.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    env.GIT_ALLOW_PROTOCOL = '';
    env.GIT_NO_LAZY_FETCH = '1';
    env.GIT_TERMINAL_PROMPT = '0';
    const child = execFile('git', [
      '--no-optional-locks', '--no-replace-objects', '--literal-pathspecs',
      `--git-dir=${join(root, '.git')}`, '-c', 'core.fsmonitor=false', ...args,
    ], { cwd: root, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }, (err, output) => {
      if (err) reject(new Error('Cannot read the course Git index at the supplied root', { cause: err }));
      else resolve(output);
    });
    // git may exit before reading stdin (ls-files never does); its exit status is what counts.
    child.stdin.on('error', err => { if (err.code !== 'EPIPE') reject(err); });
    if (stdin) child.stdin.end(stdin);
    else child.stdin.end();
  });
}

async function courseSources(root) {
  // Read regular stage-zero *blobs*, never files reached by working-tree
  // paths. Local edits, symlinks, Git filters and untracked notes stay private.
  const index = await git(root, ['ls-files', '--stage', '-z', '--', ...manifest.keys()]);
  const entries = [];
  for (const record of index.toString().split('\0')) {
    const match = /^100(?:644|755) ([0-9a-f]+) 0\t(.+)$/u.exec(record);
    if (match && manifest.has(match[2])) entries.push({ oid: match[1], path: match[2] });
  }
  if (!entries.length) return new Map();
  const batch = await git(root, ['cat-file', '--batch'], entries.map(e => e.oid + '\n').join(''));
  const sources = new Map();
  let offset = 0;
  for (const { oid, path } of entries) {
    const newline = batch.indexOf(10, offset);
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(batch.toString('ascii', offset, newline));
    if (header?.[1] !== oid) throw new Error('Invalid Git blob in course index');
    const start = newline + 1;
    const end = start + Number(header[2]);
    if (batch[end] !== 10) throw new Error('Incomplete course source');
    sources.set(path, batch.toString('utf8', start, end));
    offset = end + 1;
  }
  return sources;
}

hljs.registerLanguage('bash', bash); // The Dockerfile grammar delegates shell instructions too.
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('ini', ini); // Quadlet units and registries.conf
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('yaml', yaml);
// Only fences labelled with one of these names, and listings with a known name, get color:
// an unlabelled block stays plain rather than guessed at.
const fenceLanguages = new Map([
  ['dockerfile', 'dockerfile'], ['containerfile', 'dockerfile'],
  ['bash', 'bash'], ['sh', 'bash'], ['shell', 'bash'], ['console', 'bash'],
  ['ini', 'ini'], ['toml', 'ini'], ['json', 'json'], ['yaml', 'yaml'], ['yml', 'yaml'],
]);
function listingLanguage(name) {
  if (/^(?:Containerfile|Dockerfile)(?:\.|$)/i.test(name)) return 'dockerfile';
  if (/\.sh$/.test(name)) return 'bash';
  if (/\.ya?ml$/.test(name)) return 'yaml';
  if (/\.js$/.test(name)) return 'javascript';
  if (/\.(?:container|volume|network|pod|kube|image|build)$/.test(name)) return 'ini';
  return null;
}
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
  // Highlighter token classes only (hljs-*, plus the modifiers it adds such as function_).
  allowedClasses: { span: ['hljs-*', 'function_', 'class_', 'language_', 'x-env-item-*'], hr: ['x-extra', 'x-extra-end', 'x-env-*'] },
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

function wrapExtras(path, tree) {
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
}

// Environment markers precede a block or heading; inline markers label a table row or list item.
function markEnvironments(path, tree) {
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
}

// Code in a narrow table cell may wrap after a path or option separator, never mid-word.
function softBreaks(tree) {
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
}

function parsePage(path, source) {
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
}

function resolveLink(href, from, pages, documents) {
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
}

// An image is a diagram in the manifest, next to the page that shows it. Anything else is unavailable.
function resolveImage(src, from, images) {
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
}
const imageUrl = path => '/image/' + path.split('/').map(encodeURIComponent).join('/');

function renderDocument(path, doc, pages, documents, images) {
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
}

/** Snapshot an explicit Git checkout. render() takes an exact pages key, not a URL. */
export async function createCatalog(root) {
  if (typeof root !== 'string' || !isAbsolute(root)) throw new TypeError('Expected an absolute repository root');
  const pages = new Map();
  const documents = new Map();
  const rendered = new Map();
  const images = new Map();
  let commandSource = null;
  for (const [path, source] of await courseSources(root)) {
    const kind = manifest.get(path);
    if (kind === 'image') {
      images.set(path, source);
    } else if (kind === 'markdown') {
      if (path === commandIndexPath) commandSource = source;
      const doc = parsePage(path, source);
      documents.set(path, doc);
      pages.set(path, { path, kind, title: doc.title });
    } else {
      pages.set(path, { path, kind, title: path });
      const language = listingLanguage(posix.basename(path));
      const code = language ? highlight(source, language) : escape(source);
      rendered.set(path, `<h1>${escape(path)}</h1><p>Read-only source listing</p><pre><code>${code}</code></pre>`);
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
  for (const [path, doc] of documents) rendered.set(path, renderDocument(path, doc, pages, documents, images));
  // Each command entry must be reachable from search: its anchor has to exist on the rendered page.
  const commands = commandSource === null ? [] : parseCommandIndex(commandIndexPath, commandSource);
  const indexIds = documents.get(commandIndexPath)?.ids ?? new Set();
  for (const entry of commands)
    if (!indexIds.has(entry.anchor)) throw new Error(`${commandIndexPath}: no anchor for "${entry.title}"`);
  return {
    pages,
    images,
    commands,
    commandRecords: searchRecords(commands),
    render(path) {
      if (!rendered.has(path)) throw new RangeError('Page is not in this catalog');
      return rendered.get(path);
    },
  };
}

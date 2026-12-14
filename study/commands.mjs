// The command index: one "### Title" entry per task, with fixed "- Key: value" fields and fenced
// commands. Parsed from the same Git blob the reader renders, so a malformed entry stops the
// server at start-up instead of showing up as a broken search result.

export const commandIndexPath = 'docs/command-index.md';
const scopes = new Set(['exam', 'extra']);
const fields = new Set(['Scope', 'Keywords', 'Man', 'Help', 'Remember', 'Gotcha']);

// The same heading-to-id rule as catalog.mjs, so each entry links to its own anchor on the page.
export function headingId(text) {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\w -]/gu, '').replaceAll(' ', '-') || 'section';
}

export function parseCommandIndex(path, source) {
  const entries = [];
  const titles = new Set();
  let entry = null;
  let fence = null;
  const lines = source.split('\n');
  const fail = (n, message) => {
    throw new Error(`${path}:${n + 1}: ${message}`);
  };
  const finish = (n) => {
    if (!entry) return;
    // Errors point at the line where the entry starts, which is where the author looks.
    const at = entry.line;
    if (!entry.scope) fail(at, `"${entry.title}" has no Scope`);
    if (!scopes.has(entry.scope)) fail(at, `"${entry.title}" has Scope ${entry.scope}; use exam or extra`);
    if (!entry.keywords.length) fail(at, `"${entry.title}" has no Keywords`);
    if (!entry.man.length && !entry.help) fail(at, `"${entry.title}" needs a Man or Help line`);
    if (!entry.blocks.length) fail(at, `"${entry.title}" has no command block`);
    entries.push(entry);
    entry = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence !== null) {
      if (/^```\s*$/.test(line)) {
        if (entry) entry.blocks.push(fence);
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const open = /^```(\w*)\s*$/.exec(line);
    if (open) {
      if (!entry) fail(i, 'a code block outside an entry');
      fence = { language: open[1] || 'text', lines: [] };
      continue;
    }
    if (line.startsWith('### ')) {
      finish(i);
      const title = line.slice(4).trim();
      if (titles.has(title)) fail(i, `duplicate entry "${title}"`);
      titles.add(title);
      entry = {
        title, line: i, anchor: headingId(title), scope: null, keywords: [], man: [], help: null,
        remember: '', gotcha: '', blocks: [], commands: [], path,
      };
      continue;
    }
    if (line.startsWith('## ')) {
      finish(i);
      continue;
    }
    const field = /^- (\w+): (.*)$/.exec(line);
    if (field && entry) {
      const [, key, value] = field;
      if (!fields.has(key)) fail(i, `unknown field "${key}" in "${entry.title}"`);
      const text = value.trim();
      switch (key) {
        case 'Scope': entry.scope = text; break;
        case 'Keywords': entry.keywords = text.split(',').map(k => k.trim()).filter(Boolean); break;
        case 'Man': entry.man = text.split(',').map(m => m.trim()).filter(Boolean); break;
        case 'Help': entry.help = text; break;
        // Shown as plain text in results, so the Markdown code marks come off here.
        case 'Remember': entry.remember = text.replaceAll('`', ''); break;
        case 'Gotcha': entry.gotcha = text.replaceAll('`', ''); break;
      }
    }
  }
  if (fence !== null) fail(lines.length - 1, 'unclosed code block');
  finish(lines.length);

  for (const e of entries) {
    e.commands = e.blocks.flatMap(b => b.lines.filter(l => l.trim() && !/^#/.test(l.trim())).map(l => l.trim()));
    // The line shown in results: the first shell line, else the first line of anything.
    const shell = e.blocks.find(b => /^(bash|sh|console|text)$/.test(b.language)) ?? e.blocks[0];
    e.show = shell.lines.map(l => l.trim()).find(l => l && !l.startsWith('#')) ?? '';
  }
  return entries;
}

// Plain data for the browser: what the search matches and what a result shows.
export function searchRecords(entries) {
  return entries.map(e => ({
    t: e.title,
    k: e.keywords,
    c: e.commands.join(' '),
    s: e.show,
    m: [...e.man, e.help].filter(Boolean).join(', '),
    r: e.remember,
    g: e.gotcha,
    x: e.scope === 'extra',
    a: e.anchor,
  }));
}

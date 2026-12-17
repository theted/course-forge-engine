// Claude Code's own rules, as code a checker can run against the learner's files: permission rules
// and settings layers, rule-file paths, hook matchers and `if` filters, and what a PreToolUse hook's
// exit code and output decide. Written from the docs, checked 2026-12-17:
//
//   permissions   https://code.claude.com/docs/en/permissions
//   settings      https://code.claude.com/docs/en/settings
//   hooks         https://code.claude.com/docs/en/hooks          (and hooks-guide, for `if`)
//   SDK hooks     https://code.claude.com/docs/en/agent-sdk/hooks
//   memory        https://code.claude.com/docs/en/memory         (path-specific rules)
//   models        https://code.claude.com/docs/en/model-config   (aliases)
//
//   import { decide, simulatePreToolUse } from 'course-forge-engine/claude-code';
//   decide({ tool: 'Bash', command: 'git push origin main' }, layers)   // { decision: 'ask', rule, file, why }
//
// Where the docs leave a case open, the choice is written next to the code. Nothing here needs WORK
// or COURSE_ROOT: hook commands run with runGroup() from course-forge-engine/run.
import { posix } from 'node:path';
import { MODELS } from './pricing.mjs';
import { runGroup } from './run.mjs';
import { frontmatter } from './util.mjs';

// ── Globs ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Expands every {a,b} group (nested groups and \-escapes too): "src/*.{ts,tsx}" → ["src/*.ts",
 * "src/*.tsx"]. A group without a comma ("{x}") stays literal.
 */
export const expandBraces = pattern => {
  let depth = 0;
  let start = -1;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') { i++; continue; }
    if (c === '{') { if (depth++ === 0) start = i; } else if (c === '}' && depth > 0 && --depth === 0) {
      const inner = pattern.slice(start + 1, i);
      const parts = [];
      let d = 0, from = 0;
      for (let j = 0; j < inner.length; j++) {
        if (inner[j] === '\\') { j++; continue; }
        if (inner[j] === '{') d++;
        else if (inner[j] === '}') d--;
        else if (inner[j] === ',' && d === 0) { parts.push(inner.slice(from, j)); from = j + 1; }
      }
      parts.push(inner.slice(from));
      if (parts.length < 2) continue;
      const head = pattern.slice(0, start);
      const tail = pattern.slice(i + 1);
      return parts.flatMap(p => expandBraces(head + p + tail));
    }
  }
  return [pattern];
};

/**
 * A brace-free glob as the body of a RegExp over POSIX paths: `*` and `?` stay inside one path
 * segment, `**` spans folders (`**\/` also matches no folder at all), `[abc]` / `[!abc]` are
 * character classes, `\x` is a literal x. Null when the pattern is invalid (an unclosed "[").
 */
export const globSource = glob => {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\' && i + 1 < glob.length) { out += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); continue; }
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
      continue;
    }
    if (c === '?') { out += '[^/]'; continue; }
    if (c === '[') {
      const end = glob.indexOf(']', i + 2);
      if (end === -1) return null;
      let body = glob.slice(i + 1, end);
      if (body.startsWith('!')) body = `^${body.slice(1)}`;
      out += `[${body.replace(/\\/g, '\\\\')}]`;
      i = end;
      continue;
    }
    out += c.replace(/[.+^${}()|\\/]/g, '\\$&');
  }
  return out;
};

// ── Path-specific rules (.claude/rules/*.md) ────────────────────────────────────────────────────
// memory docs, "Path-specific rules": patterns are relative to the rule's base directory; one with
// no "/" ("*.md") matches at any depth, a leading "/" ("/*.md") only in the base directory,
// anything else ("src/components/*.tsx") at that path. A pattern with an invalid "[" matches
// nothing. Brace groups expand within one budget per rule: 1,000 patterns and 4 MiB; a pattern that
// would pass it is used unexpanded, and its literal braces match no files.

/** One brace-free `paths` pattern as a RegExp over a base-relative POSIX path, or null when invalid. */
export const globRegExp = pattern => {
  let p = String(pattern).trim().replace(/^\.\//, '');
  if (p.startsWith('/')) p = p.slice(1);
  else if (!p.replace(/\/$/, '').includes('/')) p = `**/${p}`;
  const source = globSource(p.replace(/\/$/, ''));
  return source === null ? null : new RegExp(`^${source}$`);
};

/** Expands a rule's whole `paths` list within the docs' budget (1,000 patterns, 4 MiB). */
export const expandPaths = (patterns, { maxPatterns = 1000, maxBytes = 4 * 1024 * 1024 } = {}) => {
  let count = 0, bytes = 0;
  return patterns.flatMap(p => {
    if (!/[{}]/.test(p)) return [p];
    const expanded = expandBraces(p);
    const size = expanded.reduce((n, e) => n + Buffer.byteLength(e), 0);
    if (count + expanded.length > maxPatterns || bytes + size > maxBytes) return [p];
    count += expanded.length;
    bytes += size;
    return expanded;
  });
};

/** Whether any of a rule's `paths` patterns (brace groups expanded) matches a base-relative POSIX path. */
export const pathsMatch = (patterns, relPath) =>
  expandPaths(patterns.map(String)).some(p => globRegExp(p)?.test(relPath) ?? false);

/** Whether one `paths` pattern matches a base-relative path. */
export const ruleGlobMatches = (pattern, relPath) => pathsMatch([pattern], relPath);

/**
 * A rule's `paths` value as a list of patterns: a YAML list, or a comma-separated string (split on
 * commas outside brace groups, so "src/*.{ts,tsx}, lib/*.ts" is two patterns). Null when absent.
 */
export const pathsList = value => {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean);
  const out = [];
  let cur = '', depth = 0;
  for (const c of String(value)) {
    if (c === '{') depth++;
    if (c === '}') depth = Math.max(0, depth - 1);
    if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
};

/**
 * The scope of a rule file's text: { paths } (a list of patterns, or null when the rule loads at
 * launch for every file) and `error` when its frontmatter's YAML doesn't parse (then Claude Code
 * ignores the frontmatter and the rule loads as if it had no paths).
 */
export const ruleScope = text => {
  const { meta, error } = frontmatter(text);
  if (error) return { paths: null, error };
  const paths = pathsList(meta?.paths);
  return { paths: paths?.length ? paths : null };
};

// ── Permission rules ────────────────────────────────────────────────────────────────────────────

/**
 * "Bash(git push *)" → { tool: 'Bash', spec: 'git push *' }; "Read" → { tool: 'Read', spec:
 * undefined }. `Bash()` and `Bash(*)` keep their spec ('' and '*'): both match every command.
 */
export const parseRule = rule => {
  const s = String(rule ?? '').trim();
  const m = s.match(/^([^()\s]+)\s*(?:\(([\s\S]*)\))?$/);
  if (!m) return { tool: s, spec: undefined };
  return { tool: m[1], spec: m[2] };
};

/**
 * A tool list as Claude Code reads `allowed-tools`, `tools` or --allowedTools: a YAML list, or a
 * string split on commas and spaces outside parentheses ("Read Bash(git diff *)" is two rules).
 */
export const toolList = value => {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean);
  const out = [];
  let cur = '', depth = 0;
  for (const c of String(value)) {
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (c === ',' || /\s/.test(c))) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};

const escapeRe = s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const collapse = s => String(s).trim().replace(/\s+/g, ' ');

/**
 * Bash rule wildcard matching against one simple command (permissions docs, "Wildcard patterns"):
 * `*` matches any text, spaces included; a trailing " *" that is the rule's only wildcard also
 * matches the bare command (`ls *` matches `ls`, not `lsof`); a trailing ":*" means " *" (only at
 * the end). Without a wildcard the whole command must match. No spec, '' and '*' match everything.
 * Runs of whitespace count as one space.
 */
export const bashSpecMatches = (spec, command) => {
  if (spec === undefined || spec === null || spec.trim() === '' || spec.trim() === '*') return true;
  let s = collapse(spec);
  if (s.endsWith(':*')) s = `${s.slice(0, -2)} *`;
  const cmd = collapse(command);
  if (new RegExp(`^${s.split('*').map(escapeRe).join('.*')}$`, 's').test(cmd)) return true;
  return (s.match(/\*/g) ?? []).length === 1 && s.endsWith(' *') && cmd === s.slice(0, -2);
};

const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '(']);
const CLOSERS = /^(done|fi|esac|\}|\))$/;
const count = (s, c) => s.split(c).length - 1;
const tidy = part => {
  let p = part.trim();
  for (;;) {
    const word = p.split(/\s+/)[0];
    if (p.startsWith('(') || p.startsWith('{ ')) { p = p.slice(1).trim(); continue; }
    if (KEYWORDS.has(word) && p.length > word.length) { p = p.slice(word.length).trim(); continue; }
    break;
  }
  for (;;) {
    if (p.endsWith(')') && count(p, '(') < count(p, ')')) { p = p.slice(0, -1).trim(); continue; }
    if (p.endsWith('}') && count(p, '{') < count(p, '}')) { p = p.slice(0, -1).trim(); continue; }
    break;
  }
  return CLOSERS.test(p) ? '' : p;
};

/**
 * Splits a shell command into simple commands, as Claude Code does before matching Bash rules: on
 * &&, ||, ;, |, |&, & and newlines outside quotes. Commands inside $( ), backticks and <( ) are
 * added too, and grouping and control-flow words are dropped, so `for f in *; do rm $f; done`
 * yields `for f in *` and `rm $f`. Returns { parts, unparseable }: unparseable when a quote is left
 * open or the command ends in &&, || or |, in which case allow rules approve nothing.
 */
export const parseCommand = command => {
  const text = String(command ?? '');
  const parts = [];
  let cur = '';
  let quote = null;
  let depth = 0; // inside $( ) or <( )
  let tick = false; // inside backticks
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      cur += c;
      continue;
    }
    if (c === '\\' && i + 1 < text.length) { cur += c + text[++i]; continue; }
    if ((c === '$' || c === '<') && text[i + 1] === '(' && text[i + 2] !== '(') { depth++; cur += c + text[++i]; continue; }
    if (c === ')' && depth > 0) { depth--; cur += c; continue; }
    if (c === '`') { tick = !tick; cur += c; continue; }
    if (quote === '"') {
      if (c === '"' && depth === 0 && !tick) quote = null;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (depth === 0 && !tick && (c === '\n' || c === ';' || c === '&' || c === '|')) {
      if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>' || text[i - 1] === '<')) { cur += c; continue; } // 2>&1, &>file
      parts.push(cur);
      cur = '';
      if ((c === '&' || c === '|') && (text[i + 1] === c || (c === '|' && text[i + 1] === '&'))) i++;
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  const unparseable = quote !== null || depth > 0 || tick || /(&&|\|\||\|)\s*$/.test(text.trim());
  const out = parts.map(tidy).filter(Boolean);
  for (const m of text.matchAll(/\$\(([^()]*)\)|`([^`]*)`|<\(([^()]*)\)/g)) {
    const inner = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (inner) out.push(...parseCommand(inner).parts);
  }
  return { parts: out, unparseable };
};

/** The simple commands in a shell command: parseCommand(command).parts. */
export const subcommands = command => parseCommand(command).parts;

/** Whether a command holds $( ), backticks or a $VAR, which `if` patterns can't see through. */
export const hasExpansion = command => /\$\(|`|\$[A-Za-z_{]/.test(String(command ?? ''));

/** Words of a simple command, quotes kept inside each word. */
const words = simple => {
  const out = [];
  let cur = '', quote = null;
  for (const c of String(simple)) {
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (/\s/.test(c)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
};

/** Wrappers Claude Code strips before matching Bash rules (permissions docs, "Wrappers"). */
export const WRAPPERS = ['timeout', 'time', 'nice', 'nohup', 'stdbuf', 'command', 'builtin', 'noglob'];
/**
 * Variables an allow rule matches past (`NODE_ENV=test npm test`). The docs name NODE_ENV as an
 * example of "certain known-safe variables" without listing them; deny and ask rules match past any.
 */
export const SAFE_ENV = ['NODE_ENV'];

/**
 * A simple command as a Bash rule of `kind` sees it: leading VAR=value assignments (for allow, only
 * SAFE_ENV ones), the wrappers (with their own options: `timeout -s KILL 30 cmd`, `nice -n 5 cmd`,
 * not `command -v`) and `xargs` without flags stripped.
 */
export const stripWrappers = (simple, { kind = 'deny', safeEnv = SAFE_ENV } = {}) => {
  let w = words(simple);
  const optionsWithValue = { timeout: ['-s', '-k', '--signal', '--kill-after'], nice: ['-n', '--adjustment'], stdbuf: ['-i', '-o', '-e', '--input', '--output', '--error'] };
  for (;;) {
    const [first, second] = w;
    if (w.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      if (kind === 'allow' && !safeEnv.includes(first.split('=')[0])) break;
      w = w.slice(1);
      continue;
    }
    if (w.length > 1 && WRAPPERS.includes(first) && !(first === 'command' && /^-[vV]$/.test(second))) {
      let i = 1;
      const takes = optionsWithValue[first] ?? [];
      while (i < w.length - 1 && w[i].startsWith('-')) i += takes.includes(w[i]) ? 2 : 1;
      if (first === 'timeout' && i < w.length - 1 && /^\d/.test(w[i])) i++;
      w = w.slice(i);
      continue;
    }
    if (w.length > 1 && first === 'xargs' && !second.startsWith('-')) {
      w = w.slice(1);
      continue;
    }
    break;
  }
  return w.join(' ');
};

const READ_ONLY = new Set(['ls', 'cat', 'echo', 'pwd', 'head', 'tail', 'grep', 'find', 'wc', 'which', 'diff', 'stat', 'du', 'cd']);
const READ_ONLY_GIT = new Set(['status', 'log', 'diff', 'show', 'blame']);
/**
 * Whether a simple command is in the docs' built-in read-only set (ls, cat, echo, pwd, head, tail,
 * grep, find, wc, which, diff, stat, du, cd, read-only git), which runs without a prompt. A
 * redirect to a file, or find with an action that runs, deletes or writes, is not read-only.
 */
export const readOnlyCommand = simple => {
  const w = words(stripWrappers(simple, { kind: 'allow' }));
  if (!w.length) return false;
  if (w.some(x => /^\d*>{1,2}/.test(x) && !/^\d*>{1,2}&?\/dev\/null$/.test(x) && x !== '2>&1')) return false;
  if (w[0] === 'find' && w.some(x => /^-(exec|execdir|ok|okdir|delete|fprint\w*|fls|files0-from)$/.test(x))) return false;
  if (READ_ONLY.has(w[0])) return true;
  return w[0] === 'git' && READ_ONLY_GIT.has(w[1]);
};

// Paths. Read and Edit rules use gitignore patterns anchored as the permissions docs' "How path
// patterns match" says: `//path` from the filesystem root, `~/path` from the home folder, `/path`
// from the settings source (the primary working directory for project, local, managed, CLI and
// session rules; ~/.claude for user settings; the file's folder for --settings), `path` and `./path`
// from the current directory. A pattern with no "/" (`.env`, `*.pem`) matches at any depth; so does
// `dir/**` in a deny or ask rule (in an allow rule only at the anchor). `./dir/**` stays anchored:
// the docs read `./.env` as "the .env file in the current directory". A pattern that matches a
// folder matches every file under it.

const SOURCE_ANCHOR = { user: 'home', flagSettings: 'dir' };

/**
 * How a Read/Edit rule path matches `file`: 'file' (the file itself), 'dir' (a folder above it, so
 * no `!` rule can reopen the file), or null. `file` is absolute or relative to cwd. Context:
 * { kind: 'deny' | 'ask' | 'allow', source, cwd, projectDir (default cwd), home, settingsDir }.
 * Defaults put cwd and the project at /project and home at /home/user, so relative paths work.
 */
export const pathMatch = (spec, file, { kind = 'deny', source = 'project', cwd = '/project', projectDir = cwd, home = '/home/user', settingsDir } = {}) => {
  if (spec === undefined || spec === null) return 'file';
  let p = String(spec).trim();
  if (p === '' || p === '*' || p === '**') return 'file';
  if (p.startsWith('!')) return null; // a negation; decide() applies it
  let anchor;
  if (p.startsWith('//')) { anchor = '/'; p = p.slice(2); } else if (p.startsWith('~/')) { anchor = home; p = p.slice(2); } else if (p.startsWith('/')) {
    const where = SOURCE_ANCHOR[source];
    anchor = where === 'home' ? posix.join(home, '.claude') : where === 'dir' && settingsDir ? settingsDir : projectDir;
    p = p.slice(1);
  } else {
    anchor = cwd;
    if (p.startsWith('./')) p = p.slice(2);
    else if (!p.replace(/\/$/, '').includes('/')) p = `**/${p}`;
    else if (kind !== 'allow' && /^[^/*?[\]]+\/\*\*$/.test(p)) p = `**/${p}`;
  }
  const dirOnly = p.endsWith('/');
  const source_ = globSource(p.replace(/\/+$/, ''));
  if (source_ === null) return null;
  const re = new RegExp(`^${source_}$`);
  const abs = posix.resolve(cwd, String(file));
  const rel = posix.relative(anchor, abs);
  if (!rel || rel.startsWith('..') || posix.isAbsolute(rel)) return null;
  const segs = rel.split('/');
  for (let i = 1; i <= segs.length; i++) {
    if (i === segs.length && dirOnly) break;
    if (re.test(segs.slice(0, i).join('/'))) return i === segs.length ? 'file' : 'dir';
  }
  return null;
};

/** Whether a Read/Edit rule path matches a file (see pathMatch for the context). */
export const filePatternMatches = (spec, file, context) => pathMatch(spec, file, context) !== null;

const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'];
const PATH_RULE_TOOLS = ['Read', 'Edit'];
const globName = (pattern, name) => new RegExp(`^${pattern.split('*').map(escapeRe).join('.*')}$`).test(name);

/** The path a file tool call works on: call.path, or the input's file_path, notebook_path or path. */
const callPath = call => call.path ?? call.input?.file_path ?? call.input?.notebook_path ?? call.input?.path ?? call.tool_input?.file_path ?? call.tool_input?.path;

/**
 * Whether one rule of `kind` (deny, ask or allow) applies to a tool call, and how: 'file', 'dir'
 * (a path rule matched a folder above the file) or null. `call` is { tool: 'Bash', command },
 * { tool: 'Read' | 'Edit' | 'Write' | ..., path }, or { tool, input } for any other tool. For Bash,
 * deny and ask apply when any simple command matches (wrappers and assignments stripped); allow
 * needs a single simple command (decide() checks each one).
 * Tool names: a rule naming the tool alone covers every use; Read rules cover Read, Glob and Grep,
 * and a Read deny also blocks Edit and Write; Edit rules cover every editing tool; Write, Glob,
 * Grep and NotebookEdit rules with a path match nothing. Deny and ask rules may glob the tool name
 * ("*", "mcp__*"); allow rules only after a literal mcp__<server>__ prefix. Specs on other tools
 * are `param:value` patterns (`WebFetch(domain:example.com)`, `mcp__db__run(query:select *)`).
 */
export const ruleMatches = (rule, call, { kind = 'deny', ...context } = {}) => {
  const { tool, spec } = typeof rule === 'string' ? parseRule(rule) : rule;
  const name = call.tool ?? call.tool_name;
  if (tool.includes('*')) {
    if (kind === 'allow' && !/^mcp__[^*_]+(?:_[^*_]+)*__/.test(tool)) return null;
    return spec === undefined && globName(tool, name) ? 'file' : null;
  }
  if (name === 'Bash' && tool === 'Bash') {
    const command = call.command ?? call.input?.command ?? call.tool_input?.command ?? '';
    const parsed = parseCommand(command);
    const parts = kind === 'allow' ? [command] : parsed.unparseable ? [...parsed.parts, command] : parsed.parts;
    return parts.some(p => bashSpecMatches(spec, p) || bashSpecMatches(spec, stripWrappers(p, { kind }))) ? 'file' : null;
  }
  const readFamily = READ_TOOLS.includes(name);
  const editFamily = EDIT_TOOLS.includes(name);
  if (PATH_RULE_TOOLS.includes(tool) && (readFamily || editFamily)) {
    const covers = tool === 'Read' ? readFamily || (kind === 'deny' && (name === 'Edit' || name === 'Write' || name === 'MultiEdit')) : editFamily;
    if (!covers) return null;
    if (spec === undefined) return 'file';
    const path = callPath(call);
    return path === undefined ? null : pathMatch(spec, path, { kind, ...context });
  }
  if (tool !== name && !(spec === undefined && /^mcp__[^_]+(?:_[^_]+)*$/.test(tool) && String(name).startsWith(`${tool}__`))) return null; // mcp__server: every tool of that server
  if (spec === undefined || spec.trim() === '' || spec.trim() === '*') return 'file';
  if (['Write', 'Glob', 'Grep', 'NotebookEdit', 'Bash'].includes(tool)) return null;
  const m = spec.match(/^([\w.-]+):([\s\S]*)$/);
  if (!m) return null;
  const input = call.input ?? call.tool_input ?? {};
  if (tool === 'WebFetch' && m[1] === 'domain') {
    let host;
    try { host = new URL(input.url).hostname; } catch { return null; }
    return host === m[2] || globName(m[2], host) ? 'file' : null;
  }
  return input[m[1]] !== undefined && globName(m[2].trim(), String(input[m[1]])) ? 'file' : null;
};

/** The first rule in `rules` (a list of strings) that applies to `call` as a `kind` rule, or null. */
export const findRule = (rules, call, { kind = 'deny', ...context } = {}) => {
  for (const rule of rules ?? []) if (ruleMatches(rule, call, { kind, ...context })) return rule;
  return null;
};

/**
 * The first rule of one settings file's `kind` list that applies, honouring `!` negations: a
 * `!pattern` carves the paths it matches out of the `path` / `./path` rules listed before it in the
 * same list, but can't reopen a file inside a folder a rule blocks as a whole.
 */
const firstInList = (list, call, kind, context) => {
  let hit = null, viaDir = false;
  for (const r of list) {
    if (r.spec !== undefined && r.spec.trim().startsWith('!')) {
      if (!hit || viaDir || /^(\/|~\/)/.test(hit.spec?.trim() ?? '')) continue;
      if (ruleMatches({ tool: r.tool, spec: r.spec.trim().slice(1).replace(/^(\/\/|~\/|\/)/, '') }, call, { kind, ...context })) hit = null;
      continue;
    }
    if (hit) continue;
    const how = ruleMatches(r, call, { kind, ...context, source: r.source, settingsDir: r.dir });
    if (how) { hit = r; viaDir = how === 'dir'; }
  }
  return hit;
};

/**
 * The permission decision for one tool call: { decision: 'deny' | 'ask' | 'allow', rule, file,
 * source, why }. `layers` lists every settings file the session reads, as [{ source ('managed',
 * 'cli', 'local', 'project', 'user' or 'flagSettings'), file (a name for messages), settings, dir
 * (for flagSettings) }]; their rules combine. Deny rules are checked first, then ask, then allow,
 * and the first that matches decides, whatever file it is in. A Bash call is allowed only when
 * every simple command in it is allowed by a rule or is read-only; an unparseable command is never
 * approved by an allow rule. Without a matching rule, reads (Read, Glob, Grep) and read-only
 * commands run; everything else asks.
 * Context: { cwd, projectDir, home } as for pathMatch.
 */
export const decide = (call, layers, context = {}) => {
  const lists = { deny: [], ask: [], allow: [] };
  for (const layer of layers ?? []) {
    const perms = layer?.settings?.permissions ?? {};
    for (const kind of ['deny', 'ask', 'allow']) {
      const list = (Array.isArray(perms[kind]) ? perms[kind] : []).map(rule => ({ rule, ...parseRule(rule), source: layer.source, file: layer.file, dir: layer.dir }));
      if (list.length) lists[kind].push(list);
    }
  }
  const name = call.tool ?? call.tool_name;
  const found = (decision, hit) => ({ decision, rule: hit.rule, file: hit.file ?? null, source: hit.source ?? null, why: `${decision} rule ${hit.rule}${hit.file ? ` in ${hit.file}` : ''}` });
  for (const kind of ['deny', 'ask']) {
    for (const list of lists[kind]) {
      const hit = firstInList(list, call, kind, context);
      if (hit) return found(kind, hit);
    }
  }
  const allowFor = c => {
    for (const list of lists.allow) {
      const hit = firstInList(list, c, 'allow', context);
      if (hit) return hit;
    }
    return null;
  };
  if (name === 'Bash') {
    const command = call.command ?? call.input?.command ?? '';
    const { parts, unparseable } = parseCommand(command);
    if (unparseable) return { decision: 'ask', rule: null, file: null, source: null, why: `\`${command}\` can't be split into simple commands, so no allow rule approves it and Claude Code prompts` };
    let last = null;
    for (const part of parts) {
      const hit = allowFor({ tool: 'Bash', command: part });
      if (hit) { last = hit; continue; }
      if (readOnlyCommand(part)) continue;
      return { decision: 'ask', rule: null, file: null, source: null, why: `no rule allows \`${part}\`, so Claude Code prompts` };
    }
    return last ? found('allow', last) : { decision: 'allow', rule: null, file: null, source: null, why: 'read-only commands run without a prompt' };
  }
  const hit = allowFor(call);
  if (hit) return found('allow', hit);
  if (READ_TOOLS.includes(name)) return { decision: 'allow', rule: null, file: null, source: null, why: 'reads run without a prompt' };
  return { decision: 'ask', rule: null, file: null, source: null, why: `no rule allows ${name}${callPath(call) ? ` ${callPath(call)}` : ''}, so Claude Code prompts` };
};

/** Settings sources, highest precedence first (settings docs, "Settings precedence"). */
export const SETTINGS_PRECEDENCE = ['managed', 'cli', 'local', 'project', 'user'];

/**
 * A scalar setting's effective value: { value, file, source } from the highest-precedence layer
 * that sets `key` (a dotted path such as "permissions.defaultMode" works too). Layers with a known
 * source are ordered by SETTINGS_PRECEDENCE; others keep their place after them.
 */
export const effective = (layers, key) => {
  const rank = l => { const i = SETTINGS_PRECEDENCE.indexOf(l?.source === 'flagSettings' ? 'cli' : l?.source); return i < 0 ? SETTINGS_PRECEDENCE.length : i; };
  const ordered = [...(layers ?? [])].map((l, i) => [l, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([l]) => l);
  const path = String(key).split('.');
  for (const layer of ordered) {
    let v = layer?.settings;
    let found = true;
    for (const k of path) {
      if (v && typeof v === 'object' && Object.hasOwn(v, k)) v = v[k];
      else { found = false; break; }
    }
    if (found) return { value: v, file: layer.file ?? null, source: layer.source ?? null };
  }
  return { value: undefined, file: null, source: null };
};

// ── Models ──────────────────────────────────────────────────────────────────────────────────────

/** Claude Code's model aliases (model-config docs, "Model aliases"); they move to newer models over time. */
export const MODEL_ALIASES = ['default', 'best', 'fable', 'sonnet', 'opus', 'haiku', 'sonnet[1m]', 'opus[1m]', 'opusplan'];
/** The full model ids that pin a version (course-forge-engine/pricing MODELS). */
export const PINNED_MODELS = Object.keys(MODELS);
/** 'pinned' for a current full model id, 'alias' for a Claude Code alias, else 'unknown'. */
export const modelKind = id => {
  if (typeof id !== 'string') return 'unknown';
  if (PINNED_MODELS.includes(id)) return 'pinned';
  if (MODEL_ALIASES.includes(id.toLowerCase())) return 'alias';
  return 'unknown';
};

// ── Hooks: which handlers run ───────────────────────────────────────────────────────────────────

/**
 * Whether a hook matcher selects `value` (hooks docs, "Matcher patterns"): "*", "" or no matcher
 * match everything; a matcher of only letters, digits, "_", "-", spaces, "," and "|" is an exact
 * name or a list of exact names; anything else is an unanchored JavaScript regular expression (so
 * "Edit.*" also matches NotebookEdit). An invalid regular expression matches nothing.
 */
export const matcherMatches = (matcher, value) => {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  if (/^[A-Za-z0-9_\- ,|]+$/.test(matcher)) return matcher.split(/[|,]/).map(s => s.trim()).filter(Boolean).includes(value);
  try {
    return new RegExp(matcher).test(value);
  } catch {
    return false;
  }
};
/** The same as matcherMatches(). */
export const matcherFires = matcherMatches;

/** The input field each event's matcher is tested against; events not listed ignore the matcher and always fire. */
export const MATCHER_FIELD = {
  PreToolUse: 'tool_name', PostToolUse: 'tool_name', PostToolUseFailure: 'tool_name', PermissionRequest: 'tool_name', PermissionDenied: 'tool_name',
  SubagentStart: 'agent_type', SubagentStop: 'agent_type', SessionStart: 'source', PreCompact: 'trigger', PostCompact: 'trigger', Notification: 'notification_type',
};
/** Events whose handlers may set `if`; on any other event a handler with `if` doesn't run. */
export const IF_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'PreSkillShellCommand'];

/**
 * Whether a handler's `if` (one permission rule) lets it run for a tool call (hooks guide, "Filter
 * by tool name and arguments with the if field"): the rule's tool must be the call's tool; Bash
 * patterns match each simple command (leading assignments stripped, $( ) and backticks included),
 * and a pattern naming more than the command run anyway when the command holds $( ), backticks or
 * $VAR, or can't be split; Read, Edit, Write and NotebookEdit patterns match the file path; Grep
 * and Glob patterns the `pattern` argument.
 */
export const ifMatches = (condition, call, context = {}) => {
  if (condition === undefined || condition === null || condition === '') return true;
  const { tool, spec } = parseRule(condition);
  const name = call.tool_name ?? call.tool;
  const input = call.tool_input ?? call.input ?? {};
  if (tool !== name && !(tool === 'Bash' && name === 'Monitor')) return false;
  if (spec === undefined || spec.trim() === '' || spec.trim() === '*') return true;
  if (tool === 'Bash' || tool === 'PowerShell') {
    const command = String(input.command ?? '');
    const { parts, unparseable } = parseCommand(command);
    if (unparseable) return true;
    const core = spec.trim().replace(/( \*|:\*)$/, '');
    if (hasExpansion(command) && (/\s/.test(core) || core.includes('*'))) return true;
    return parts.some(p => bashSpecMatches(spec, p.replace(/^([A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '')));
  }
  if (['Read', 'Edit', 'Write', 'NotebookEdit'].includes(tool)) {
    const path = input.file_path ?? input.notebook_path ?? input.path;
    return path !== undefined && filePatternMatches(spec, path, { kind: 'deny', cwd: call.cwd ?? context.cwd ?? context.projectDir, projectDir: context.projectDir });
  }
  if (tool === 'Grep' || tool === 'Glob') return bashSpecMatches(spec, String(input.pattern ?? ''));
  return false;
};

/**
 * The handlers registered for `event` that would run for `input` (a hook input, or at least
 * { tool_name, tool_input }): their group's matcher fires (a Bash matcher also fires for Monitor on
 * PreToolUse and PermissionRequest) and their `if` allows it. `types` limits the handler types
 * (default: command). Returns the handler objects as written in the settings.
 */
export const hookHandlers = (settings, event, input = {}, { types = ['command'], ...context } = {}) => {
  const groups = settings?.hooks?.[event];
  if (!Array.isArray(groups)) return [];
  const field = MATCHER_FIELD[event];
  const fires = g => {
    if (!field) return true;
    const value = input[field];
    if (matcherMatches(g?.matcher, value)) return true;
    return value === 'Monitor' && (event === 'PreToolUse' || event === 'PermissionRequest') && matcherMatches(g?.matcher, 'Bash');
  };
  return groups
    .filter(g => g && typeof g === 'object' && fires(g))
    .flatMap(g => (Array.isArray(g.hooks) ? g.hooks : []))
    .filter(h => h && typeof h === 'object' && (!types || types.includes(h.type)) && (h.type !== 'command' || typeof h.command === 'string'))
    .filter(h => (h.if === undefined ? true : IF_EVENTS.includes(event) && ifMatches(h.if, input, context)));
};

/** The PreToolUse command handlers that would run for a tool call: hookHandlers(settings, 'PreToolUse', call). */
export const preToolUseHandlers = (settings, call, context) => hookHandlers(settings, 'PreToolUse', call, context);
/** hookHandlers() with the event first in the argument list: handlersFor(settings, 'PreToolUse', call). */
export const handlersFor = (settings, event, call, context) => hookHandlers(settings, event, call, context);

// ── Hooks: running a command handler and reading its outcome ───────────────────────────────────

/**
 * Runs one command handler as Claude Code does on Linux (hooks docs, "Exec form and shell form"):
 * with `args`, exec form (no shell; ${CLAUDE_PROJECT_DIR} and the other placeholders substituted as
 * plain text); without, shell form through `sh -c` (or `shell`, e.g. 'bash'). The input goes to
 * stdin as JSON (a string as it is); CLAUDE_PROJECT_DIR is in the environment; the command runs in
 * `cwd` (default projectDir) in its own process group. Resolves { code, stdout, stderr, timedOut }.
 */
export const runHandler = (handler, input, { projectDir, cwd = projectDir, timeout = 10_000, env = {}, shell = 'sh', placeholders = {} } = {}) => {
  const vars = { CLAUDE_PROJECT_DIR: projectDir, ...placeholders };
  const sub = s => Object.entries(vars).reduce((out, [k, v]) => (v === undefined ? out : out.replaceAll(`\${${k}}`, v)), String(s));
  const payload = typeof input === 'string' ? input : JSON.stringify(input);
  const childEnv = { ...env, ...(projectDir ? { CLAUDE_PROJECT_DIR: projectDir } : {}) };
  const seconds = Number(handler?.timeout);
  const ms = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, timeout) : timeout;
  if (Array.isArray(handler.args)) return runGroup(sub(handler.command), handler.args.map(sub), { cwd, env: childEnv, timeout: ms, input: payload });
  return runGroup(shell, ['-c', handler.command], { cwd, env: childEnv, timeout: ms, input: payload });
};

/** PreToolUse decisions, weakest first: when hooks disagree, deny > defer > ask > allow. */
export const DECISION_RANK = { allow: 1, ask: 2, defer: 3, deny: 4 };
/** The decision that wins among several (null and undefined ignored), or null. */
export const strongestDecision = decisions => decisions.filter(d => DECISION_RANK[d]).sort((a, b) => DECISION_RANK[b] - DECISION_RANK[a])[0] ?? null;

/**
 * What Claude Code does with one PreToolUse command run (hooks docs, "Exit code output" and
 * "PreToolUse decision control"):
 *   - exit 2 blocks, with stderr as the reason (or a JSON deny reason);
 *   - stdout that starts with "{" and ends with "}" is JSON; when it doesn't parse, that is a
 *     non-blocking error;
 *   - valid JSON decides through hookSpecificOutput { hookEventName: "PreToolUse",
 *     permissionDecision: allow | deny | ask | defer, permissionDecisionReason } on any exit code
 *     but 2 (a hookSpecificOutput without hookEventName "PreToolUse" is ignored; an unknown
 *     permissionDecision is invalid output);
 *   - valid JSON on an exit code other than 0 and 2 is still a success (the fields alone decide),
 *     unless the handler sets onFailure: "block", when the exit code makes it a failure;
 *   - any other exit code without valid JSON, a timeout or invalid output is a failure: a
 *     non-blocking error (the call goes ahead), unless onFailure is "block", which blocks it.
 * A top-level `decision` is PreToolUse's old, deprecated form: by default (legacyDecision 'map') "block"
 * and "approve" still map to deny and allow, as the docs say, with a note in `problems`; 'ignore'
 * leaves it out (only noted), and 'error' treats it as invalid output.
 * Returns { decision, blocked, reason, error, nonBlockingError, failClosed, via, problems }.
 */
export const preToolUseOutcome = ({ code, stdout, stderr, timedOut }, { onFailure, legacyDecision = 'map' } = {}) => {
  const problems = [];
  const out = String(stdout ?? '').trim();
  const err = String(stderr ?? '').trim();
  const base = { decision: null, blocked: false, reason: '', error: null, nonBlockingError: null, failClosed: false, via: null, problems };
  const failed = message => (onFailure === 'block'
    ? { ...base, decision: 'deny', blocked: true, reason: `the hook ${message === 'timed out' ? 'timed out' : `failed (${message})`}; blocking because onFailure is "block"`, failClosed: true, via: 'onFailure' }
    : { ...base, error: message, nonBlockingError: message });
  let json = null;
  let jsonError = null;
  if (out.startsWith('{') && out.endsWith('}')) {
    try {
      json = JSON.parse(out);
    } catch (e) {
      jsonError = `stdout starts with { but isn't valid JSON (${e.message})`;
    }
  }
  let decision = null;
  let reason = '';
  if (json) {
    const own = json.hookSpecificOutput;
    if (own && typeof own === 'object') {
      if (own.hookEventName !== 'PreToolUse') problems.push(`hookSpecificOutput needs hookEventName: "PreToolUse" (found ${JSON.stringify(own.hookEventName)}), so it was ignored`);
      else if (own.permissionDecision !== undefined) {
        if (!DECISION_RANK[own.permissionDecision]) jsonError = `permissionDecision ${JSON.stringify(own.permissionDecision)} is not allow, deny, ask or defer`;
        else [decision, reason] = [own.permissionDecision, String(own.permissionDecisionReason ?? '').trim()];
      }
    }
    if (json.decision !== undefined && !decision && !jsonError) {
      if (legacyDecision === 'map' && (json.decision === 'block' || json.decision === 'approve')) {
        [decision, reason] = [json.decision === 'block' ? 'deny' : 'allow', String(json.reason ?? '').trim()];
        problems.push(`a top-level "decision" is deprecated for PreToolUse ("${json.decision}" still maps to ${decision}): use hookSpecificOutput.permissionDecision`);
      } else if (legacyDecision === 'error') jsonError = 'a top-level "decision" is not how PreToolUse decides: use hookSpecificOutput.permissionDecision';
      else problems.push('a top-level "decision" is not a PreToolUse field and was ignored: use hookSpecificOutput.permissionDecision');
    }
    for (const k of ['permissionDecision', 'permissionDecisionReason']) if (k in json) problems.push(`${k} at the top level is ignored: it goes inside hookSpecificOutput`);
  }
  if (code === 2) return { ...base, decision: 'deny', blocked: true, reason: decision === 'deny' && reason ? reason : err, via: 'exit 2' };
  if (timedOut) return failed('timed out');
  if (jsonError) return failed(jsonError);
  if (code !== 0) {
    const why = `exit ${code ?? '(crashed)'}${err ? `: ${err.split('\n')[0]}` : ''}`;
    // Valid JSON on another exit code is a success: the exit code is ignored and the fields alone decide.
    if (json && onFailure !== 'block') return { ...base, decision, blocked: decision === 'deny', reason, via: decision ? 'json' : null };
    return failed(why);
  }
  return { ...base, decision, blocked: decision === 'deny', reason, via: decision ? 'json' : null };
};

/** The PreToolUse hook input Claude Code sends for `call` ({ tool_name, tool_input, ... }). */
export const preToolUseInput = (call, { projectDir, cwd = projectDir, sessionId = 'checker-session', toolUseId = 'toolu_checker_001', permissionMode = 'default' } = {}) => ({
  session_id: sessionId, transcript_path: posix.join(projectDir ?? '/project', '.transcript.jsonl'), cwd, permission_mode: permissionMode,
  hook_event_name: 'PreToolUse', tool_use_id: toolUseId, ...call,
});

/**
 * Runs one command (a handler object, or a shell command string) on a PreToolUse input and reads
 * the outcome: preToolUseOutcome() plus { code, stdout, stderr }. `event` is the input object (or a
 * string, to test input the hook can't read). Options as runHandler and preToolUseOutcome;
 * cwd defaults to WORK, then the current directory.
 */
export const hookOutcome = async (handler, event, { onFailure, legacyDecision, ...run } = {}) => {
  const h = typeof handler === 'string' ? { type: 'command', command: handler } : handler;
  const cwd = run.cwd ?? run.projectDir ?? (process.env.WORK || process.cwd());
  const r = await runHandler(h, event, { ...run, cwd });
  const outcome = preToolUseOutcome(r, { onFailure: onFailure ?? h.onFailure, legacyDecision });
  return { ...outcome, code: r.code, stdout: r.stdout, stderr: r.stderr, timedOut: r.timedOut };
};

/**
 * Plays Claude Code's PreToolUse step for one tool call ({ tool_name, tool_input }): every command
 * handler the settings select runs (in order) on the event JSON, and the call is blocked if any
 * blocks. `input` replaces the event JSON (a string, to test input the hook can't read).
 * Returns { fired, blocked, decision (the strongest), reasons, errors, codes, failClosedOnly,
 * stderr, problems, runs }; failClosedOnly means it was blocked only because a failing handler sets
 * onFailure: "block". Options: { projectDir, cwd, input, timeout, shell, env, legacyDecision }.
 */
export const simulatePreToolUse = async (settings, call, { projectDir, cwd = projectDir, input = null, legacyDecision, ...run } = {}) => {
  const event = input ?? preToolUseInput(call, { projectDir, cwd });
  const handlers = preToolUseHandlers(settings, { ...call, cwd }, { projectDir, cwd });
  const runs = [];
  for (const h of handlers) {
    const result = await runHandler(h, event, { projectDir, cwd, ...run });
    runs.push({ handler: h, result, outcome: preToolUseOutcome(result, { onFailure: h.onFailure, legacyDecision }) });
  }
  const blocking = runs.filter(r => r.outcome.blocked);
  return {
    fired: handlers.length,
    blocked: blocking.length > 0,
    decision: strongestDecision(runs.map(r => r.outcome.decision)),
    reasons: blocking.map(r => r.outcome.reason),
    errors: runs.filter(r => r.outcome.error).map(r => r.outcome.error),
    codes: runs.map(r => r.result.code),
    failClosedOnly: blocking.length > 0 && blocking.every(r => r.outcome.failClosed),
    stderr: runs.map(r => String(r.result.stderr ?? '')).join('\n'),
    problems: runs.flatMap(r => r.outcome.problems),
    runs,
  };
};

// ── Agent SDK hook callbacks ────────────────────────────────────────────────────────────────────
// agent-sdk/hooks docs: options.hooks maps an event to [{ matcher?, hooks: [callback], timeout?,
// onFailure? }]; every matching callback runs, as async (input, toolUseID, { signal }) => output.
// A callback that throws or returns nothing has failed: the action goes ahead unless the matcher
// sets onFailure: "block" (Stop and SubagentStop ignore it). A PreToolUse callback that passes its
// timeout blocks the tool call.

/**
 * Runs every callback registered for input.hook_event_name whose matcher fires. Resolves
 * { fired, outputs: [{ output, failed, timedOut, block }], problems }. timeoutMs (default 3000) is
 * the checker's budget per callback; a matcher's own `timeout` (seconds) is used when it is shorter.
 */
export const runSdkHooks = async (hooks, input, { toolUseID = input?.tool_use_id, timeoutMs = 3000 } = {}) => {
  const event = input.hook_event_name;
  const problems = [];
  const entries = hooks?.[event];
  if (entries !== undefined && !Array.isArray(entries)) problems.push(`hooks.${event} must be a list of matchers: [{ matcher, hooks: [callback] }]`);
  const field = MATCHER_FIELD[event];
  const callbacks = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !Array.isArray(entry.hooks)) {
      problems.push(`each entry in hooks.${event} needs hooks: [callback, ...]`);
      continue;
    }
    if (field && !matcherMatches(entry.matcher, input[field])) continue;
    const ms = Number.isFinite(entry.timeout) && entry.timeout > 0 ? Math.min(entry.timeout * 1000, timeoutMs) : timeoutMs;
    for (const fn of entry.hooks) callbacks.push({ fn, ms, block: entry.onFailure === 'block' && !['Stop', 'SubagentStop'].includes(event) });
  }
  const controller = new AbortController();
  const outputs = await Promise.all(callbacks.map(async ({ fn, ms, block }) => {
    let timer;
    let timedOut = false;
    try {
      if (typeof fn !== 'function') throw new Error('a hook is not a function');
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(new Error(`it did not answer within ${ms / 1000} s`)); }, ms);
      });
      const output = await Promise.race([Promise.resolve().then(() => fn(structuredClone(input), toolUseID, { signal: controller.signal })), timeout]);
      if (output === undefined || output === null || typeof output !== 'object') throw new Error('the callback returned nothing: return {} for "no decision"');
      return { output, failed: false, timedOut: false, block };
    } catch (e) {
      problems.push(`a ${event} callback ${timedOut ? 'timed out' : 'failed'} (${e?.message ?? e})`);
      return { output: {}, failed: true, timedOut, block };
    } finally {
      clearTimeout(timer);
    }
  }));
  return { fired: callbacks.length, outputs, problems };
};

/**
 * The Agent SDK's PreToolUse step for one call. Resolves { decision: 'allow' | 'deny' | 'ask' |
 * 'defer' | null, reason, fired, problems }. A callback that times out blocks the call (deny); one
 * that fails blocks it only with onFailure: "block". legacyDecision as for preToolUseOutcome.
 */
export const sdkPreToolUse = async (hooks, input, { legacyDecision = 'map', ...opts } = {}) => {
  const run = await runSdkHooks(hooks, { ...input, hook_event_name: 'PreToolUse' }, opts);
  const decisions = [];
  for (const { output, failed, timedOut, block } of run.outputs) {
    if (timedOut) { decisions.push(['deny', 'the hook did not respond before its timeout']); continue; }
    if (failed) {
      if (block) decisions.push(['deny', 'failed; blocking because onFailure is "block"']);
      continue;
    }
    const own = output.hookSpecificOutput;
    if (!own && (output.decision === 'block' || output.decision === 'approve')) {
      if (legacyDecision === 'map') decisions.push([output.decision === 'block' ? 'deny' : 'allow', output.reason]);
      run.problems.push(`a top-level "decision" is deprecated for PreToolUse${legacyDecision === 'map' ? ' (it still maps to deny / allow)' : ''}: use hookSpecificOutput.permissionDecision`);
      continue;
    }
    if (!own) {
      const stray = ['permissionDecision', 'decision', 'permissionDecisionReason'].filter(k => k in output);
      if (stray.length) run.problems.push(`${stray.join(' and ')} at the top level of the output is ignored: PreToolUse decisions go inside hookSpecificOutput`);
      continue;
    }
    if (own.hookEventName !== 'PreToolUse') {
      run.problems.push(`hookSpecificOutput needs hookEventName: "PreToolUse" (found ${JSON.stringify(own.hookEventName)}), so it was ignored`);
      continue;
    }
    const d = own.permissionDecision;
    if (d === undefined) {
      if ('decision' in own) run.problems.push('hookSpecificOutput.decision is not a PreToolUse field, so it was ignored: the field is permissionDecision');
      continue;
    }
    if (!DECISION_RANK[d]) {
      run.problems.push(`permissionDecision ${JSON.stringify(d)} is not allow, deny, ask or defer, so it was ignored`);
      continue;
    }
    decisions.push([d, own.permissionDecisionReason]);
  }
  const decision = strongestDecision(decisions.map(([d]) => d));
  return { decision, reason: decisions.find(([d]) => d === decision)?.[1], fired: run.fired, problems: run.problems };
};

/**
 * The Agent SDK's Stop step. Resolves { block, reason, fired, problems }: block means Claude is told
 * to keep working ({ decision: "block", reason } or hookSpecificOutput { hookEventName: "Stop",
 * additionalContext }).
 */
export const sdkStop = async (hooks, input, opts) => {
  const run = await runSdkHooks(hooks, { ...input, hook_event_name: input?.hook_event_name ?? 'Stop' }, opts);
  let block = false;
  let reason;
  for (const { output, failed } of run.outputs) {
    if (failed) continue;
    if (output.decision === 'block') {
      block = true;
      reason ??= output.reason;
      if (!output.reason) run.problems.push('decision "block" needs a reason: it is the only thing Claude reads about why it must go on');
      continue;
    }
    const own = output.hookSpecificOutput;
    if (own?.hookEventName === (input?.hook_event_name ?? 'Stop') && typeof own.additionalContext === 'string' && own.additionalContext.trim()) {
      block = true;
      reason ??= own.additionalContext;
      continue;
    }
    if ('permissionDecision' in output || own?.permissionDecision)
      run.problems.push('permissionDecision belongs to PreToolUse: a Stop hook blocks with { decision: "block", reason: "..." }');
    if (output.decision !== undefined && output.decision !== 'block')
      run.problems.push(`decision ${JSON.stringify(output.decision)} doesn't block a Stop: only "block" does`);
  }
  return { block, reason, fired: run.fired, problems: run.problems };
};

// Which files make up the engine a course carries, and whether a course's copy still matches the
// forge's. Each course has its own copy of engine/; MANIFEST.sha256 (sha256sum format) lists every
// file with its hash, so a local edit is caught in CI and by `forge sync` before it is overwritten.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const MANIFEST = 'MANIFEST.sha256';
// Never copied into a course: installed packages, the engine's own tests (they need the forge's demo
// course), and the manifest itself.
const SKIP = new Set(['node_modules', 'test', MANIFEST, '.DS_Store']);

/** The engine's files, relative to engineDir, sorted. */
export async function engineFiles(engineDir) {
  const out = [];
  const walk = async rel => {
    for (const e of await readdir(join(engineDir, rel), { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path);
      else if (e.isFile()) out.push(path);
    }
  };
  await walk('');
  return out.sort();
}

export async function hashFile(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

/** The manifest text for an engine directory as it is now. */
export async function buildManifest(engineDir) {
  const lines = [];
  for (const path of await engineFiles(engineDir)) lines.push(`${await hashFile(join(engineDir, path))}  ${path}`);
  return lines.join('\n') + '\n';
}

export function parseManifest(text) {
  const entries = new Map();
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!m) throw new Error(`${MANIFEST} line ${i + 1}: expected "<sha256>  <path>"`);
    entries.set(m[2], m[1]);
  }
  return entries;
}

/**
 * Compares an engine directory with its manifest. Returns {version, modified, missing, extra}:
 * files whose hash differs, listed files that are gone, and files the manifest doesn't list.
 */
export async function verifyEngine(engineDir) {
  let manifest;
  try {
    manifest = parseManifest(await readFile(join(engineDir, MANIFEST), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error(`${join(engineDir, MANIFEST)} is missing: this engine copy can't be checked`);
    throw e;
  }
  const files = await engineFiles(engineDir);
  const present = new Set(files);
  const modified = [];
  for (const path of files) if (manifest.has(path) && manifest.get(path) !== (await hashFile(join(engineDir, path)))) modified.push(path);
  const missing = [...manifest.keys()].filter(p => !present.has(p));
  const extra = files.filter(p => !manifest.has(p));
  const version = (await readFile(join(engineDir, 'VERSION'), 'utf8').catch(() => '')).trim() || null;
  return { version, modified, missing, extra };
}

/** The verify-engine report as lines, and the exit code: 0 when the copy matches its manifest. */
export async function verifyReport(engineDir) {
  let result;
  try {
    result = await verifyEngine(engineDir);
  } catch (e) {
    return { code: 1, lines: [e.message] };
  }
  const { version, modified, missing, extra } = result;
  const lines = [];
  for (const [label, list] of [['changed', modified], ['missing', missing], ['not in the manifest', extra]])
    for (const path of list) lines.push(`  ${label}: engine/${path}`);
  if (lines.length) {
    lines.push('', `engine/ (version ${version ?? 'unknown'}) differs from its manifest. The engine is edited in the forge and copied in with forge sync; course-specific code belongs in drills/lib-course.* or course.yaml.`);
    return { code: 1, lines };
  }
  return { code: 0, lines: [`engine/ matches its manifest (version ${version}).`] };
}

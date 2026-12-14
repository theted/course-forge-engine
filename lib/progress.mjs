import { readFile } from 'node:fs/promises';

function list(field = '') {
  const value = field.trim();
  return value === '' || value === '-' ? [] : value.split(/\s+/);
}

export function parseModules(text) {
  const modules = [];
  const drills = new Set();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const invalid = reason => new SyntaxError(`modules.tsv line ${index + 1}: ${reason}`);
    const fields = line.split('\t');
    if (fields.length < 4 || fields.length > 5 || fields.slice(0, 4).some(f => !f.trim())) {
      throw invalid('expected id, title, docs, core drills and optional twins (tab-separated)');
    }
    const [id, title, docs, core, twins] = fields;
    if (!/^\d+$/.test(id) || modules.some(m => m.id === id)) throw invalid('invalid or duplicate module id');
    const module = { id, title, docs: list(docs), core: list(core), twins: list(twins) };
    if (!module.docs.every(doc => /^\d{2}$/.test(doc))) throw invalid('expected two-digit doc prefixes');
    for (const drill of [...module.core, ...module.twins]) {
      if (!/^(?:\d{2}|mock[12])$/.test(drill)) throw invalid(`invalid drill id: ${drill}`);
      if (drills.has(drill)) throw invalid(`duplicate drill: ${drill}`);
      drills.add(drill);
    }
    modules.push(module);
  }
  return modules;
}

export function progressSnapshot(modules, text) {
  const known = new Set(modules.flatMap(m => [...m.core, ...m.twins]));
  const records = {};
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line === '') continue;
    const invalid = reason => new SyntaxError(`progress TSV line ${index + 1}: ${reason}`);
    const fields = line.split('\t');
    if (fields.length !== 3 && fields.length !== 4) throw invalid('expected tab-separated id, status, date and optional environment');
    const [id, status, date, env = 'host'] = fields;
    if (!known.has(id)) throw invalid(`unknown drill id: ${id}`);
    if (status !== 'pass' && status !== 'partial') throw invalid('status must be pass or partial');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date).toJSON()?.slice(0, 10) !== date) {
      throw invalid('expected a valid YYYY-MM-DD date');
    }
    if (!['rhel', 'lab', 'host'].includes(env)) throw invalid('environment must be rhel, lab or host');
    // The CLI's status and date lookups both use the last row for an ID.
    records[id] = { status, date, env };
  }
  const core = modules.flatMap(m => m.core);
  return {
    records,
    done: core.filter(id => records[id]?.status === 'pass').length,
    total: core.length,
    // progress.sh next advances past a partial, but status counts only full passes.
    next: core.find(id => !Object.hasOwn(records, id)) ?? null,
  };
}

// Same ranking as drills/lib.sh: a pass beats a partial, and a RHEL pass beats a lab pass, which beats a host pass.
const STATUS_RANK = { partial: 1, pass: 2 };
const ENV_RANK = { host: 1, lab: 2, rhel: 3 };

/** Best record per drill across several record texts. Malformed lines are kept so progressSnapshot reports them. */
export function mergeRecords(...texts) {
  const best = new Map();
  const malformed = [];
  for (const text of texts) {
    for (const line of text.split(/\r?\n/)) {
      if (line === '') continue;
      const fields = line.split('\t');
      const [id, status, , env = 'host'] = fields;
      const valid = [3, 4].includes(fields.length) && STATUS_RANK[status] && ENV_RANK[env];
      if (!valid) {
        malformed.push(line);
        continue;
      }
      const rank = STATUS_RANK[status] * 10 + ENV_RANK[env];
      if (!best.has(id) || rank > best.get(id).rank) best.set(id, { line, rank });
    }
  }
  return [...malformed, ...[...best.values()].map(record => record.line)].join('\n');
}

export async function readProgress(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

// Tool definitions, JSON Schemas and MCP servers: load a tools file, check an input_schema, test a
// schema against inputs, say why strict tool use or structured outputs would refuse a schema, start
// the learner's MCP server and read its tool results.
//
//   import { loadTools, objectSchema, schemaCases, strictProblems } from 'course-forge-engine/tool-schema';
//   const tools = await loadTools('tools.json', ['get_order'], 'tools.json defines get_order');
//   const schema = await objectSchema('get_order', tools?.get_order);
//   const { accepts, rejects } = schemaCases('get_order', schema);
//   await accepts({ order_id: 'ORD-1' }, 'an order id');
//
// loadTools, objectSchema, schemaCases and startServer print check lines, so they need the checker
// environment (they load course-forge-engine/assert when first called). strictProblems,
// strictRequestProblems, resultText and resultData work anywhere.

const assert = () => import('./assert.mjs');

/**
 * One check, titled `desc`: `file` (in WORK) holds a JSON array of tool definitions with exactly
 * the tools in `names`. Resolves an object name → tool, or undefined after one FAIL line.
 */
export const loadTools = async (file, names, desc = `${file} defines ${names.join(', ')}`) => {
  const { check, fail, readJson } = await assert();
  return check(desc, async () => {
    const value = await readJson(file);
    if (!Array.isArray(value)) throw fail(`${file} must hold an array of tool definitions: [ { "name": ..., "description": ..., "input_schema": ... } ]`);
    const found = value.map(t => t?.name);
    const missing = names.filter(n => !found.includes(n));
    const extra = found.filter(n => !names.includes(n));
    const dupes = found.filter((n, i) => found.indexOf(n) !== i);
    if (missing.length || extra.length || dupes.length)
      throw fail([missing.length && `missing: ${missing.join(', ')}`, extra.length && `not asked for: ${extra.join(', ')}`, dupes.length && `twice: ${dupes.join(', ')}`].filter(Boolean).join('; '));
    return Object.fromEntries(value.map(t => [t.name, t]));
  });
};

/**
 * One check, titled "<name>: input_schema is a valid JSON Schema for an object": the tool's
 * input_schema is a valid JSON Schema whose top-level type is "object". Resolves the schema or
 * undefined.
 */
export const objectSchema = async (name, tool) => {
  const { assertSchema, check, fail } = await assert();
  return check(`${name}: input_schema is a valid JSON Schema for an object`, () => {
    const s = tool?.input_schema;
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail('add an input_schema object');
    assertSchema(s, 'input_schema');
    if (s.type !== 'object') throw fail('the top-level "type" must be "object": tool inputs are always objects');
    return s;
  });
};

/** An input as a check title shows it: JSON with the quotes around plain keys left out ({order_id:"ORD-1"}). */
export const showInput = input => JSON.stringify(input).replace(/"([a-z_]+)":/g, '$1:');

/**
 * Checks against one schema, labelled `label`: accepts(input, why, shown?) passes when the schema
 * accepts the input, rejects(input, why, shown?) when it refuses it. The check title is
 * "<label> accepts <input> (<why>)"; `shown` replaces the input's JSON when it is long. A missing
 * schema fails every case ("no usable schema to test"). Validation is JSON Schema 2020-12 with
 * formats (assert's schemaErrors).
 */
export const schemaCases = (label, schema) => {
  const run = async (verb, input, why, shown, test) => {
    const { check, fail, schemaErrors } = await assert();
    return check(`${label} ${verb} ${shown} (${why})`, () => {
      if (!schema) throw fail('no usable schema to test');
      test(schemaErrors(schema, input), fail);
    });
  };
  return {
    accepts: (input, why, shown = showInput(input)) => run('accepts', input, why, shown, (errors, fail) => { if (errors) throw fail(`rejected: ${errors}`); }),
    rejects: (input, why, shown = showInput(input)) => run('rejects', input, why, shown, (errors, fail) => { if (!errors) throw fail('accepted, but it should not be'); }),
  };
};

// ── Strict tool use and structured outputs ──────────────────────────────────────────────────────
// Both accept a subset of JSON Schema; anything else is a 400. From
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules and, for
// Claude 5.5 and earlier, .../structured-outputs/earlier-models#complexity-limits, checked 2026-12-27.

/** Keywords strict schemas can't use: numerical constraints, array constraints beyond minItems 0 or 1, oneOf, not, and the conditional and object-shape keywords outside the supported list. minLength and maxLength aren't here: the API accepts them, but doesn't enforce them. */
export const STRICT_UNSUPPORTED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'oneOf', 'not', 'if', 'then', 'else', 'maxItems', 'uniqueItems', 'contains', 'minContains', 'maxContains', 'patternProperties', 'propertyNames',
  'dependentRequired', 'dependentSchemas', 'minProperties', 'maxProperties', 'unevaluatedProperties', 'unevaluatedItems'];
/** The string formats strict schemas support. */
export const STRICT_FORMATS = ['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid'];
/** Per-request limits on Claude 5.5 and earlier, across every strict tool schema and the output_config.format schema. */
export const STRICT_LIMITS = { strictTools: 20, optional: 24, unions: 16 };
/** The one explicit limit on models later than Claude 5.5 (the API can still refuse a schema as too complex). */
export const STRICT_LIMITS_LATER = { strictTools: 256 };

/** Whether a model ID names a version above 5.5. No ID, or one without a version, counts as earlier. */
const laterModel = model => {
  const m = /claude-[a-z]+-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(String(model ?? ''));
  return !!m && (Number(m[1]) > 5 || (Number(m[1]) === 5 && Number(m[2] ?? 0) > 5));
};
const ANNOTATIONS = new Set(['anyOf', 'title', 'description', 'default', 'examples', '$comment', '$defs', 'definitions', '$schema', '$id', 'deprecated', 'readOnly', 'writeOnly']);

/** Regex features strict `pattern`s can't use (backreferences, lookaround, word boundaries), or null. */
const patternProblem = pattern => {
  const s = String(pattern);
  if (/\\[1-9]|\\k</.test(s)) return 'backreferences';
  if (/\(\?<?[=!]/.test(s)) return 'lookahead or lookbehind';
  if (/(^|[^\\])\\[bB]/.test(s)) return 'word boundaries (\\b, \\B)';
  return null;
};

/**
 * Why a schema would be refused with strict: true (or as an output_config.format schema), as a list
 * of "where: what" strings (empty if none), plus the counts the per-request limits apply to:
 * optional parameters (properties not in `required`) and union-typed parameters (anyOf or a type
 * array). `at` labels the root in the messages (default 'schema'; 'input_schema' for a tool).
 * Returns { problems, optional, unions }.
 */
export const strictProblems = (schema, at = 'schema') => {
  const problems = [];
  let optional = 0;
  let unions = 0;
  const defs = { ...(schema?.$defs ?? {}), ...(schema?.definitions ?? {}) };
  const refTarget = ref => {
    const m = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref);
    return m ? m[1].replace(/~1/g, '/').replace(/~0/g, '~') : ref === '#' ? '#' : null;
  };
  // Recursive schemas: a $ref cycle through $defs, or a $ref to the root.
  const refsIn = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { node.forEach(n => refsIn(n, out)); return out; }
    if (typeof node.$ref === 'string') out.push(node.$ref);
    for (const [k, v] of Object.entries(node)) if (k !== '$defs' && k !== 'definitions') refsIn(v, out);
    return out;
  };
  const recursive = new Set();
  const visit = (name, path) => {
    if (path.includes(name)) { recursive.add(name); return; }
    for (const ref of refsIn(name === '#' ? schema : defs[name])) {
      const target = refTarget(ref);
      if (target === '#') recursive.add('#');
      else if (target && defs[target] !== undefined) visit(target, [...path, name]);
    }
  };
  visit('#', []);
  for (const name of Object.keys(defs)) visit(name, []);

  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`));
    for (const key of STRICT_UNSUPPORTED) if (key in node) problems.push(`${where}: "${key}" is not supported`);
    if (node.minItems !== undefined && node.minItems > 1) problems.push(`${where}: minItems ${node.minItems} (only 0 or 1)`);
    if (node.format !== undefined && !STRICT_FORMATS.includes(node.format)) problems.push(`${where}: format "${node.format}" is not supported (${STRICT_FORMATS.join(', ')})`);
    for (const key of ['enum', 'const']) {
      const values = key === 'enum' ? (Array.isArray(node.enum) ? node.enum : []) : 'const' in node ? [node.const] : [];
      if (values.some(v => v !== null && typeof v === 'object')) problems.push(`${where}: ${key} may hold only strings, numbers, booleans or null`);
    }
    if (typeof node.$ref === 'string') {
      const target = refTarget(node.$ref);
      if (!node.$ref.startsWith('#')) problems.push(`${where}: external $ref "${node.$ref}" is not supported`);
      else if (target === '#' || recursive.has(target)) problems.push(`${where}: $ref "${node.$ref}" makes the schema recursive, which is not supported`);
    }
    if (typeof node.pattern === 'string') {
      const why = patternProblem(node.pattern);
      if (why) problems.push(`${where}: pattern uses ${why}, which is not supported`);
    }
    const isObject = node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object')) || node.properties;
    if (isObject && node.additionalProperties !== false) problems.push(`${where}: an object needs "additionalProperties": false`);
    if (node.anyOf) {
      const beside = Object.keys(node).filter(k => !ANNOTATIONS.has(k));
      if (beside.length) problems.push(`${where}: anyOf can't sit beside ${beside.join(', ')} (only annotations such as title and description)`);
    }
    if (Array.isArray(node.allOf)) {
      if (node.allOf.length >= 2 && node.allOf.some(s => s && typeof s === 'object' && ('$ref' in s || 'anyOf' in s || 'allOf' in s)))
        problems.push(`${where}: allOf with two or more schemas can't include one that holds $ref, anyOf or allOf`);
      const types = new Set(node.allOf.map(s => s?.type).filter(t => t !== undefined).map(t => JSON.stringify(t)));
      if (types.size > 1) problems.push(`${where}: allOf schemas conflict (different types)`);
    }
    if (node.properties) {
      const required = new Set(node.required ?? []);
      for (const [name, child] of Object.entries(node.properties)) {
        if (!required.has(name)) optional++;
        if (Array.isArray(child?.type) || child?.anyOf) unions++;
        walk(child, `${where}.${name}`);
      }
    }
    for (const key of ['items', 'prefixItems', 'anyOf', 'allOf', '$defs', 'definitions'])
      if (node[key]) key === '$defs' || key === 'definitions' ? Object.entries(node[key]).forEach(([k, v]) => walk(v, `${where}.${key}.${k}`)) : walk(node[key], `${where}.${key}`);
  };
  walk(schema, at);
  return { problems, optional, unions };
};

/**
 * strictProblems() for a whole Messages API request: every tool with strict: true and the
 * output_config.format schema, plus the per-request limits for request.model. Claude 5.5 and
 * earlier, or no model: STRICT_LIMITS (20 strict tools, 24 optional parameters and 16 union-typed
 * parameters in total). Later models: STRICT_LIMITS_LATER (256 strict tools). Returns { problems,
 * strictTools, optional, unions }.
 */
export const strictRequestProblems = request => {
  const problems = [];
  let optional = 0, unions = 0;
  const strictTools = (request?.tools ?? []).filter(t => t?.strict === true);
  const add = (schema, at) => {
    const r = strictProblems(schema, at);
    problems.push(...r.problems);
    optional += r.optional;
    unions += r.unions;
  };
  for (const t of strictTools) add(t.input_schema, `tools[${t.name}].input_schema`);
  const format = request?.output_config?.format;
  if (format?.schema) add(format.schema, 'output_config.format.schema');
  const limits = laterModel(request?.model) ? STRICT_LIMITS_LATER : STRICT_LIMITS;
  if (strictTools.length > limits.strictTools) problems.push(`request: ${strictTools.length} strict tools (at most ${limits.strictTools})`);
  if (optional > limits.optional) problems.push(`request: ${optional} optional parameters across the strict schemas (at most ${limits.optional})`);
  if (unions > limits.unions) problems.push(`request: ${unions} union-typed parameters across the strict schemas (at most ${limits.unions})`);
  return { problems, strictTools: strictTools.length, optional, unions };
};

// ── MCP servers ─────────────────────────────────────────────────────────────────────────────────

/**
 * Starts work/NN/<base>.mjs (or .ts, .js) as an MCP stdio server through assert's mcpStdio and
 * resolves the client ({ initialize, listTools, callTool, request, noise, stderr, close }), or null
 * after one SKIP line (the course's packages aren't installed: @modelcontextprotocol/sdk) or FAIL
 * line (no server file).
 */
export const startServer = async (base = 'server', { timeout = 10_000 } = {}) => {
  const { check, course, exists, fail, mcpStdio, skip } = await assert();
  const { access } = await import('node:fs/promises');
  const sdk = await access(course('node_modules/@modelcontextprotocol/sdk/package.json')).then(() => true, () => false);
  if (!sdk) {
    skip('the MCP server drills need the course\'s packages: run npm ci in the course folder');
    return null;
  }
  const names = ['.mjs', '.ts', '.js'].map(ext => base + ext);
  const file = (await Promise.all(names.map(async f => ((await exists(f)) ? f : null)))).find(Boolean);
  if (!file) {
    await check(`${base}.mjs exists`, () => { throw fail(`write work/${process.env.DRILL ?? 'NN'}/${base}.mjs: bin/course setup puts a start file there`); });
    return null;
  }
  return mcpStdio(process.execPath, [file], { timeout });
};

/** The text of an MCP tool result's content blocks, joined with newlines. */
export const resultText = result => (result?.content ?? []).filter(b => b?.type === 'text').map(b => b.text).join('\n');

/** An MCP tool result's data: structuredContent, or its text parsed as JSON. Undefined if neither. */
export const resultData = result => {
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  try {
    return JSON.parse(resultText(result));
  } catch {
    return undefined;
  }
};

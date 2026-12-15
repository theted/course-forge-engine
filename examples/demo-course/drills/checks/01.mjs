// Drill 01: grades work/01/tools.json by what the schema accepts and rejects, not by how it is written.
import { assertSchema, check, fail, readJson, schemaErrors } from 'course-forge-engine/assert';

const tools = await check('tools.json is a JSON array', async () => {
  const value = await readJson('tools.json');
  if (!Array.isArray(value)) throw fail('the file must hold an array of tool definitions: [ { ... } ]');
  return value;
});
if (!tools) process.exit(0);

const tool = await check('exactly one tool, named get_forecast', () => {
  if (tools.length !== 1) throw fail(`found ${tools.length} tools`);
  if (tools[0]?.name !== 'get_forecast') throw fail(`the tool is named ${JSON.stringify(tools[0]?.name)}`);
  return tools[0];
});

await check('the description says when to use it ("Use") and when not to ("Do not")', () => {
  const d = String(tool?.description ?? '');
  if (!d.includes('Use') || !d.includes('Do not')) throw fail('a model picks tools by their description: say when to use this one, and when not to');
});

const schema = await check('input_schema is a valid JSON Schema for an object', () => {
  const s = tool?.input_schema;
  if (!s || typeof s !== 'object') throw fail('add an input_schema object');
  assertSchema(s, 'input_schema');
  if (s.type !== 'object') throw fail('the top-level type must be "object"');
  return s;
});
if (!schema) process.exit(0);

// Each case: the input, whether a strict schema accepts it, and the requirement it proves.
const accepts = (input, why) => check(`accepts ${JSON.stringify(input)} (${why})`, () => {
  const errors = schemaErrors(schema, input);
  if (errors) throw fail(`rejected: ${errors}`);
});
const rejects = (input, why) => check(`rejects ${JSON.stringify(input)} (${why})`, () => {
  if (!schemaErrors(schema, input)) throw fail('accepted, but it should not be');
});

await accepts({ city: 'Oslo', days: 3 }, 'city and days are enough');
await accepts({ city: 'Oslo', days: 7, units: 'imperial' }, 'units is optional');
await rejects({ days: 3 }, 'city is required');
await rejects({ city: '', days: 3 }, 'city is not empty');
await rejects({ city: 'Oslo' }, 'days is required');
await rejects({ city: 'Oslo', days: 2.5 }, 'days between 1 and 7, whole');
await rejects({ city: 'Oslo', days: 8 }, 'days between 1 and 7, whole');
await rejects({ city: 'Oslo', days: 0 }, 'days between 1 and 7, whole');
await rejects({ city: 'Oslo', days: 2, units: 'kelvin' }, 'units is metric or imperial');
await rejects({ city: 'Oslo', days: 2, country: 'NO' }, 'rejects unknown properties');

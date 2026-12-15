// Drill 03 (twin of 01): the conversion tool's schema, graded by sample inputs.
import { assertSchema, check, fail, readJson, schemaErrors } from 'course-forge-engine/assert';

const schema = await check('tools.json holds one tool, convert_currency, with a valid object schema', async () => {
  const tools = await readJson('tools.json');
  const tool = Array.isArray(tools) && tools.length === 1 ? tools[0] : null;
  if (tool?.name !== 'convert_currency') throw fail('expected [ { "name": "convert_currency", ... } ]');
  assertSchema(tool.input_schema ?? null, 'input_schema');
  return tool.input_schema;
});
if (!schema) process.exit(0);
const verdict = (input, accept, why) => check(`${accept ? 'accepts' : 'rejects'} ${JSON.stringify(input)} (${why})`, () => {
  const errors = schemaErrors(schema, input);
  if (accept && errors) throw fail(`rejected: ${errors}`);
  if (!accept && !errors) throw fail('accepted, but it should not be');
});
await verdict({ amount: 12.5, from: 'EUR', to: 'SEK' }, true, 'a valid conversion');
await verdict({ amount: 0, from: 'EUR', to: 'SEK' }, false, 'amount greater than 0');
await verdict({ amount: 5, from: 'eur', to: 'SEK' }, false, 'three capital letters');
await verdict({ amount: 5, from: 'EURO', to: 'SEK' }, false, 'three capital letters');
await verdict({ amount: 5, from: 'EUR' }, false, 'to is required');
await verdict({ amount: 5, from: 'EUR', to: 'SEK', rate: 11 }, false, 'rejects unknown properties');

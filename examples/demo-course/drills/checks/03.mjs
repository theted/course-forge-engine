// Drill 03 (twin of 01): the conversion tool's schema, graded by sample inputs with schemaCases.
import { loadTools, objectSchema, schemaCases } from 'course-forge-engine/tool-schema';

const tools = await loadTools('tools.json', ['convert_currency'], 'tools.json holds one tool, convert_currency');
const schema = tools && (await objectSchema('convert_currency', tools.convert_currency));
if (!schema) process.exit(0);
const { accepts, rejects } = schemaCases('convert_currency', schema);
await accepts({ amount: 12.5, from: 'EUR', to: 'SEK' }, 'a valid conversion');
await rejects({ amount: 0, from: 'EUR', to: 'SEK' }, 'amount greater than 0');
await rejects({ amount: 5, from: 'eur', to: 'SEK' }, 'three capital letters');
await rejects({ amount: 5, from: 'EURO', to: 'SEK' }, 'three capital letters');
await rejects({ amount: 5, from: 'EUR' }, 'to is required');
await rejects({ amount: 5, from: 'EUR', to: 'SEK', rate: 11 }, 'rejects unknown properties');

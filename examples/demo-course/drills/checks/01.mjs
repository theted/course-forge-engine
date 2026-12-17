// Drill 01: grades work/01/tools.json by what the schema accepts and rejects, not by how it is written.
// It uses the engine's tool-schema helpers: loadTools, objectSchema and schemaCases each print check lines.
import { check, fail } from 'course-forge-engine/assert';
import { loadTools, objectSchema, schemaCases } from 'course-forge-engine/tool-schema';
import { show } from 'course-forge-engine/util';

const tools = await loadTools('tools.json', ['get_forecast'], 'tools.json holds exactly one tool, named get_forecast');
if (!tools) process.exit(0);
const tool = tools.get_forecast;

await check('the description says when to use it ("Use") and when not to ("Do not")', () => {
  const d = String(tool?.description ?? '');
  if (!d.includes('Use') || !d.includes('Do not'))
    throw fail(`the description is ${show(d, 80)}. A model picks tools by their description: say when to use this one, and when not to`);
});

const schema = await objectSchema('get_forecast', tool);
if (!schema) process.exit(0);

// Each case: the input, whether the schema accepts it, and the requirement it proves.
const { accepts, rejects } = schemaCases('get_forecast', schema);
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

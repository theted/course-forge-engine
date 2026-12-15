---
kind: artifact
minutes: 15
tasks: ["1.1", "1.2"]
---
# Drill 01: Define a forecast tool

**Objective:** Write a tool definition a model can use correctly. **Target time:** 15 min

Run `bin/course setup 01` once. It puts a starting `tools.json` in `work/01/`. Replace its contents with a JSON array that holds one tool definition.

Requirements for `work/01/tools.json`:
1. A JSON array with exactly one tool, named `get_forecast`.
2. Its `description` says when to use the tool and when not to: it contains the words `Use` and `Do not`.
3. Its `input_schema` is a valid JSON Schema for an object.
4. `city` is required: a non-empty string.
5. `days` is required: a whole number from 1 to 7.
6. `units` is optional: either `metric` or `imperial`, nothing else.
7. The schema rejects any other property.

Check: `bin/course check 01`

The checker doesn't read your schema's wording. It sends sample inputs through it and expects each one to be accepted or rejected, the way a strict tool runner would.

<details><summary>Hints</summary>

- An object schema lists its fields under `properties` and the mandatory ones under `required`.
- Ranges on numbers: `minimum` and `maximum`. A closed set of strings: `enum`.
- `"additionalProperties": false` is what makes a schema reject fields you didn't name.
</details>

For a second attempt on another tool, try the twin, [03: Define a conversion tool](03-twin-schema.md).

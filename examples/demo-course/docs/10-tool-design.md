---
tasks: ["1.1", "1.2"]
---
# 10: Tool definitions

A model chooses a tool by reading its **name and description**, and fills in its arguments from the **input schema**. Both are part of your prompt.

## Descriptions say when, and when not

Write the description for the model, not for a human skimming a list. Say what the tool does, when to use it, and when **not** to use it:

```json
{ "name": "get_forecast", "description": "Get the forecast for a city for 1-7 days. Use it for future weather. Do not use it for current conditions." }
```

**Predict before you read on:** two tools, `search_orders` and `get_order`, both say "Looks up orders". Which one does the model call for "where is order 1042?"

## Strict input schemas

A strict schema turns a vague request into a precise one, and rejects bad input before your code runs:

| Keyword | Effect |
|---|---|
| `required` | the field must be there |
| `minimum`, `maximum` | numeric range |
| `enum` | a closed set of values |
| `additionalProperties: false` | no fields you didn't name |

Practise it in [drill 01](../drills/01-tool-schema.md).

<!-- extra -->
## Where JSON Schema comes from

JSON Schema began as an IETF draft in 2009. Tool inputs use the 2020-12 dialect.

---
kind: artifact
minutes: 10
tasks: ["1.2"]
---
# Drill 03: Define a conversion tool

**Objective:** A second attempt at a strict input schema, a few days after drill 01. **Target time:** 10 min

Write `work/03/tools.json`: a JSON array with one tool, `convert_currency`, whose `input_schema`:
1. requires `amount`, a number greater than 0;
2. requires `from` and `to`, each exactly three capital letters (like `EUR`);
3. rejects any other property.

Check: `bin/course check 03`. Try it without opening drill 01.

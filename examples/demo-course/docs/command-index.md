# Command index

One entry per task: what to type, where to look it up, and the trap.

## Tool design

### Validate a tool schema against sample input
- Scope: exam
- Keywords: schema, validate, json, tool, input
- Help: bin/course check 01
- Remember: send inputs through the schema; don't eyeball it
- Gotcha: without additionalProperties false, unknown fields slip through

```bash
bin/course check 01
```

## Shell

### Send a usage message to stderr
- Scope: exam
- Keywords: stderr, usage, error, exit code, redirect
- Man: bash(1)
- Remember: >&2 moves stdout onto stderr
- Gotcha: a usage line on stdout looks like real output to the caller

```bash
echo "usage: greet.sh NAME" >&2; exit 2
```

<!-- extra -->
### Upper-case text
- Scope: extra
- Keywords: uppercase, capitals, tr, shout
- Man: tr(1)

```bash
printf '%s' "$line" | tr '[:lower:]' '[:upper:]'
```

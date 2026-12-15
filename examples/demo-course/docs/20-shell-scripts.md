---
tasks: ["2.1"]
---
# 20: Scripts that fail well

A script that is used wrong should say so on **stderr** and exit with a non-zero code, so the caller can tell.

```bash
usage() { echo "usage: greet.sh [--shout] NAME" >&2; exit 2; }
[ $# -eq 1 ] || usage
```

Exit code 2 is the convention for "wrong usage". Practise it in [drill 02](../drills/02-greet-script.md).

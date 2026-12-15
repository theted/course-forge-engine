---
kind: artifact
minutes: 10
tasks: ["2.1"]
---
# Drill 02: Write a script that checks its arguments

**Objective:** Write a shell script that fails clearly when it's used wrong. **Target time:** 10 min

Write `work/02/greet.sh`:
1. It is executable.
2. `./greet.sh Ada` prints exactly `Hello, Ada!` and exits 0.
3. `./greet.sh --shout Ada` prints `HELLO, ADA!`.
4. Run without a name, it prints a usage line on **stderr**, prints nothing on stdout, and exits 2.

Check: `bin/course check 02`

<details><summary>Hints</summary>

- `$#` is the number of arguments. `>&2` sends a line to stderr.
- `tr '[:lower:]' '[:upper:]'` upper-cases text.
</details>

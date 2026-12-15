# shellcheck shell=bash
# Drill 02: grades work/02/greet.sh by running it. Sourced by the harness after the engine's lib/check.sh.
script="$WORK/greet.sh"

if [ ! -f "$script" ]; then
  bad "greet.sh exists in work/02/"
  hint "Write the script at $script"
  exit 0
fi
check "greet.sh is executable" test -x "$script"

out="$(bash "$script" Ada 2>/dev/null)"; code=$?
check "greet.sh Ada prints 'Hello, Ada!' (got '$out')" eq "$out" "Hello, Ada!"
check "greet.sh Ada exits 0 (got $code)" eq "$code" 0

shout="$(bash "$script" --shout Ada 2>/dev/null)"
check "greet.sh --shout Ada prints 'HELLO, ADA!' (got '$shout')" eq "$shout" "HELLO, ADA!"

stdout="$(bash "$script" 2>/dev/null)"; code=$?
stderr="$(bash "$script" 2>&1 >/dev/null)"
check "without a name, it exits 2 (got $code)" eq "$code" 2
check "without a name, the usage goes to stderr" test -n "$stderr"
check "without a name, nothing goes to stdout (got '$stdout')" test -z "$stdout"

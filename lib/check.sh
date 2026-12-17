# shellcheck shell=bash
# Helpers for bash checkers (drills/checks/NN.sh). Generalised from the EX188 course's drills/lib.sh.
#
# A checker prints one line per requirement: PASS, FAIL or SKIP, then a description. The harness
# (bin/course check NN) counts those lines, prints the Result line and records progress, so a
# checker never writes the record itself. Check the END STATE, never the commands the learner typed.
#
# The harness sets:
#   COURSE_ROOT  the course repository     WORK   the learner's workspace for this drill
#   COURSE_LIB   this directory            DRILL  the drill id, e.g. 03
#   COURSE_LAB   the lab's environment, for a host drill of a course with a lab run on this machine
# Course-specific helpers belong in drills/lib-course.sh, never here (this file is the engine's).

: "${COURSE_ROOT:?run checkers through bin/course check}"
: "${WORK:?run checkers through bin/course check}"

# Colour only when the harness says the learner's terminal shows it.
if [ "${COURSE_COLOR:-}" = 1 ]; then _c() { printf '\033[%sm%s\033[0m' "$1" "$2"; }; else _c() { printf '%s' "$2"; }; fi
ok()   { printf '  %s %s\n' "$(_c 32 PASS)" "$1"; }
bad()  { printf '  %s %s\n' "$(_c 31 FAIL)" "$1"; }
skip() { printf '  %s %s\n' "$(_c 33 SKIP)" "$1"; }
# Free text for the learner: how to fix what failed. Indented so it reads as part of the check above.
hint() { printf '         %s\n' "$@"; }

# check <description> <command...>: PASS if the command succeeds. CHECK_DEBUG=1 shows a failure's output.
check() {
  local desc="$1" out; shift
  if out="$("$@" 2>&1)"; then ok "$desc"; return 0; fi
  bad "$desc"
  if [ -n "${CHECK_DEBUG:-}" ] && [ -n "$out" ]; then printf '%s\n' "$out" | tail -5 | sed 's/^/         | /'; fi
  return 1
}

eq()       { [ "$1" = "$2" ]; }
contains() { grep -q -- "$2" <<<"$1"; }
matches()  { grep -qE -- "$2" <<<"$1"; }
http_has() { curl -fsS --max-time 5 "$1" 2>/dev/null | grep -q "$2"; }
file_has() { [ -f "$1" ] && grep -q -- "$2" "$1"; }

# Retry a command for up to N seconds (services take a moment to start).
eventually() { local secs="$1"; shift; local _; for _ in $(seq 1 "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }

is_linux() { [ "$(uname -s)" = Linux ]; }

# When the course has a lab and this host drill runs on this machine anyway (COURSE_LOCAL=1), the
# harness sets COURSE_LAB to the lab's environment, and a SKIP for something this machine lacks says
# how to run the check in the lab instead.
_lab_hint() {
  [ -n "${COURSE_LAB:-}" ] || return 0
  printf '. Run bin/course check %s without COURSE_LOCAL=1, so it runs in the %s' "${1:-${DRILL:-NN}}" "$COURSE_LAB"
}

# Use at the top of a checker: `requires_cmd jq || exit 0`. A SKIP never counts as a pass.
requires_cmd() {
  command -v "$1" >/dev/null 2>&1 && return 0
  skip "needs '$1' on this host${2:+ ($2)}$(_lab_hint)"
  return 1
}

# `requires_linux || return` (an optional drill id goes into the lab hint; default $DRILL).
requires_linux() {
  is_linux && return 0
  skip "needs Linux$(_lab_hint "${1:-}")"
  return 1
}

requires_systemd() {
  requires_linux "${1:-}" || return 1
  systemctl --user is-system-running >/dev/null 2>&1 && return 0
  [ "$(systemctl --user is-system-running 2>/dev/null)" = degraded ] && return 0
  skip "needs a systemd user session$(_lab_hint "${1:-}")"
  return 1
}

# Runs a command as root with cached sudo credentials. It never asks for a password.
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }

# Course helpers, if the course has any.
if [ -f "$COURSE_ROOT/drills/lib-course.sh" ]; then
  # shellcheck disable=SC1091
  . "$COURSE_ROOT/drills/lib-course.sh"
fi

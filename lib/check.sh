# shellcheck shell=bash
# Shared helpers for drills/check.sh and drills/checks/*.sh.

DRILL_HOME="${DRILL_HOME:-$HOME/ex188-drills}"
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
PASS=0
FAIL=0
SKIPPED=0

ok()    { printf '  \033[32mPASS\033[0m %s\n' "$1"; PASS=$((PASS + 1)); }
bad()   { printf '  \033[31mFAIL\033[0m %s\n' "$1"; FAIL=$((FAIL + 1)); }
skip()  { printf '  \033[33mSKIP\033[0m %s\n' "$1"; SKIPPED=$((SKIPPED + 1)); }
# CHECK_DEBUG=1 ./drills/check.sh NN shows what a failing check printed.
check() {
  local desc="$1" out; shift
  if out="$("$@" 2>&1)"; then ok "$desc"; return; fi
  bad "$desc"
  if [ -n "${CHECK_DEBUG:-}" ] && [ -n "$out" ]; then printf '%s\n' "$out" | tail -5 | sed 's/^/         | /'; fi
}

img_fmt()  { podman image inspect "$1" --format "$2" 2>/dev/null; }
ctr_fmt()  { podman container inspect "$1" --format "$2" 2>/dev/null; }
running()  { [ "$(ctr_fmt "$1" '{{.State.Running}}')" = "true" ]; }
http_has() { curl -fsS --max-time 5 "$1" 2>/dev/null | grep -q "$2"; }
eq()       { [ "$1" = "$2" ]; }
contains() { grep -q -- "$2" <<<"$1"; }

# env_secret_masked <json .Config.Env> <VAR> <secret name>: VAR comes from a podman secret.
# Podman 5 lists the masked entry under the secret's name, NAME=*******; other versions may
# use VAR=*******. Either way VAR must not show its real value.
env_secret_masked() {
  grep -qE "\"($2|$3)=\\*{7}\"" <<<"$1" && ! grep -qE "\"$2=[^*\"]" <<<"$1"
}

# Rebuilds an image from the learner's Containerfile before its checks run, so a stale image can't pass.
build_image() {   # build_image <tag> <context dir> [podman build options...]
  local tag="$1" ctx="$2" log
  shift 2
  if [ ! -f "$ctx/Containerfile" ]; then
    bad "no Containerfile in $ctx: write it from the drill sheet, then check again"
    return 1
  fi
  log="$(mktemp)"
  if podman build --pull=missing -q -t "$tag" "$@" "$ctx" >"$log" 2>&1; then
    rm -f "$log"
    ok "rebuilt $tag from $ctx/Containerfile"
    return 0
  fi
  bad "build of $tag failed, so its checks were not run"
  tail -n 8 "$log" | sed 's/^/         | /'
  rm -f "$log"
  return 1
}

# Progress log: one line per drill you have passed (id, status, date). Never downgraded, so a
# later reset or a re-check on another host doesn't lose it. EX188_PROGRESS=/dev/null disables it.
PROGRESS_FILE="${EX188_PROGRESS:-$HOME/.ex188-progress}"

progress_status() { awk -F'\t' -v id="$1" '$1 == id { s = $2 } END { print s }' "$PROGRESS_FILE" 2>/dev/null; }

# Where a result was obtained: rhel (the exam's OS), lab (the course container) or host (anything else).
run_env() {
  if [ -e /run/.containerenv ]; then echo lab
  elif is_rhel; then echo rhel
  else echo host; fi
}

# Ranks a record: a pass beats a partial, and a RHEL pass beats a lab pass, which beats a host pass.
# Records written before the environment column count as host.
progress_score() {   # progress_score <pass|partial> <rhel|lab|host>
  local s=1 e=1
  [ "$1" = pass ] && s=2
  case "$2" in rhel) e=3 ;; lab) e=2 ;; esac
  echo $((s * 10 + e))
}

record_progress() {   # record_progress <id> <pass|partial>
  local id="$1" status="$2" env prev_status prev_env
  [ "$PROGRESS_FILE" = /dev/null ] && return 0
  env="$(run_env)"
  read -r prev_status prev_env <<<"$(awk -F'\t' -v id="$id" \
    '$1 == id { s = $2; e = ($4 == "" ? "host" : $4) } END { if (s != "") print s, e }' "$PROGRESS_FILE" 2>/dev/null)"
  if [ -n "${prev_status:-}" ] && [ "$(progress_score "$prev_status" "$prev_env")" -ge "$(progress_score "$status" "$env")" ]; then
    return 0
  fi
  { awk -F'\t' -v id="$id" '$1 != id' "$PROGRESS_FILE" 2>/dev/null
    printf '%s\t%s\t%s\t%s\n' "$id" "$status" "$(date +%Y-%m-%d)" "$env"; } > "$PROGRESS_FILE.tmp" && mv "$PROGRESS_FILE.tmp" "$PROGRESS_FILE"
}

# Retry a command for up to N seconds (services take a moment to start).
eventually() { local secs="$1"; shift; local _; for _ in $(seq 1 "$secs"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; "$@"; }

is_linux() { [ "$(uname -s)" = Linux ]; }
is_rhel()  { [ -r /etc/os-release ] && grep -qE '^ID="?rhel"?$' /etc/os-release; }

# Use at the top of a check function: `requires_linux || return`.
requires_linux() {
  is_linux && return 0
  skip "needs Linux. Run ./drills/check.sh ${1:-NN} without EX188_LOCAL=1, so it runs in the lab"
  return 1
}

requires_systemd() {
  requires_linux "${1:-NN}" || return 1
  systemctl --user is-system-running >/dev/null 2>&1 && return 0
  # "degraded" still means the user manager is up.
  [ "$(systemctl --user is-system-running 2>/dev/null)" = degraded ] && return 0
  skip "needs a systemd user session (the RHEL VM or the lab: ./ci/lab.sh shell)"
  return 1
}

requires_firewalld() {
  requires_linux "${1:-NN}" || return 1
  if ! command -v firewall-cmd >/dev/null 2>&1; then
    skip "needs firewalld (RHEL VM or ./ci/lab.sh shell). The podman machine has none."
    return 1
  fi
  fw --state >/dev/null 2>&1 && return 0
  # Regular users may not query firewalld (polkit). Use cached sudo credentials.
  skip "firewalld needs root to query: run 'sudo -v' first, then the check again"
  return 1
}

requires_selinux() {
  [ "$(getenforce 2>/dev/null)" = Enforcing ] && return 0
  skip "needs SELinux in enforcing mode (only the RHEL VM)"
  return 1
}

# firewall-cmd needs root for most queries; the exam gives you sudo.
fw() { if [ "$(id -u)" = 0 ]; then firewall-cmd "$@"; else sudo -n firewall-cmd "$@"; fi; }

# Runs a command as root with cached sudo credentials. It never asks for a password.
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }

requires_rootful_podman() {
  requires_linux "${1:-NN}" || return 1
  if ! as_root true 2>/dev/null; then
    skip "the rootful part needs root: run 'sudo -v' first, then the check again"
    return 1
  fi
  as_root podman info >/dev/null 2>&1 && return 0
  skip "rootful podman doesn't work on this host ('sudo podman info' fails): do the rootful part on the RHEL VM"
  return 1
}

requires_cmd() {
  command -v "$1" >/dev/null 2>&1 && return 0
  skip "needs '$1' on this host"
  return 1
}

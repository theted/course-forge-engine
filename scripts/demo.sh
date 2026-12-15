#!/usr/bin/env bash
# The demo course (examples/demo-course) against this checkout of the engine.
#   scripts/demo.sh check   audit and selftest it, as its own Git repo in a temp folder
#   scripts/demo.sh study   serve its study app from here, to see engine changes (styling, say) live
set -euo pipefail
engine="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
demo="$engine/examples/demo-course"
link() { mkdir -p "$1/node_modules" && ln -sfn "$engine" "$1/node_modules/course-forge-engine"; }
case "${1:-check}" in
  check)
    # The audit reads the course's own Git index, so the demo runs as its own repo.
    tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
    cp -r "$demo/." "$tmp/"; rm -rf "$tmp/node_modules" "$tmp/work"
    link "$tmp"
    cd "$tmp" && git init -q && git add -A
    bin/course audit && bin/course selftest ;;
  study)
    link "$demo"
    cd "$demo" && exec bin/course study "${@:2}" ;;
  *) echo "usage: scripts/demo.sh check|study [--port N]" >&2; exit 2 ;;
esac

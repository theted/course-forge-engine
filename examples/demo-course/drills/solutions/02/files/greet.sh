#!/usr/bin/env bash
# Drill 02 reference: greet someone, loudly with --shout. Wrong use prints the usage on stderr, exit 2.
set -euo pipefail

usage() { echo "usage: greet.sh [--shout] NAME" >&2; exit 2; }

shout=0
if [ "${1:-}" = --shout ]; then shout=1; shift; fi
[ $# -eq 1 ] && [ -n "$1" ] || usage

line="Hello, $1!"
if [ "$shout" = 1 ]; then line="$(printf '%s' "$line" | tr '[:lower:]' '[:upper:]')"; fi
printf '%s\n' "$line"

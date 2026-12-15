# Break the reference answer: print the usage on stdout instead of stderr.
sed -i 's|echo "usage: greet.sh \[--shout\] NAME" >&2|echo "usage: greet.sh [--shout] NAME"|' "$WORK/greet.sh"

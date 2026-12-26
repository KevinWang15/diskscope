#!/usr/bin/env sh
# Records DiskScope's README demo GIFs into docs/demo/ using an isolated virtual display.
# Usage: ./demo/record.sh [scene ...]
set -e
cd "$(dirname "$0")/.."
if command -v xvfb-run >/dev/null 2>&1; then
  exec xvfb-run -a -s "-screen 0 1600x1050x24" node demo/record.js "$@"
else
  exec node demo/record.js "$@"
fi

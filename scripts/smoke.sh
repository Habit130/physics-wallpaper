#!/bin/sh
# Runs every automated check in docs/build.md. Exits non-zero on the first failure.
# Needs system python3 (3.9+) and Node.js 18+ on PATH. Run from any directory.
set -eu

cd "$(dirname "$0")/.."

python3 tools/verify_package.py wallpapers/*/
python3 -m unittest discover -s tools/tests -v
node --test tools/tests/fluid-flow-controller.test.js
node --test tools/tests/fluid-drift-controller.test.js

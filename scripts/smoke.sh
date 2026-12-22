#!/bin/sh
# Runs every automated check in docs/build.md. Exits non-zero on the first failure.
# Needs system python3 (3.9+) and Node.js 18+ on PATH. Run from any directory.
set -eu

cd "$(dirname "$0")/.."

# The runs below pick up tools/tests/test_*.py and tools/tests/*.test.js by name.
# Any other file there must be a helper or the browser-only GPU check, so a test
# with another name or in a subdirectory fails here instead of never running.
unlisted=$(find tools/tests ! -type d \
    ! \( -path 'tools/tests/*.test.js' ! -path 'tools/tests/*/*' \) \
    ! \( -path 'tools/tests/test_*.py' ! -path 'tools/tests/*/*' \) \
    ! \( -path 'tools/tests/helpers/*' ! -name '*test*' \) \
    ! -path tools/tests/fluid-vorticity-gpu.js \
    ! -path '*/__pycache__/*' ! -name .DS_Store)
if [ -n "$unlisted" ]; then
    printf 'Not run by scripts/smoke.sh (see docs/build.md, Commands):\n%s\n' "$unlisted" >&2
    exit 1
fi

python3 tools/verify_package.py wallpapers/*/
python3 -m unittest discover -s tools/tests -v
# The shell expands the names: Node.js versions differ in how --test takes a glob.
node --test tools/tests/*.test.js

#!/usr/bin/env python3
"""Synchronize or verify shared runtime modules across self-contained wallpaper packages.

WallpaperMachine requires every directory under `wallpapers/` to be fully
self-contained (no relative imports outside the package directory). Instead of
introducing a bundler or npm toolchain, cross-cutting runtime modules live once
under `shared/` and are copied deterministically into each target package.

Usage:
    python3 tools/sync_shared.py           # copy shared modules to target packages
    python3 tools/sync_shared.py --check   # exit 0 if all copies match shared/, 1 otherwise
"""

import argparse
import pathlib
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
SHARED_DIR = REPO_ROOT / "shared"
WALLPAPERS_DIR = REPO_ROOT / "wallpapers"

# Mapping from package directory name -> { package_relative_path: shared_filename }.
# `fluid-baseline` is the frozen Stage 1 upstream baseline and is intentionally omitted.
SHARED_TARGETS = {
    "fluid-flow": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl.js": "gl.js",
        "palettes.js": "silk-palettes.js",
        "renderers.js": "renderers.js",
        "silk-dye.js": "silk-dye.js",
        "solver.js": "open-dye-solver.js",
    },
    "fluid-storm": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl.js": "gl.js",
        "palettes.js": "silk-palettes.js",
        "renderers.js": "renderers.js",
        "silk-dye.js": "silk-dye.js",
        "lightning.js": "lightning.js",
        "solver.js": "open-dye-solver.js",
    },
    "fluid-drift": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl.js": "gl.js",
    },
    "fluid-vorticity": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
    },
    "thunderhead": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
    "event-horizon": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
}


def check_package_sync(package_dir, shared_dir=SHARED_DIR, targets=SHARED_TARGETS):
    """Return a list of drift descriptions for a repository wallpaper package."""
    pkg = pathlib.Path(package_dir).resolve()
    mapping = targets.get(pkg.name)
    if not mapping:
        return []
    problems = []
    for dest_rel, src_name in sorted(mapping.items()):
        src = pathlib.Path(shared_dir) / src_name
        dest = pkg / dest_rel
        if not src.is_file():
            problems.append(f"shared source missing: shared/{src_name}")
            continue
        if not dest.is_file():
            problems.append(f"{dest_rel} is missing (expected copy of shared/{src_name})")
            continue
        if dest.read_bytes() != src.read_bytes():
            problems.append(f"{dest_rel} differs from shared/{src_name} (run python3 tools/sync_shared.py)")
    return problems


def sync_all(wallpapers_dir=WALLPAPERS_DIR, shared_dir=SHARED_DIR, targets=SHARED_TARGETS):
    """Copy every mapped shared file into its target wallpaper package."""
    updated = []
    for pkg_name, mapping in sorted(targets.items()):
        pkg = pathlib.Path(wallpapers_dir) / pkg_name
        if not pkg.is_dir():
            raise FileNotFoundError(f"target package directory does not exist: {pkg}")
        for dest_rel, src_name in sorted(mapping.items()):
            src = pathlib.Path(shared_dir) / src_name
            dest = pkg / dest_rel
            data = src.read_bytes()
            if not dest.is_file() or dest.read_bytes() != data:
                dest.write_bytes(data)
                updated.append(f"wallpapers/{pkg_name}/{dest_rel}")
    return updated


def check_all(wallpapers_dir=WALLPAPERS_DIR, shared_dir=SHARED_DIR, targets=SHARED_TARGETS):
    """Check all configured wallpaper packages for drift against `shared/`."""
    problems = []
    for pkg_name in sorted(targets):
        pkg = pathlib.Path(wallpapers_dir) / pkg_name
        for problem in check_package_sync(pkg, shared_dir=shared_dir, targets=targets):
            problems.append(f"wallpapers/{pkg_name}: {problem}")
    return problems


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify copies match shared/ without writing")
    args = parser.parse_args(argv)

    if args.check:
        problems = check_all()
        if problems:
            for problem in problems:
                print(problem, file=sys.stderr)
            return 1
        print("shared modules: OK")
        return 0

    updated = sync_all()
    if updated:
        for path in updated:
            print(f"synced {path}")
    else:
        print("shared modules already up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

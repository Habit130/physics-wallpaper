#!/usr/bin/env python3
"""Synchronize or verify shared runtime modules and settings text across wallpaper packages.

WallpaperMachine requires every directory under `wallpapers/` to be fully
self-contained (no relative imports outside the package directory). Instead of
introducing a bundler or npm toolchain, cross-cutting runtime modules live once
under `shared/` and are copied deterministically into each target package.

The words of the settings panel live once in `shared/settings-text.json`, a table
per Wallpaper Engine language code. Labels follow from the property key and the
option value alone (docs/taxonomy.md, section 5), so a manifest only declares
keys, types and values: this tool writes each `text`, option `label`, `order` and
the `general.localization` tables.

Usage:
    python3 tools/sync_shared.py           # copy shared modules and settings text
    python3 tools/sync_shared.py --check   # exit 0 if all copies match shared/, 1 otherwise
"""

import argparse
import json
import pathlib
import re
import sys

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
SHARED_DIR = REPO_ROOT / "shared"
WALLPAPERS_DIR = REPO_ROOT / "wallpapers"
SETTINGS_TEXT = "settings-text.json"
# The panel shows a token in the app's language, then in en-us.
SETTINGS_LANGUAGES = ("zh-chs", "en-us")
TOKEN_PREFIX = "ui_pw_"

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
    "aurelia": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
    "clearwater": {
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
    "morphogen": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
    "murmuration": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
    "separatrix": {
        "host-bridge.js": "host-bridge.js",
        "controller-core.js": "controller-core.js",
        "page-shell.js": "page-shell.js",
        "gl2.js": "gl2.js",
    },
}


def token_for(key, value=None):
    """The label token of a property, or of one option of a combo."""
    words = key if value is None else f"{key}_{value}"
    return TOKEN_PREFIX + re.sub(r"[^a-z0-9]+", "_", str(words).lower())


def load_settings_text(shared_dir=SHARED_DIR):
    return json.loads((pathlib.Path(shared_dir) / SETTINGS_TEXT).read_text(encoding="utf-8"))


def label_settings(manifest, table):
    """Return a copy of `manifest` with every settings label, order and translation filled in.

    Raises KeyError naming the first token without text in every language.
    """
    manifest = json.loads(json.dumps(manifest))
    general = manifest["general"]
    used = []

    def label(*key):
        token = token_for(*key)
        for language in SETTINGS_LANGUAGES:
            if token not in table[language]:
                raise KeyError(f"{token} has no {language} text in shared/{SETTINGS_TEXT}")
        if token not in used:
            used.append(token)
        return token

    labelled = {}
    for order, (key, prop) in enumerate(general["properties"].items()):
        entry = {"order": order, "text": label(key)}
        entry.update((k, v) for k, v in prop.items() if k not in entry)
        if "options" in entry:
            entry["options"] = [
                {"label": label(key, option["value"]), "value": option["value"]}
                for option in entry["options"]
            ]
        labelled[key] = entry
    general["properties"] = labelled
    general["localization"] = {
        language: {token: table[language][token] for token in used}
        for language in SETTINGS_LANGUAGES
    }
    return manifest


def check_settings_text(package_dir, shared_dir=SHARED_DIR):
    """Return a problem when a package's settings labels differ from the shared text."""
    path = pathlib.Path(package_dir) / "project.json"
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
        expected = label_settings(manifest, load_settings_text(shared_dir))
    except KeyError as exc:
        return [f"project.json: settings text: {exc.args[0]}"]
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        return [f"project.json: settings text cannot be checked: {exc}"]
    if manifest != expected:
        return ["project.json settings labels differ from shared/settings-text.json (run python3 tools/sync_shared.py)"]
    return []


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
    return problems + check_settings_text(pkg, shared_dir)


def sync_all(wallpapers_dir=WALLPAPERS_DIR, shared_dir=SHARED_DIR, targets=SHARED_TARGETS):
    """Copy every mapped shared file into its target package and write its settings text."""
    updated = []
    table = load_settings_text(shared_dir)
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
        path = pkg / "project.json"
        manifest = json.loads(path.read_text(encoding="utf-8"))
        text = json.dumps(label_settings(manifest, table), ensure_ascii=False, indent=2) + "\n"
        if path.read_text(encoding="utf-8") != text:
            path.write_text(text, encoding="utf-8")
            updated.append(f"wallpapers/{pkg_name}/project.json")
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

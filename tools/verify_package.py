#!/usr/bin/env python3
"""Check that a web wallpaper package meets the static package contract.

Usage: python3 tools/verify_package.py <package-dir> [<package-dir> ...]

Exit 0 when every package passes, 1 when any contract item fails,
2 on usage errors. Uses only the Python 3 standard library.
"""

import html.parser
import json
import pathlib
import re
import sys
import urllib.parse

import sync_shared

REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO_WALLPAPERS_DIR = (REPO_ROOT / "wallpapers").resolve()

MANIFEST = "project.json"
# url("..."), url('...') or url(bare); a quoted URL may contain ")".
CSS_URL = re.compile(r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^'"\s)]+))\s*\)""", re.IGNORECASE)
# @import "..." with or without whitespace (minifiers drop it); @import url() is a CSS_URL.
CSS_IMPORT_STRING = re.compile(r"""@import\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE)
HTML_SUFFIXES = (".html", ".htm")
REMOTE_SCHEMES = ("http", "https", "ws", "wss", "ftp")
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".gif", ".webp")
# User property types a web wallpaper may declare under "general": {"properties": ...}.
# A "group" is a foldable heading over the rows after it: it has a label and no value.
PROPERTY_TYPES = ("combo", "slider", "bool", "textinput", "color", "group")

CONDITION_REF = re.compile(r"\b([A-Za-z_]\w*)\.value\b")
CONDITION_CMP = re.compile(r"""\b([A-Za-z_]\w*)\.value\s*(?:==|!=)\s*(['"])([^'"]*)\2""")

# Every settings key in panel order, headings included (docs/taxonomy.md, section 5).
# A new key is added here once, which fixes its section and its place in every panel.
TAXONOMY_SEQUENCE = (
    "section_look",
    "color_palette",
    "time_of_day",
    "field",
    "sunbeams",
    "jelly_count",
    "pool_floor",
    "water_depth",
    "pattern_size",
    "relief",
    "landscape",
    "flock_size",
    "viewpoint",
    "view_tilt",
    "size",
    "placement",
    "coverage_density",
    "pigment_mix",
    "viscosity_contrast",
    "color_range",
    "contours",
    "color_bar",
    "section_motion",
    "flow_vitality",
    "pulse_frequency",
    "rainfall",
    "growth_pattern",
    "cohesion",
    "confinement",
    "heating",
    "dye_source",
    "lightning_frequency",
    "flow_pattern",
    "auto_rotate",
    "forcing_scale",
    "viscosity",
    "drag",
    "section_general",
    "mouse_mode",
    "power_mode",
    "initial_seed",
)
# Every panel opens, continues and ends the same way.
TAXONOMY_SECTIONS = ("section_look", "section_motion", "section_general")
TAXONOMY_HEAD = ("section_look", "color_palette")
TAXONOMY_MOTION = ("section_motion", "flow_vitality")
TAXONOMY_TAIL = ("section_general", "mouse_mode", "power_mode", "initial_seed")
TAXONOMY_REQUIRED = TAXONOMY_HEAD + TAXONOMY_MOTION + TAXONOMY_TAIL
TAXONOMY_MOUSE_OPTIONS = ["hover-drag", "drag-only", "off"]
TAXONOMY_POWER_OPTIONS = ["eco", "balanced", "high"]

# Default pinned upstream commit and allowlisted upstream registry.
UPSTREAM_REPOSITORY = "https://github.com/PavelDoGreat/WebGL-Fluid-Simulation"
UPSTREAM_COMMIT = "a2d292931f19d9b3b9f564e23e6c32729d2121c3"
# The upstream LICENSE at that commit; compared with whitespace collapsed.
UPSTREAM_LICENSE = """MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""

# Allowlisted upstream repositories -> { "commits": (...), "license": "..." }.
# Future wallpapers derived from additional open-source solvers register their
# pinned repository URL, 40-char commit SHA and verbatim license notice here.
ALLOWED_UPSTREAMS = {
    UPSTREAM_REPOSITORY: {
        "commits": (UPSTREAM_COMMIT,),
        "license": UPSTREAM_LICENSE,
    },
}

LICENSE_NAMES = ("LICENSE", "LICENSE.md", "LICENSE.txt")
PROVENANCE = "UPSTREAM.md"
PROVENANCE_REPOSITORY = re.compile(r"^Repository:[ \t]*(\S+?)/?[ \t]*$", re.MULTILINE)
PROVENANCE_COMMIT = re.compile(r"^Commit:[ \t]*(\S+)[ \t]*$", re.MULTILINE)

SCANNED_SUFFIXES = (".html", ".htm", ".js", ".mjs", ".css")
LICENSE_HEADER = re.compile(r"\A\s*/\*.*?\*/", re.DOTALL)
# Phrases that make a leading comment a license notice (a bare "license" word is not enough).
LICENSE_NOTICE = re.compile(
    r"\bCopyright\b|\bLicensed under\b|SPDX-License-Identifier:|Permission is hereby granted"
    r"|\b(?:MIT|BSD|ISC|Apache|GNU|Mozilla Public) License\b"
)
REMOTE_URL = re.compile(
    # Scheme URLs anywhere, and protocol-relative URLs that open a quoted string
    # (a bare `//` would also match ordinary JS line comments).
    r"\b(?:https?|wss?|ftp)://[^\s'\"<>)]+|(?<=['\"`])//[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+[^\s'\"<>)]*",
    re.IGNORECASE,
)
# Unquoted CSS url(//host/...): protocol-relative without a quote before it.
CSS_REMOTE_URL = re.compile(r"url\(\s*(//[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+[^\s'\"<>)]*)", re.IGNORECASE)
# file: URLs reach outside the package; `file:/` so a JS key such as `file:` is not matched.
FILE_URL = re.compile(r"\bfile:/[^\s'\"<>)]*", re.IGNORECASE)
# String literals a script loads at runtime: the first argument of a call whose name
# starts with "load", or contains "Load", "Texture", "Image" or "Fetch" (any case for
# the last three), or a value assigned to `.src`. `downloadURI('x.png')` is not a load.
JS_ASSET = re.compile(
    r"""(?:\b(?:load\w*|\w*Load\w*|\w*(?:[Tt]exture|[Ii]mage|[Ff]etch)\w*)\s*\(|\.src\s*=)"""
    r"""\s*(['"`])([^'"`]+)\1"""
)
TRACKING_PATTERNS = tuple(
    re.compile(pattern, re.IGNORECASE)
    for pattern in (
        r"\bga\s*\(",
        r"\bgtag\s*\(",
        r"google-analytics",
        r"googletagmanager",
        r"\banalytics\.js\b",
        r"\bUA-\d{4,}-\d+",
        r"\bonelink\.to\b",
        r"\bpromo",
    )
)


def load_manifest(package, problems):
    path = package / MANIFEST
    if not path.is_file():
        problems.append(f"{MANIFEST} is missing")
        return None
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        problems.append(f"{MANIFEST} is not valid JSON: {exc}")
        return None
    if not isinstance(manifest, dict):
        problems.append(f"{MANIFEST} must hold a JSON object")
        return None
    return manifest


def resolve_inside(package, relative):
    """Resolve a package-relative path; return None if it leaves the package."""
    root = package.resolve()
    target = (root / relative).resolve()
    if target != root and root not in target.parents:
        return None
    return target


def non_empty_string(manifest, key, problems):
    value = manifest.get(key)
    if not isinstance(value, str) or not value.strip():
        problems.append(f'{MANIFEST}: "{key}" must be a non-empty string')
        return None
    return value


def manifest_file(package, manifest, key, problems, suffixes):
    """Check a manifest field naming a file inside the package; return its path."""
    value = non_empty_string(manifest, key, problems)
    if value is None:
        return None
    path = resolve_inside(package, value)
    if path is None:
        problems.append(f'{MANIFEST}: "{key}" {value} points outside the package')
        return None
    if not path.is_file():
        problems.append(f'{MANIFEST}: "{key}" {value} does not exist')
        return None
    if path.suffix.lower() not in suffixes:
        problems.append(
            f'{MANIFEST}: "{key}" {value} must end with one of {", ".join(suffixes)}'
        )
        return None
    return path


def is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def check_condition(name, condition, properties, combo_values, where, problems):
    if not isinstance(condition, str) or not condition.strip():
        problems.append(f'{where} "condition" must be a non-empty string')
        return
    refs = CONDITION_REF.findall(condition)
    if not refs:
        problems.append(f'{where} "condition" must reference at least one "<property>.value"')
        return
    for ref in refs:
        if ref == name:
            problems.append(f'{where} "condition" must not reference itself')
        elif ref not in properties:
            problems.append(f'{where} "condition" references unknown property "{ref}"')
    for ref, _, literal in CONDITION_CMP.findall(condition):
        if ref in combo_values and not any(same_json_value(literal, v) for v in combo_values[ref]):
            problems.append(
                f'{where} "condition" compares "{ref}" against unknown option {literal!r}'
            )


def check_properties(manifest, problems):
    """Check the user properties under "general": {"properties": {...}}, when present."""
    general = manifest.get("general")
    if general is None:
        return
    if not isinstance(general, dict):
        problems.append(f'{MANIFEST}: "general" must be a JSON object')
        return
    properties = general.get("properties")
    if properties is None:
        return
    if not isinstance(properties, dict):
        problems.append(f'{MANIFEST}: "general" "properties" must be a JSON object of named properties')
        return

    combo_values = {}
    conditions = []

    for expected_order, (name, prop) in enumerate(properties.items()):
        where = f'{MANIFEST}: property "{name}"'
        if not isinstance(prop, dict):
            problems.append(f"{where} must be a JSON object")
            continue
        text = prop.get("text")
        if not isinstance(text, str) or not text.strip():
            problems.append(f'{where} needs a non-empty "text" label')
        order = prop.get("order")
        if not is_int(order) or order != expected_order:
            problems.append(f'{where} needs integer "order" {expected_order}')
        if "condition" in prop:
            conditions.append((name, prop["condition"], where))

        kind = prop.get("type")
        if kind not in PROPERTY_TYPES:
            problems.append(f'{where} has unsupported type {kind!r} (one of {", ".join(PROPERTY_TYPES)})')
            continue
        if kind == "group":
            if "value" in prop or "condition" in prop:
                problems.append(f'{where} is a heading and takes no "value" or "condition"')
            continue
        if "value" not in prop:
            problems.append(f'{where} needs a default "value"')
            continue
        value = prop["value"]
        if kind == "combo":
            values = check_combo(prop, where, problems)
            if values is not None:
                combo_values[name] = values
        elif kind == "slider":
            check_slider(prop, value, where, problems)
        elif kind == "bool" and not isinstance(value, bool):
            problems.append(f"{where} default must be true or false")
        elif kind == "textinput" and not isinstance(value, str):
            problems.append(f"{where} default must be a string")
        elif kind == "color" and not is_color(value):
            problems.append(f'{where} default must be three numbers from 0 to 1, as "r g b"')

    for name, condition, where in conditions:
        check_condition(name, condition, properties, combo_values, where, problems)


def check_slider(prop, value, where, problems):
    bounds = (prop.get("min"), value, prop.get("max"))
    if not all(is_number(number) for number in bounds) or not bounds[0] <= value <= bounds[2]:
        problems.append(f'{where} needs numeric "min" <= "value" <= "max"')
        return
    fraction = prop.get("fraction")
    if not isinstance(fraction, bool):
        problems.append(f'{where} needs boolean "fraction"')
        return
    if "step" in prop:
        step = prop["step"]
        if not is_number(step) or step <= 0:
            problems.append(f'{where} "step" must be a positive number')
            return
        if not fraction and not is_int(step):
            problems.append(f'{where} integer slider ("fraction": false) needs integer "step"')
    if not fraction and not all(is_int(number) for number in bounds):
        problems.append(f'{where} integer slider ("fraction": false) needs integer bounds and default')


def check_taxonomy_properties(manifest, problems):
    """Check that a product wallpaper with user properties obeys docs/taxonomy.md."""
    general = manifest.get("general")
    if not isinstance(general, dict):
        return
    properties = general.get("properties")
    if not isinstance(properties, dict) or not properties:
        return

    keys = list(properties.keys())
    for req in TAXONOMY_REQUIRED:
        if req not in properties:
            problems.append(f'{MANIFEST}: taxonomy requires cross-cutting property "{req}"')

    if tuple(keys[:2]) != TAXONOMY_HEAD:
        problems.append(f'{MANIFEST}: taxonomy requires the panel to open with {", ".join(TAXONOMY_HEAD)}')
    motion = keys.index("section_motion") if "section_motion" in keys else 0
    if "section_motion" in keys and tuple(keys[motion:motion + 2]) != TAXONOMY_MOTION:
        problems.append(f'{MANIFEST}: taxonomy requires "flow_vitality" first under "section_motion"')
    if tuple(keys[-4:]) != TAXONOMY_TAIL:
        problems.append(f'{MANIFEST}: taxonomy requires the panel to end with {", ".join(TAXONOMY_TAIL)}')
    groups = tuple(
        key for key, prop in properties.items() if isinstance(prop, dict) and prop.get("type") == "group"
    )
    if groups != TAXONOMY_SECTIONS:
        problems.append(f'{MANIFEST}: taxonomy requires exactly the headings {", ".join(TAXONOMY_SECTIONS)}')

    for key in keys:
        if key not in TAXONOMY_SEQUENCE:
            problems.append(f'{MANIFEST}: property "{key}" has no place in TAXONOMY_SEQUENCE yet')
    known = [key for key in keys if key in TAXONOMY_SEQUENCE]
    if known != sorted(known, key=TAXONOMY_SEQUENCE.index):
        problems.append(
            f"{MANIFEST}: controls must follow docs/taxonomy.md order "
            f"({', '.join(sorted(known, key=TAXONOMY_SEQUENCE.index))})"
        )

    for name, prop in properties.items():
        if not isinstance(prop, dict):
            continue
        if prop.get("type") == "slider" and "step" not in prop:
            problems.append(f'{MANIFEST}: property "{name}" slider must declare "step"')

    seed = properties.get("initial_seed")
    if isinstance(seed, dict) and (seed.get("type") != "textinput" or seed.get("value") != ""):
        problems.append(f'{MANIFEST}: "initial_seed" must be a textinput with default ""')

    vitality = properties.get("flow_vitality")
    if isinstance(vitality, dict) and (
        vitality.get("type") != "slider"
        or vitality.get("min") != 0
        or vitality.get("max") != 100
        or vitality.get("fraction") is not False
    ):
        problems.append(f'{MANIFEST}: "flow_vitality" must be an integer 0..100 slider')

    mouse = properties.get("mouse_mode")
    if isinstance(mouse, dict) and isinstance(mouse.get("options"), list):
        opts = [o.get("value") for o in mouse["options"] if isinstance(o, dict)]
        if opts != TAXONOMY_MOUSE_OPTIONS or mouse.get("value") != "hover-drag":
            problems.append(
                f'{MANIFEST}: "mouse_mode" must offer {TAXONOMY_MOUSE_OPTIONS} with default "hover-drag"'
            )

    power = properties.get("power_mode")
    if isinstance(power, dict) and isinstance(power.get("options"), list):
        opts = [o.get("value") for o in power["options"] if isinstance(o, dict)]
        if opts != TAXONOMY_POWER_OPTIONS or power.get("value") != "balanced":
            problems.append(
                f'{MANIFEST}: "power_mode" must offer {TAXONOMY_POWER_OPTIONS} with default "balanced"'
            )


def is_color(value):
    """A Wallpaper Engine color: three space-separated numbers from 0 to 1."""
    if not isinstance(value, str):
        return False
    parts = value.split()
    try:
        channels = [float(part) for part in parts]
    except ValueError:
        return False
    return len(channels) == 3 and all(0.0 <= channel <= 1.0 for channel in channels)


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def same_json_value(a, b):
    """JSON equality: numbers by value, everything else by type and value ("1" is not 1)."""
    if is_number(a) and is_number(b):
        return a == b
    return type(a) is type(b) and a == b


def check_combo(prop, where, problems):
    options = prop.get("options")
    if not isinstance(options, list) or not options:
        problems.append(f'{where} needs a non-empty "options" list')
        return None
    values = []
    for index, option in enumerate(options, start=1):
        if (
            not isinstance(option, dict)
            or not isinstance(option.get("label"), str)
            or not isinstance(option.get("value"), (str, int, float, bool))
        ):
            problems.append(f'{where} option {index} needs a "label" and a "value"')
            return None
        values.append(option["value"])
    default = prop["value"]
    if not any(same_json_value(default, value) for value in values):
        problems.append(f'{where} default {json.dumps(default)} is not one of its options')
    return values


def check_manifest(package, manifest, problems):
    """Check required manifest fields; return the entry HTML path if usable."""
    if manifest.get("type") != "web":
        problems.append(f'{MANIFEST}: "type" must be "web"')
    non_empty_string(manifest, "title", problems)
    non_empty_string(manifest, "description", problems)
    check_properties(manifest, problems)
    manifest_file(package, manifest, "preview", problems, IMAGE_SUFFIXES)
    return manifest_file(package, manifest, "file", problems, HTML_SUFFIXES)


class ReferenceCollector(html.parser.HTMLParser):
    """Collect asset references (src, srcset, link href/imagesrcset, object data,
    poster, CSS url() and @import, and JS_ASSET loads in inline scripts).
    Attribute values arrive with character references decoded."""

    SRC_TAGS = {"script", "img", "source", "audio", "video", "iframe", "embed", "track", "input"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.references = []
        self._in_style = False
        self._in_script = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in self.SRC_TAGS and attrs.get("src"):
            self.references.append(attrs["src"])
        if tag in ("img", "source") and attrs.get("srcset"):
            self.references.extend(srcset_urls(attrs["srcset"]))
        if tag == "link" and attrs.get("href"):
            self.references.append(attrs["href"])
        if tag == "link" and attrs.get("imagesrcset"):
            self.references.extend(srcset_urls(attrs["imagesrcset"]))
        if tag == "object" and attrs.get("data"):
            self.references.append(attrs["data"])
        if tag == "video" and attrs.get("poster"):
            self.references.append(attrs["poster"])
        if attrs.get("style"):
            self.references.extend(css_references(attrs["style"]))
        if tag == "style":
            self._in_style = True
        if tag == "script":
            self._in_script = True

    def handle_endtag(self, tag):
        if tag == "style":
            self._in_style = False
        if tag == "script":
            self._in_script = False

    def handle_data(self, data):
        if self._in_style:
            self.references.extend(css_references(data))
        if self._in_script:
            self.references.extend(match.group(2) for match in JS_ASSET.finditer(data))


def css_references(css):
    """Local or remote references in CSS: every url() and every @import "..." string.

    Comments are scanned too, on purpose: a commented-out reference is still
    checked (fail closed), and no comment parsing can hide a real reference.
    """
    return [
        next(group for group in match.groups() if group is not None).strip()
        for pattern in (CSS_URL, CSS_IMPORT_STRING)
        for match in pattern.finditer(css)
    ]


def srcset_urls(srcset):
    """The URL of each srcset candidate, split as HTML does: a URL runs to the
    next whitespace (so data URIs keep their commas), then descriptors run to
    the next comma."""
    urls = []
    pos, end = 0, len(srcset)
    while True:
        while pos < end and (srcset[pos].isspace() or srcset[pos] == ","):
            pos += 1
        if pos >= end:
            return urls
        start = pos
        while pos < end and not srcset[pos].isspace():
            pos += 1
        url = srcset[start:pos]
        if url.endswith(","):
            url = url.rstrip(",")
        else:
            while pos < end and srcset[pos] != ",":
                pos += 1
        if url:
            urls.append(url)


def local_path(reference):
    """Return the local file part of a reference, or None if it is not a local file."""
    parts = urllib.parse.urlsplit(reference.strip())
    if parts.scheme or parts.netloc or not parts.path:
        return None
    return urllib.parse.unquote(parts.path)


def check_references(package, base_dir, references, problems, source):
    """Check that local references exist inside the package; return their paths."""
    found = []
    for reference in references:
        parts = urllib.parse.urlsplit(reference.strip())
        scheme = parts.scheme.lower()
        if scheme == "file":
            problems.append(f"{source}: file: URL {reference} reaches outside the package")
            continue
        if scheme in REMOTE_SCHEMES or (parts.netloc and not scheme):
            problems.append(f"{source}: external URL {reference}")
            continue
        relative = local_path(reference)
        if relative is None:
            continue
        target = resolve_inside(package, base_dir / relative)
        if target is None:
            problems.append(f"{source}: {reference} points outside the package")
        elif not target.is_file():
            problems.append(f"{source}: referenced file {reference} does not exist")
        else:
            found.append(target)
    return found


def check_local_assets(package, entry, problems):
    """Check every local file the entry HTML references, following stylesheets
    (and their imports and url() assets) to any depth, and the assets its
    scripts load (see JS_ASSET), which resolve against the entry HTML."""
    root = package.resolve()
    collector = ReferenceCollector()
    collector.feed(entry.read_text(encoding="utf-8", errors="replace"))
    collector.close()
    pending = check_references(
        package, entry.parent, collector.references, problems, entry.relative_to(root)
    )
    seen = set()
    while pending:
        path = pending.pop()
        suffix = path.suffix.lower()
        if suffix not in (".css", ".js", ".mjs") or path in seen:
            continue
        seen.add(path)
        text = path.read_text(encoding="utf-8", errors="replace")
        if suffix == ".css":
            base, references = path.parent, css_references(text)
        else:
            base, references = entry.parent, [m.group(2) for m in JS_ASSET.finditer(text)]
        pending.extend(check_references(package, base, references, problems, path.relative_to(root)))


def normalized(text):
    return " ".join(text.split())


def check_license_and_provenance(package, problems, allowed_upstreams=None):
    registry = ALLOWED_UPSTREAMS if allowed_upstreams is None else allowed_upstreams
    license_text = ""
    for name in LICENSE_NAMES:
        path = package / name
        if path.is_file():
            license_text = path.read_text(encoding="utf-8", errors="replace")
            break

    provenance_path = package / PROVENANCE
    repo_entry = None
    if not provenance_path.is_file():
        problems.append(f"provenance record {PROVENANCE} is missing")
    else:
        text = provenance_path.read_text(encoding="utf-8", errors="replace")
        repositories = PROVENANCE_REPOSITORY.findall(text)
        if len(repositories) != 1 or repositories[0] not in registry:
            allowed_list = ", ".join(sorted(registry))
            problems.append(
                f"{PROVENANCE}: needs exactly one allowlisted 'Repository:' line ({allowed_list})"
            )
        else:
            repo_entry = registry[repositories[0]]

        commits = PROVENANCE_COMMIT.findall(text)
        if repo_entry is not None:
            allowed_commits = repo_entry["commits"]
            if len(commits) != 1 or commits[0] not in allowed_commits:
                problems.append(
                    f"{PROVENANCE}: needs 'Commit:' matching allowlisted SHA ({', '.join(allowed_commits)})"
                )
        elif len(commits) != 1 or not re.fullmatch(r"[0-9a-f]{40}", commits[0]):
            problems.append(f"{PROVENANCE}: needs a 40-character 'Commit:' SHA")

    expected_licenses = (
        [repo_entry["license"]]
        if repo_entry is not None
        else [entry["license"] for entry in registry.values()]
    )
    norm_license = normalized(license_text)
    if not any(norm_license == normalized(expected) for expected in expected_licenses):
        problems.append(
            f"upstream MIT license text is missing or altered (one of {', '.join(LICENSE_NAMES)})"
        )


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def check_offline(package, problems):
    """Scan every HTML, JavaScript and CSS file for remote URLs, file: URLs and
    analytics/promo code.

    Only a license header is exempt: a block comment at the very start of a JS
    or CSS file that holds a license notice (see LICENSE_NOTICE). Every other
    comment is scanned, so a commented-out snippet still fails.
    """
    root = package.resolve()
    for path in sorted(root.rglob("*")):
        suffix = path.suffix.lower()
        if not path.is_file() or suffix not in SCANNED_SUFFIXES:
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        exempt_until = 0
        if suffix in (".js", ".mjs", ".css"):
            header = LICENSE_HEADER.match(text)
            if header and LICENSE_NOTICE.search(header.group(0)):
                exempt_until = header.end()
        source = path.relative_to(root)
        for match in REMOTE_URL.finditer(text, exempt_until):
            problems.append(f"{source}:{line_of(text, match.start())}: external URL {match.group(0)}")
        for match in CSS_REMOTE_URL.finditer(text, exempt_until):
            problems.append(f"{source}:{line_of(text, match.start())}: external URL {match.group(1)}")
        for match in FILE_URL.finditer(text, exempt_until):
            problems.append(
                f"{source}:{line_of(text, match.start())}: file: URL {match.group(0)} reaches outside the package"
            )
        for pattern in TRACKING_PATTERNS:
            for match in pattern.finditer(text, exempt_until):
                problems.append(
                    f"{source}:{line_of(text, match.start())}: analytics or promo snippet {match.group(0)!r}"
                )


def verify(package, allowed_upstreams=None):
    """Return a list of contract violations for one package directory."""
    if not package.is_dir():
        return ["is not a directory"]
    problems = []
    resolved = package.resolve()
    in_repo_wallpapers = resolved.parent == REPO_WALLPAPERS_DIR

    check_license_and_provenance(package, problems, allowed_upstreams=allowed_upstreams)
    check_offline(package, problems)
    manifest = load_manifest(package, problems)
    if manifest is not None:
        entry = check_manifest(package, manifest, problems)
        if in_repo_wallpapers:
            check_taxonomy_properties(manifest, problems)
        if entry is not None:
            check_local_assets(package, entry, problems)
    if in_repo_wallpapers:
        problems.extend(sync_shared.check_package_sync(resolved))
    return problems


def main(argv):
    if not argv:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    failed = False
    for arg in argv:
        package = pathlib.Path(arg)
        problems = verify(package)
        if problems:
            failed = True
            for problem in problems:
                print(f"{package}: {problem}", file=sys.stderr)
        else:
            print(f"{package}: OK")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

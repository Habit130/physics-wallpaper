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

MANIFEST = "project.json"
CSS_URL = re.compile(r"""url\(\s*(['"]?)([^'")]+)\1\s*\)""", re.IGNORECASE)
CSS_IMPORT_STRING = re.compile(r"""@import\s+(['"])([^'"]+)\1""", re.IGNORECASE)
HTML_SUFFIXES = (".html", ".htm")
IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".gif", ".webp")

# Every package in this repository derives from this pinned upstream commit.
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


def check_manifest(package, manifest, problems):
    """Check required manifest fields; return the entry HTML path if usable."""
    if manifest.get("type") != "web":
        problems.append(f'{MANIFEST}: "type" must be "web"')
    non_empty_string(manifest, "title", problems)
    non_empty_string(manifest, "description", problems)
    manifest_file(package, manifest, "preview", problems, IMAGE_SUFFIXES)
    return manifest_file(package, manifest, "file", problems, HTML_SUFFIXES)


class ReferenceCollector(html.parser.HTMLParser):
    """Collect asset references (src, srcset, href, data, poster, CSS url() and @import)."""

    SRC_TAGS = {"script", "img", "source", "audio", "video", "iframe", "embed", "track", "input"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.references = []
        self._in_style = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in self.SRC_TAGS and attrs.get("src"):
            self.references.append(attrs["src"])
        if tag in ("img", "source") and attrs.get("srcset"):
            self.references.extend(srcset_urls(attrs["srcset"]))
        if tag == "link" and attrs.get("href"):
            self.references.append(attrs["href"])
        if tag == "object" and attrs.get("data"):
            self.references.append(attrs["data"])
        if tag == "video" and attrs.get("poster"):
            self.references.append(attrs["poster"])
        if attrs.get("style"):
            self.references.extend(css_references(attrs["style"]))
        if tag == "style":
            self._in_style = True

    def handle_endtag(self, tag):
        if tag == "style":
            self._in_style = False

    def handle_data(self, data):
        if self._in_style:
            self.references.extend(css_references(data))


def css_references(css):
    """Local or remote references in CSS: every url() and every @import "..." string,
    outside comments."""
    css = strip_css_comments(css)
    return [
        match.group(2).strip()
        for pattern in (CSS_URL, CSS_IMPORT_STRING)
        for match in pattern.finditer(css)
    ]


def strip_css_comments(css):
    """Remove /* */ comments the way CSS does: never inside a quoted string or
    an unquoted url(...), and never at a backslash-escaped character. An
    unterminated comment is kept, so its references are still checked."""
    out = []
    pos, end = 0, len(css)
    while pos < end:
        char = css[pos]
        if char == "\\":
            out.append(css[pos:pos + 2])
            pos += 2
        elif char in "\"'":
            close = pos + 1
            while close < end and css[close] != char:
                close += 2 if css[close] == "\\" else 1
            out.append(css[pos:close + 1])
            pos = close + 1
        elif css.startswith("/*", pos):
            close = css.find("*/", pos + 2)
            if close == -1:
                out.append(css[pos:])
                break
            out.append(" ")
            pos = close + 2
        elif css[pos:pos + 4].lower() == "url(":
            start = pos + 4
            while start < end and css[start].isspace():
                start += 1
            if start < end and css[start] in "\"'":
                out.append(css[pos:start])
                pos = start
            else:
                close = start
                while close < end and css[close] != ")":
                    close += 2 if css[close] == "\\" else 1
                close = min(close + 1, end)
                out.append(css[pos:close])
                pos = close
        else:
            out.append(char)
            pos += 1
    return "".join(out)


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
        if parts.netloc and not parts.scheme:
            # Scheme-qualified URLs are reported by the text scan.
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
    (and their imports and url() assets) to any depth."""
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
        if path.suffix.lower() != ".css" or path in seen:
            continue
        seen.add(path)
        pending.extend(
            check_references(
                package,
                path.parent,
                css_references(path.read_text(encoding="utf-8", errors="replace")),
                problems,
                path.relative_to(root),
            )
        )


def normalized(text):
    return " ".join(text.split())


def check_license_and_provenance(package, problems):
    license_text = ""
    for name in LICENSE_NAMES:
        path = package / name
        if path.is_file():
            license_text = path.read_text(encoding="utf-8", errors="replace")
            break
    if normalized(license_text) != normalized(UPSTREAM_LICENSE):
        problems.append(
            f"upstream MIT license text is missing or altered (one of {', '.join(LICENSE_NAMES)})"
        )

    path = package / PROVENANCE
    if not path.is_file():
        problems.append(f"provenance record {PROVENANCE} is missing")
        return
    text = path.read_text(encoding="utf-8", errors="replace")
    repositories = PROVENANCE_REPOSITORY.findall(text)
    if repositories != [UPSTREAM_REPOSITORY]:
        problems.append(f"{PROVENANCE}: needs exactly one 'Repository: {UPSTREAM_REPOSITORY}' line")
    commits = PROVENANCE_COMMIT.findall(text)
    if commits != [UPSTREAM_COMMIT]:
        problems.append(f"{PROVENANCE}: needs exactly one 'Commit: {UPSTREAM_COMMIT}' line")


def line_of(text, offset):
    return text.count("\n", 0, offset) + 1


def check_offline(package, problems):
    """Scan every HTML, JavaScript and CSS file for remote URLs and analytics/promo code.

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
        for pattern in TRACKING_PATTERNS:
            for match in pattern.finditer(text, exempt_until):
                problems.append(
                    f"{source}:{line_of(text, match.start())}: analytics or promo snippet {match.group(0)!r}"
                )


def verify(package):
    """Return a list of contract violations for one package directory."""
    if not package.is_dir():
        return ["is not a directory"]
    problems = []
    check_license_and_provenance(package, problems)
    check_offline(package, problems)
    manifest = load_manifest(package, problems)
    if manifest is not None:
        entry = check_manifest(package, manifest, problems)
        if entry is not None:
            check_local_assets(package, entry, problems)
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

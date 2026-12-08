"""Tests for the wallpaper package verifier, run through its command line."""

import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

VERIFIER = pathlib.Path(__file__).resolve().parents[1] / "verify_package.py"

MIT_LICENSE = """MIT License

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

UPSTREAM = """# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
"""

INDEX_HTML = """<!DOCTYPE html>
<html>
<head>
<script src="lib.js"></script>
<link rel="stylesheet" href="style.css">
<style>body { background: url('noise.png'); }</style>
</head>
<body><canvas></canvas><script src="./script.js"></script></body>
</html>
"""


def write_valid_package(root):
    """Write a minimal package that satisfies every contract item."""
    root = pathlib.Path(root)
    manifest = {
        "title": "Fixture",
        "type": "web",
        "file": "index.html",
        "description": "A fixture wallpaper.",
        "preview": "preview.jpg",
    }
    (root / "project.json").write_text(json.dumps(manifest))
    (root / "index.html").write_text(INDEX_HTML)
    (root / "lib.js").write_text(
        "/**\n * lib\n * http://example.com/lib\n *\n * Licensed under the MIT License.\n */\nvar lib = 1;\n"
    )
    (root / "style.css").write_text("canvas { width: 100%; }\n")
    (root / "script.js").write_text("'use strict';\nconst img = 'noise.png';\n")
    (root / "noise.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (root / "preview.jpg").write_bytes(b"\xff\xd8\xff")
    (root / "LICENSE").write_text(MIT_LICENSE)
    (root / "UPSTREAM.md").write_text(UPSTREAM)
    return root


def run_verifier(*args):
    return subprocess.run(
        [sys.executable, str(VERIFIER), *map(str, args)],
        capture_output=True,
        text=True,
    )


class VerifierTestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.pkg = pathlib.Path(self._tmp.name) / "pkg"
        self.pkg.mkdir()
        write_valid_package(self.pkg)

    def assertPasses(self):
        result = run_verifier(self.pkg)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def assertFailsWith(self, fragment):
        result = run_verifier(self.pkg)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn(fragment, result.stderr)
        return result


class ValidPackageTest(VerifierTestCase):
    def test_valid_package_passes(self):
        result = self.assertPasses()
        self.assertIn("OK", result.stdout)

    def test_no_arguments_is_a_usage_error(self):
        result = run_verifier()
        self.assertEqual(result.returncode, 2)
        self.assertIn("Usage", result.stderr)

    def test_any_failing_package_fails_the_run(self):
        result = run_verifier(self.pkg, self.pkg.parent / "absent")
        self.assertEqual(result.returncode, 1)
        self.assertIn("OK", result.stdout)
        self.assertIn("absent", result.stderr)


class ManifestTest(VerifierTestCase):
    def write_manifest(self, text):
        (self.pkg / "project.json").write_text(text)

    def set_field(self, key, value):
        manifest = json.loads((self.pkg / "project.json").read_text())
        if value is None:
            manifest.pop(key)
        else:
            manifest[key] = value
        self.write_manifest(json.dumps(manifest))

    def test_missing_manifest_fails(self):
        (self.pkg / "project.json").unlink()
        self.assertFailsWith("project.json")

    def test_malformed_json_fails(self):
        self.write_manifest('{"type": "web",')
        self.assertFailsWith("not valid JSON")

    def test_non_object_manifest_fails(self):
        self.write_manifest("[]")
        self.assertFailsWith("JSON object")

    def test_type_must_be_web(self):
        self.set_field("type", "video")
        self.assertFailsWith('"type" must be "web"')

    def test_title_must_be_non_empty(self):
        self.set_field("title", "  ")
        self.assertFailsWith('"title"')

    def test_description_is_required(self):
        self.set_field("description", None)
        self.assertFailsWith('"description"')

    def test_entry_file_must_exist(self):
        self.set_field("file", "missing.html")
        self.assertFailsWith("missing.html")

    def test_entry_file_is_required(self):
        self.set_field("file", None)
        self.assertFailsWith('"file"')

    def test_preview_must_exist(self):
        (self.pkg / "preview.jpg").unlink()
        self.assertFailsWith("preview.jpg")

    def test_preview_must_be_an_image(self):
        (self.pkg / "preview.txt").write_text("not an image")
        self.set_field("preview", "preview.txt")
        self.assertFailsWith("preview.txt")

    def test_manifest_paths_must_stay_inside_package(self):
        outside = self.pkg.parent / "outside.jpg"
        self.set_field("preview", "../outside.jpg")
        outside.write_bytes(b"\xff\xd8\xff")
        self.assertFailsWith("outside the package")


class LocalAssetTest(VerifierTestCase):
    def test_missing_script_fails(self):
        (self.pkg / "script.js").unlink()
        self.assertFailsWith("script.js")

    def test_missing_stylesheet_fails(self):
        (self.pkg / "style.css").unlink()
        self.assertFailsWith("style.css")

    def test_missing_inline_css_url_asset_fails(self):
        (self.pkg / "noise.png").unlink()
        self.assertFailsWith("noise.png")

    def test_missing_asset_in_linked_stylesheet_fails(self):
        (self.pkg / "style.css").write_text("body { background: url(gone.png); }\n")
        self.assertFailsWith("gone.png")

    def test_missing_image_element_source_fails(self):
        html = INDEX_HTML.replace("<canvas>", '<img src="badge.png?v=2"><canvas>')
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("badge.png")

    def test_missing_srcset_candidate_fails(self):
        html = INDEX_HTML.replace(
            "<canvas>", '<img src="noise.png" srcset="noise.png 1x, hi-res.png 2x"><canvas>'
        )
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("hi-res.png")

    def test_missing_object_data_fails(self):
        html = INDEX_HTML.replace("<canvas>", '<object data="scene.svg"></object><canvas>')
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("scene.svg")

    def test_missing_css_import_fails(self):
        (self.pkg / "style.css").write_text('@import "theme.css";\ncanvas { width: 100%; }\n')
        self.assertFailsWith("theme.css")

    def test_missing_asset_in_nested_css_import_fails(self):
        (self.pkg / "style.css").write_text("@import url(theme/base.css);\n")
        (self.pkg / "theme").mkdir()
        (self.pkg / "theme" / "base.css").write_text("body { background: url(../gone.png); }\n")
        self.assertFailsWith("gone.png")

    def test_css_import_in_inline_style_is_checked(self):
        html = INDEX_HTML.replace("<style>", "<style>@import 'inline.css';")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("inline.css")

    def test_srcset_data_uri_candidate_is_not_a_file(self):
        html = INDEX_HTML.replace(
            "<canvas>",
            '<img srcset="data:image/png;base64,AAAA 1x,noise.png 2x"><canvas>',
        )
        (self.pkg / "index.html").write_text(html)
        self.assertPasses()

    def test_import_inside_css_comment_is_still_checked(self):
        # Comments are scanned on purpose: skipping them risks hiding real references.
        (self.pkg / "style.css").write_text('/* @import "old.css"; */\ncanvas {}\n')
        self.assertFailsWith("old.css")

    def test_comment_marker_inside_css_string_does_not_hide_references(self):
        (self.pkg / "style.css").write_text(
            'a { background: url("noise.png?/*"); }\n'
            "b { background: url(gone.png); }\n"
            "/* trailing comment */\n"
        )
        self.assertFailsWith("gone.png")

    def test_comment_marker_inside_unquoted_url_does_not_hide_references(self):
        (self.pkg / "style.css").write_text(
            "a { background: url(noise.png?/*); }\n"
            "b { background: url(gone.png); }\n"
            "/* trailing comment */\n"
        )
        self.assertFailsWith("gone.png")

    def test_escaped_quote_outside_string_does_not_hide_references(self):
        (self.pkg / "style.css").write_text(
            '.a\\" {} b { content: "/*"; } c { background: url(gone.png); } /* x */\n'
        )
        self.assertFailsWith("gone.png")

    def test_escaped_paren_in_unquoted_url_does_not_hide_references(self):
        (self.pkg / "style.css").write_text(
            "a { background: url(noise.png\\)/*); } b { background: url(gone.png); } /* z */\n"
        )
        self.assertFailsWith("gone.png")

    def test_undecodable_stylesheet_is_reported_not_crashed(self):
        (self.pkg / "style.css").write_bytes(b"\xff\xfe body { background: url(gone.png); }")
        result = self.assertFailsWith("gone.png")
        self.assertNotIn("Traceback", result.stderr)

    def test_missing_css_import_without_space_fails(self):
        (self.pkg / "style.css").write_text('@import"min.css";canvas{width:100%}\n')
        self.assertFailsWith("min.css")

    def test_missing_link_imagesrcset_candidate_fails(self):
        html = INDEX_HTML.replace(
            "</head>", '<link rel="preload" as="image" imagesrcset="noise.png 1x, big.png 2x"></head>'
        )
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("big.png")

    def test_missing_quoted_css_url_with_parenthesis_fails(self):
        (self.pkg / "style.css").write_text('body { background: url("tex (1).png"); }\n')
        self.assertFailsWith("tex (1).png")

    def test_css_import_cycle_terminates(self):
        (self.pkg / "style.css").write_text('@import "other.css";\n')
        (self.pkg / "other.css").write_text('@import "style.css";\n')
        self.assertPasses()

    def test_file_url_reference_fails(self):
        html = INDEX_HTML.replace("lib.js", "file:///tmp/other.js")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("file: URL")

    def test_missing_texture_loaded_by_script_fails(self):
        (self.pkg / "script.js").write_text("let t = createTextureAsync('gone.png');\n")
        self.assertFailsWith("gone.png")

    def test_missing_asset_assigned_to_src_by_script_fails(self):
        (self.pkg / "script.js").write_text("const i = new Image();\ni.src = \"img/gone.png\";\n")
        self.assertFailsWith("img/gone.png")

    def test_missing_file_fetched_by_script_fails(self):
        (self.pkg / "script.js").write_text("fetch(`data/gone.json`);\n")
        self.assertFailsWith("data/gone.json")

    def test_script_loading_existing_asset_passes(self):
        (self.pkg / "script.js").write_text(
            "let t = createTextureAsync('noise.png');\nloadImage('./noise.png');\n"
        )
        self.assertPasses()

    def test_download_filename_in_script_is_not_an_asset(self):
        (self.pkg / "script.js").write_text("downloadURI('fluid.png', datauri);\n")
        self.assertPasses()

    def test_missing_asset_loaded_by_inline_script_fails(self):
        html = INDEX_HTML.replace("<canvas>", "<script>loadImage('missing.png');</script><canvas>")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("missing.png")

    def test_entity_encoded_remote_script_fails(self):
        html = INDEX_HTML.replace("lib.js", "https&#58;//cdn.example.com/x.js")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("external URL")

    def test_entity_encoded_file_url_fails(self):
        html = INDEX_HTML.replace("lib.js", "file&#58;///tmp/x.js")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("file: URL")

    def test_reference_outside_package_fails(self):
        (self.pkg.parent / "shared.js").write_text("var x;\n")
        html = INDEX_HTML.replace("lib.js", "../shared.js")
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("outside the package")

    def test_data_uris_and_fragments_are_not_files(self):
        html = INDEX_HTML.replace(
            "<canvas>",
            '<img src="data:image/png;base64,AAAA"><a href="#top">top</a><canvas>',
        )
        (self.pkg / "index.html").write_text(html)
        self.assertPasses()


class LicenseAndProvenanceTest(VerifierTestCase):
    def test_missing_license_fails(self):
        (self.pkg / "LICENSE").unlink()
        self.assertFailsWith("MIT license")

    def test_non_mit_license_fails(self):
        (self.pkg / "LICENSE").write_text("All rights reserved.\n")
        self.assertFailsWith("MIT license")

    def test_truncated_license_fails(self):
        truncated = MIT_LICENSE[: MIT_LICENSE.index("THE SOFTWARE IS PROVIDED")]
        (self.pkg / "LICENSE").write_text(truncated)
        self.assertFailsWith("MIT license")

    def test_altered_copyright_notice_fails(self):
        altered = MIT_LICENSE.replace("2017 Pavel Dobryakov", "2024 Someone Else")
        (self.pkg / "LICENSE").write_text(altered)
        self.assertFailsWith("MIT license")

    def test_license_line_wrapping_does_not_matter(self):
        (self.pkg / "LICENSE").write_text(" ".join(MIT_LICENSE.split()) + "\n")
        self.assertPasses()

    def test_provenance_naming_another_repository_fails(self):
        (self.pkg / "UPSTREAM.md").write_text(
            UPSTREAM.replace("PavelDoGreat/WebGL-Fluid-Simulation", "someone/fork")
        )
        self.assertFailsWith("Repository")

    def test_provenance_naming_another_commit_fails(self):
        (self.pkg / "UPSTREAM.md").write_text(
            UPSTREAM.replace("a2d292931f19d9b3b9f564e23e6c32729d2121c3", "0" * 40)
        )
        self.assertFailsWith("Commit")

    def test_missing_provenance_fails(self):
        (self.pkg / "UPSTREAM.md").unlink()
        self.assertFailsWith("UPSTREAM.md")

    def test_provenance_without_repository_fails(self):
        (self.pkg / "UPSTREAM.md").write_text(
            "Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3\n"
        )
        self.assertFailsWith("Repository")

    def test_provenance_with_short_commit_fails(self):
        (self.pkg / "UPSTREAM.md").write_text(
            "Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation\n"
            "Commit: a2d2929\n"
        )
        self.assertFailsWith("Commit")


class OfflineTest(VerifierTestCase):
    def append(self, name, text):
        path = self.pkg / name
        path.write_text(path.read_text() + text)

    def test_url_in_leading_license_comment_is_allowed(self):
        # The fixture's lib.js starts with a license header holding a URL.
        self.assertIn("http://example.com", (self.pkg / "lib.js").read_text())
        self.assertPasses()

    def test_url_in_leading_non_license_comment_fails(self):
        (self.pkg / "script.js").write_text(
            "/* not a license: https://example.invalid/promo */\nvar x = 1;\n"
        )
        self.assertFailsWith("external URL")

    def test_url_in_leading_comment_of_stylesheet_without_license_fails(self):
        (self.pkg / "style.css").write_text("/* theme from https://example.com/t */\ncanvas {}\n")
        self.assertFailsWith("external URL")

    def test_remote_url_in_script_fails(self):
        self.append("script.js", "window.open('https://example.com/app');\n")
        self.assertFailsWith("external URL")

    def test_url_in_line_comment_is_not_exempt(self):
        self.append("script.js", "// see https://example.com\n")
        self.assertFailsWith("external URL")

    def test_url_in_later_block_comment_is_not_exempt(self):
        self.append("script.js", "/* https://example.com */\n")
        self.assertFailsWith("external URL")

    def test_remote_script_in_html_fails(self):
        html = INDEX_HTML.replace(
            "</head>", '<script src="https://cdn.example.com/x.js"></script></head>'
        )
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("external URL")

    def test_protocol_relative_reference_fails(self):
        html = INDEX_HTML.replace("</head>", '<link rel="icon" href="//cdn.example.com/i.png"></head>')
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("external URL")

    def test_protocol_relative_url_in_script_string_fails(self):
        self.append("script.js", "new Image().src = '//cdn.example.com/x.png';\n")
        self.assertFailsWith("external URL")

    def test_line_comment_without_quote_is_not_a_url(self):
        self.append("script.js", "//console.log(img);\n")
        self.assertPasses()

    def test_unquoted_protocol_relative_css_url_in_unreferenced_stylesheet_fails(self):
        (self.pkg / "unused.css").write_text("body { background: url(//cdn.example.com/i.png); }\n")
        self.assertFailsWith("external URL")

    def test_file_url_in_script_fails(self):
        self.append("script.js", "fetch('file:///etc/hosts');\n")
        self.assertFailsWith("file: URL")

    def test_remote_import_in_stylesheet_fails(self):
        self.append("style.css", "@import url(https://fonts.example.com/f.css);\n")
        self.assertFailsWith("external URL")

    def test_unreferenced_script_is_scanned_too(self):
        (self.pkg / "extra.js").write_text("fetch('http://example.com');\n")
        self.assertFailsWith("extra.js")

    def test_google_analytics_call_fails(self):
        self.append("script.js", "ga('send', 'pageview');\n")
        self.assertFailsWith("analytics or promo")

    def test_gtag_call_fails(self):
        self.append("script.js", "gtag('config', 'G-XXXX');\n")
        self.assertFailsWith("analytics or promo")

    def test_promo_overlay_fails(self):
        html = INDEX_HTML.replace("<canvas>", '<div class="promo">Try the app!</div><canvas>')
        (self.pkg / "index.html").write_text(html)
        self.assertFailsWith("analytics or promo")


if __name__ == "__main__":
    unittest.main()

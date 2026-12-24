"""Tests for the wallpaper package verifier, run through its command line."""

import json
import pathlib
import re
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


def valid_properties():
    """One property of each supported type, shaped as Wallpaper Engine stores them."""
    return {
        "visual_style": {
            "order": 0,
            "text": "Visual Style",
            "type": "combo",
            "value": "silk-dye",
            "options": [
                {"label": "Silk Dye", "value": "silk-dye"},
                {"label": "Moonlit Silver", "value": "moonlit-silver"},
            ],
        },
        "flow_vitality": {
            "order": 1,
            "text": "Flow Vitality",
            "type": "slider",
            "min": 0,
            "max": 100,
            "value": 45,
            "fraction": False,
        },
        "initial_seed": {"order": 2, "text": "Initial Seed", "type": "textinput", "value": ""},
        "show_glow": {"order": 3, "text": "Glow", "type": "bool", "value": True},
        "tint": {"order": 4, "text": "Tint", "type": "color", "value": "1 0.5 0.25"},
    }


class PropertiesTest(VerifierTestCase):
    def set_general(self, general):
        manifest = json.loads((self.pkg / "project.json").read_text())
        manifest["general"] = general
        (self.pkg / "project.json").write_text(json.dumps(manifest))

    def set_properties(self, properties):
        self.set_general({"properties": properties})

    def change(self, name, **fields):
        properties = valid_properties()
        for key, value in fields.items():
            if value is None:
                properties[name].pop(key)
            else:
                properties[name][key] = value
        self.set_properties(properties)

    def test_package_without_properties_passes(self):
        self.assertPasses()

    def test_valid_properties_of_every_supported_type_pass(self):
        self.set_properties(valid_properties())
        self.assertPasses()

    def test_unsupported_property_type_fails(self):
        self.change("show_glow", type="checkbox")
        self.assertFailsWith('"show_glow"')

    def test_missing_property_type_fails(self):
        self.change("show_glow", type=None)
        self.assertFailsWith('"show_glow"')

    def test_general_that_is_not_an_object_fails(self):
        self.set_general(["properties"])
        self.assertFailsWith('"general"')

    def test_properties_that_are_not_an_object_fail(self):
        self.set_properties([valid_properties()["visual_style"]])
        self.assertFailsWith('"properties"')

    def test_property_that_is_not_an_object_fails(self):
        properties = valid_properties()
        properties["show_glow"] = True
        self.set_properties(properties)
        self.assertFailsWith('"show_glow"')

    def test_property_without_default_value_fails(self):
        self.change("initial_seed", value=None)
        self.assertFailsWith('"initial_seed" needs a default "value"')

    def test_combo_default_missing_from_options_fails(self):
        self.change("visual_style", value="neon-smoke")
        self.assertFailsWith('"visual_style" default "neon-smoke" is not one of its options')

    def test_combo_without_options_fails(self):
        self.change("visual_style", options=[])
        self.assertFailsWith('"visual_style" needs a non-empty "options" list')

    def test_combo_options_that_are_not_a_list_fail(self):
        self.change("visual_style", options={"label": "Silk Dye", "value": "silk-dye"})
        self.assertFailsWith('"visual_style" needs a non-empty "options" list')

    def test_combo_option_without_label_and_value_fails(self):
        self.change("visual_style", options=[{"label": "Silk Dye", "value": "silk-dye"}, {"value": "x"}])
        self.assertFailsWith('"visual_style" option 2 needs a "label" and a "value"')

    def test_combo_default_must_match_option_json_type(self):
        self.change("visual_style", value="1", options=[{"label": "One", "value": 1}])
        self.assertFailsWith('"visual_style" default "1" is not one of its options')

    def test_slider_default_above_max_fails(self):
        self.change("flow_vitality", value=101)
        self.assertFailsWith('"flow_vitality" needs numeric "min" <= "value" <= "max"')

    def test_slider_default_below_min_fails(self):
        self.change("flow_vitality", value=-1)
        self.assertFailsWith('"flow_vitality" needs numeric "min" <= "value" <= "max"')

    def test_slider_with_non_numeric_bound_fails(self):
        self.change("flow_vitality", max="100")
        self.assertFailsWith('"flow_vitality" needs numeric "min" <= "value" <= "max"')

    def test_slider_without_bounds_fails(self):
        self.change("flow_vitality", min=None)
        self.assertFailsWith('"flow_vitality" needs numeric "min" <= "value" <= "max"')

    def test_slider_default_at_a_bound_passes(self):
        self.change("flow_vitality", value=100)
        self.assertPasses()

    def test_bool_default_must_be_true_or_false(self):
        self.change("show_glow", value="true")
        self.assertFailsWith('"show_glow" default must be true or false')

    def test_textinput_default_must_be_a_string(self):
        self.change("initial_seed", value=7)
        self.assertFailsWith('"initial_seed" default must be a string')

    def test_color_default_must_be_three_numbers_from_0_to_1(self):
        for value in ("1 0.5", "1 0.5 2", "red", [1, 0.5, 0.25]):
            with self.subTest(value=value):
                self.change("tint", value=value)
                self.assertFailsWith('"tint" default must be three numbers from 0 to 1')

    def test_property_missing_text_label_fails(self):
        self.change("show_glow", text="   ")
        self.assertFailsWith('needs a non-empty "text" label')

    def test_property_with_non_contiguous_order_fails(self):
        self.change("show_glow", order=9)
        self.assertFailsWith('needs integer "order" 3')

    def test_slider_missing_boolean_fraction_fails(self):
        self.change("flow_vitality", fraction=None)
        self.assertFailsWith('needs boolean "fraction"')

    def test_integer_slider_with_float_bound_or_step_fails(self):
        self.change("flow_vitality", step=0.5)
        self.assertFailsWith('needs integer "step"')
        self.change("flow_vitality", value=45.5)
        self.assertFailsWith("needs integer bounds and default")

    def test_slider_with_non_positive_step_fails(self):
        self.change("flow_vitality", fraction=True, step=0)
        self.assertFailsWith('"step" must be a positive number')

    def test_valid_condition_referencing_combo_option_passes(self):
        self.change("flow_vitality", condition="visual_style.value != 'silk-dye'")
        self.assertPasses()

    def test_condition_referencing_unknown_property_fails(self):
        self.change("flow_vitality", condition="missing_prop.value == 'x'")
        self.assertFailsWith('references unknown property "missing_prop"')

    def test_condition_referencing_itself_fails(self):
        self.change("flow_vitality", condition="flow_vitality.value > 0")
        self.assertFailsWith("must not reference itself")

    def test_condition_comparing_combo_against_unknown_option_fails(self):
        self.change("flow_vitality", condition="visual_style.value == 'unknown-mode'")
        self.assertFailsWith("unknown option 'unknown-mode'")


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


class TaxonomyAndSharedSyncTest(unittest.TestCase):
    def setUp(self):
        tools_dir = str(VERIFIER.parent)
        if tools_dir not in sys.path:
            sys.path.insert(0, tools_dir)
        import sync_shared
        import verify_package

        self.sync_shared = sync_shared
        self.verify_package = verify_package

    def _valid_taxonomy_manifest(self):
        def combo(value, *others):
            return {"type": "combo", "value": value, "options": [{"value": v} for v in others or (value,)]}

        return self.sync_shared.label_settings(
            {
                "general": {
                    "properties": {
                        "section_look": {"type": "group"},
                        "color_palette": combo("rose-dusk"),
                        "section_motion": {"type": "group"},
                        "flow_vitality": {
                            "type": "slider", "min": 0, "max": 100, "step": 1, "fraction": False, "value": 45,
                        },
                        "dye_source": combo("soft-drops"),
                        "section_general": {"type": "group"},
                        "mouse_mode": combo("hover-drag", "hover-drag", "drag-only", "off"),
                        "power_mode": combo("balanced", "eco", "balanced", "high"),
                        "initial_seed": {"type": "textinput", "value": ""},
                    }
                }
            },
            self.sync_shared.load_settings_text(),
        )

    def test_valid_taxonomy_manifest_passes(self):
        problems = []
        self.verify_package.check_taxonomy_properties(self._valid_taxonomy_manifest(), problems)
        self.verify_package.check_properties(self._valid_taxonomy_manifest(), problems)
        self.assertEqual(problems, [])

    def _taxonomy_problems(self, order):
        manifest = self._valid_taxonomy_manifest()
        props = manifest["general"]["properties"]
        manifest["general"]["properties"] = {key: props[key] for key in order}
        problems = []
        self.verify_package.check_taxonomy_properties(manifest, problems)
        return "\n".join(problems)

    def test_taxonomy_fixes_how_the_panel_opens_continues_and_ends(self):
        order = list(self._valid_taxonomy_manifest()["general"]["properties"])
        self.assertEqual(self._taxonomy_problems(order), "")

        def swapped(a, b):
            keys = list(order)
            i, j = keys.index(a), keys.index(b)
            keys[i], keys[j] = keys[j], keys[i]
            return self._taxonomy_problems(keys)

        self.assertIn("to end with", swapped("power_mode", "initial_seed"))
        self.assertIn("docs/taxonomy.md order", swapped("power_mode", "initial_seed"))
        self.assertIn("to open with", swapped("section_look", "color_palette"))
        self.assertIn('"flow_vitality" first', swapped("flow_vitality", "dye_source"))
        self.assertIn("docs/taxonomy.md order", swapped("color_palette", "dye_source"))
        self.assertIn("exactly the headings", self._taxonomy_problems([k for k in order if k != "section_motion"]))

    def test_taxonomy_places_every_key(self):
        manifest = self._valid_taxonomy_manifest()
        manifest["general"]["properties"]["made_up"] = {"type": "bool", "value": False}
        problems = []
        self.verify_package.check_taxonomy_properties(manifest, problems)
        self.assertTrue(any('"made_up" has no place' in p for p in problems), problems)

    def test_a_heading_takes_no_value_and_needs_words(self):
        manifest = self._valid_taxonomy_manifest()
        manifest["general"]["properties"]["section_look"].update(value=True, text=" ")
        problems = []
        self.verify_package.check_properties(manifest, problems)
        self.assertTrue(any("is a heading" in p for p in problems), problems)
        self.assertTrue(any('needs a non-empty "text" label' in p for p in problems), problems)

    def test_labels_follow_from_keys_and_values_alone(self):
        token = self.sync_shared.token_for
        self.assertEqual(token("power_mode"), "ui_pw_power_mode")
        self.assertEqual(token("flow_pattern", "gentle-figure-8-drift"), "ui_pw_flow_pattern_gentle_figure_8_drift")
        manifest = self._valid_taxonomy_manifest()
        table = self.sync_shared.load_settings_text()
        self.assertEqual(self.sync_shared.label_settings(manifest, table), manifest)
        general = manifest["general"]
        self.assertEqual(general["localization"]["zh-chs"]["ui_pw_power_mode_eco"], "省电")
        self.assertEqual(set(general["localization"]["zh-chs"]), set(general["localization"]["en-us"]))
        general["properties"]["made_up"] = {"type": "bool", "value": False}
        with self.assertRaisesRegex(KeyError, "ui_pw_made_up has no zh-chs text"):
            self.sync_shared.label_settings(manifest, table)

    def test_a_hand_edited_label_or_translation_is_reported(self):
        def check(edit):
            manifest = self._valid_taxonomy_manifest()
            edit(manifest["general"])
            with tempfile.TemporaryDirectory() as tmp:
                (pathlib.Path(tmp) / "project.json").write_text(json.dumps(manifest), encoding="utf-8")
                return self.sync_shared.check_settings_text(tmp)

        self.assertEqual(check(lambda general: None), [])
        for edit in (
            lambda general: general["properties"]["power_mode"].update(text="Power Mode"),
            lambda general: general["properties"]["power_mode"]["options"][0].update(label="Eco"),
            lambda general: general["localization"]["zh-chs"].update(ui_pw_power_mode="功耗"),
            lambda general: general.pop("localization"),
        ):
            self.assertIn("differ from shared/settings-text.json", check(edit)[0])
        self.assertIn(
            "has no zh-chs text",
            check(lambda general: general["properties"].update(made_up={"type": "bool", "value": True}))[0],
        )

    def test_settings_text_is_complete_short_and_used(self):
        """docs/taxonomy.md, section 5: both languages, short names, hints only under wide rows."""
        table = self.sync_shared.load_settings_text()
        self.assertEqual(tuple(table), self.sync_shared.SETTINGS_LANGUAGES)
        self.assertEqual(list(table["zh-chs"]), list(table["en-us"]))
        used, hintable, choices = set(), set(), {}
        for name in self.sync_shared.SHARED_TARGETS:
            manifest = json.loads((VERIFIER.parents[1] / "wallpapers" / name / "project.json").read_text(encoding="utf-8"))
            for key, prop in manifest["general"]["properties"].items():
                used.add(prop["text"])
                if prop["type"] in ("slider", "textinput"):
                    hintable.add(prop["text"])
                for option in prop.get("options", []):
                    used.add(option["label"])
                    choices.setdefault(prop["text"], set()).add(option["label"])
        self.assertEqual(set(table["zh-chs"]) - used, set(), "unused tokens")
        limits = {"zh-chs": (8, 24), "en-us": (20, 60)}
        for language, texts in table.items():
            name_limit, hint_limit = limits[language]
            for token, text in texts.items():
                with self.subTest(language=language, token=token):
                    match = re.fullmatch(r"([^<>]+)(?:<br><small>([^<>]+)</small>)?", text)
                    self.assertIsNotNone(match, text)
                    self.assertLessEqual(len(match.group(1)), name_limit)
                    if match.group(2):
                        self.assertIn(token, hintable)
                        self.assertLessEqual(len(match.group(2)), hint_limit)
            for name, options in choices.items():
                self.assertEqual(len({texts[option] for option in options}), len(options), name)

    def test_taxonomy_requires_slider_step_and_standard_mouse_and_power_options(self):
        manifest = self._valid_taxonomy_manifest()
        props = manifest["general"]["properties"]
        props["flow_vitality"].pop("step")
        props["power_mode"]["value"] = "high"
        problems = []
        self.verify_package.check_taxonomy_properties(manifest, problems)
        self.assertTrue(any('slider must declare "step"' in p for p in problems), problems)
        self.assertTrue(any('"power_mode" must offer' in p for p in problems), problems)

    def test_allowlisted_secondary_upstream_registry_is_supported(self):
        alt_repo = "https://github.com/example/Second-Physics-Solver"
        alt_sha = "b" * 40
        alt_license = "MIT License\n\nCopyright (c) 2026 Example Author\n\nPermission is hereby granted."
        registry = dict(self.verify_package.ALLOWED_UPSTREAMS)
        registry[alt_repo] = {"commits": (alt_sha,), "license": alt_license}

        with tempfile.TemporaryDirectory() as tmp:
            pkg_dir = pathlib.Path(tmp) / "alt-pkg"
            pkg_dir.mkdir()
            pkg = write_valid_package(pkg_dir)
            (pkg / "UPSTREAM.md").write_text(f"Repository: {alt_repo}\nCommit: {alt_sha}\n")
            (pkg / "LICENSE").write_text(alt_license)
            self.assertEqual(self.verify_package.verify(pkg, allowed_upstreams=registry), [])
            self.assertNotEqual(self.verify_package.verify(pkg), [])

    def test_repository_shared_modules_and_packages_have_zero_drift(self):
        self.assertEqual(self.sync_shared.check_all(), [])
        wallpapers = VERIFIER.parents[1] / "wallpapers"
        for pkg in sorted(p for p in wallpapers.iterdir() if p.is_dir()):
            with self.subTest(package=pkg.name):
                self.assertEqual(self.verify_package.verify(pkg), [])


if __name__ == "__main__":
    unittest.main()

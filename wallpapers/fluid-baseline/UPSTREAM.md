# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

## Vendored files

Copied from the commit above:

- `index.html` (adapted, see below)
- `script.js` (adapted, see below)
- `dat.gui.min.js` (dat.GUI, Apache License 2.0, notice kept in the file header; unchanged)
- `LDR_LLL1_0.png` (dithering texture; unchanged)
- `LICENSE` (unchanged)

`preview.jpg` is upstream `screenshot.jpg` downscaled to 640x320.

Not vendored: `README.md`, `.github/FUNDING.yml`, `.DS_Store`, `logo.png`,
`screenshot.jpg`, `promo_back.png`, `app_badge.png`, `gp_badge.png`, `iconfont.ttf`.

## Local changes

The fluid solver, GLSL shaders, default `config` values and pointer
interaction are unchanged. The only changes are:

- `index.html`: removed the Google Analytics snippet, the mobile app overlay
  and its styles, the `og:url`/`og:image` tags, the `logo.png` icon links, and
  the icon font and styles used only by the removed link buttons.
- `script.js`: removed the mobile app overlay code, every analytics call, and
  the Github/Twitter/Discord/app link buttons in the dat.GUI panel.
- `script.js`: `startGUI()` now runs only when the page is opened with
  `?debug=1`, which also logs one startup line with the WebGL version,
  physical canvas size and device pixel ratio.
- Added `project.json` (web wallpaper manifest), `preview.jpg` and this file.

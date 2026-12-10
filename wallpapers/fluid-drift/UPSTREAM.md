# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

`Fluid Drift` is derived from the same pinned upstream commit as the frozen
Stage 1 `fluid-baseline` package and the Stage 2 `fluid-flow` package, which
both stay unchanged beside it. It shares no files with them at run time.

## Files from upstream

- `LICENSE` (unchanged)
- `LDR_LLL1_0.png` (dithering texture; unchanged)
- `gl.js` and `solver.js` are derived from upstream `script.js` (by way of
  `fluid-flow`'s copies) and keep its MIT notice at the top.

Not used: `dat.gui.min.js` and the dat.GUI panel, the `?debug=1` switch, the
dye field and its display shader, bloom, sunrays, the screenshot capture,
keyboard shortcuts and the random rainbow colours.

## Fluid Drift customizations

Colour belongs to two persistent, immiscible pigments (liquid marbling)
instead of decaying dye. The medium, its parameters, the disturbance patterns
and the host controls are the ones habit accepted on the ticket #18
prototype (Candidate B, Immiscible Dual-Phase Liquid Marbling).

- **Layout**: plain scripts loaded in order by `index.html` (no modules,
  bundler or build step): `host-bridge.js`, `controller.js`, `palettes.js`,
  `gl.js`, `solver.js`, `medium.js`, `display.js`, `main.js`.
- **Simulation State Controller** (`controller.js`, new): pure JavaScript with
  no WebGL. Seeded generators; four cyclic disturbance patterns (Twin-Vortex
  Reversal, Tidal Shear Drift, Breeze Sweeps, Multi-Cell Breathing) and
  Random Cycle, with 20 s crossfades that never clear the medium; Flow
  Vitality; three-way pointer gating; the medium's per-pigment cohesion,
  coverage targets, proportional-integral growth control on the coverage
  readings, and a re-seed safety net; and the `applyUserProperties` rules
  (only `initial_seed` restarts). Each step returns
  `{ clear, layout, field, splats, medium }`.
- **Solver** (`solver.js`): the upstream velocity passes unchanged in
  substance, with calmer constants (velocity dissipation 0.5, vorticity 8;
  upstream 0.2 and 30), no dye field, a splat pass that applies up to eight
  pointer impulses at once, a Driving Field force pass (the curl of the
  controller's stream function under a smooth four-edge envelope) before
  curl and projection, and framebuffers disposed when a resize replaces them.
- **WebGL plumbing** (`gl.js`): as in `fluid-flow` (half-float linear
  filtering on WebGL 2, disposable formats, framebuffers and shaders), plus a
  32-bit float render-target probe for the phase field and an RGBA8 format
  for read-back.
- **Marbling medium** (`medium.js`, new): a two-pigment phase field on a grid
  that follows the display (0.55 x its shorter side, 448 to 960 texels),
  RGBA32F where renderable and RGBA16F otherwise, sampled with NEAREST
  filtering and manual bilinear interpolation. Each step advects both
  pigments by RK2 through the same velocity, then relaxes them in explicitly
  stable substeps (Allen-Cahn style phase separation, immiscibility, growth
  toward the coverage targets weighted toward thin ribbons, calm walls and
  re-seed drops). A box-averaged RGBA8 reading of the mean coverage is read
  back every 0.2 s, asynchronously on WebGL 2.
- **Display** (`display.js`, new): two-tone colour with a hue split that
  blends where the pigments meet, lighter rims and deeper interiors, a soft
  sheen, a highlight shoulder and blue-noise dithering.
- **Palettes** (`palettes.js`, new): Rose & Lavender Dusk (default), Rose &
  Champagne, Aurora Teal & Violet, Ember Amber & Crimson, Moonlit Silver &
  Ice, crossfading over 1.5 s.
- **Host** (`host-bridge.js`, as in `fluid-flow`; `project.json`): the nine
  `general.properties` controls and a `wallpaperPropertyListener` registered
  synchronously in global scope.
- **Pointer**: hover and drag anywhere on the page, gated by `mouse_mode`;
  velocity only, no pigment; touch input is not handled.
- Added `project.json`, `preview.jpg` (a 640x320 capture of Fluid Drift in
  Rose & Lavender Dusk) and this file.

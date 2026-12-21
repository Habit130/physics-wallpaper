# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

`Fluid Drift` is the Stage 2 marbling wallpaper, upgraded in Stage 3 for
long-running energy efficiency, pause pacing and WebGL recovery. It is derived
from the same pinned upstream commit as the frozen Stage 1 `fluid-baseline`
package and the Stage 2/3 `fluid-flow` package, which stay unchanged beside
it. It shares no files with them at run time.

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
  bundler or build step): `host-bridge.js`, `controller-core.js`,
  `controller.js`, `palettes.js`, `gl.js`, `solver.js`, `medium.js`,
  `display.js`, `page-shell.js`, `main.js` (`host-bridge.js`,
  `controller-core.js`, `gl.js` and `page-shell.js` are synchronized from
  `shared/` via `tools/sync_shared.py`).
- **Simulation State Controller** (`controller.js`, new): pure JavaScript with
  no WebGL. Seeded generators; four cyclic disturbance patterns (Twin-Vortex
  Reversal, Tidal Shear Drift, Breeze Sweeps, Multi-Cell Breathing) and
  Random Cycle, with 20 s crossfades that never clear the medium; Flow
  Vitality; three-way pointer gating; the medium's per-pigment cohesion,
  coverage targets, proportional-integral growth control on the coverage
  readings, and a re-seed safety net; and the `applyUserProperties` rules
  (only `initial_seed` restarts; `power_mode` changes in place). Each step
  returns `{ clear, layout, field, splats, medium }`; `tick(nowMs)` is the
  pacing gate the page loop steps through.
- **Solver** (`solver.js`): the upstream velocity passes unchanged in
  substance, with calmer constants (velocity dissipation 0.5, vorticity 8;
  upstream 0.2 and 30), no dye field, a splat pass that applies up to eight
  pointer impulses at once, a Driving Field force pass (the curl of the
  controller's stream function under a smooth four-edge envelope) before
  curl and projection, and framebuffers disposed when a resize replaces them.
  It accepts Power Mode quality budgets at creation and through `setQuality`.
- **WebGL plumbing** (`gl.js`): as in `fluid-flow` (half-float linear
  filtering on WebGL 2, disposable formats, framebuffers and shaders), plus a
  32-bit float render-target probe for the phase field and an RGBA8 format
  for read-back. Double-framebuffer resize also reallocates and copies when
  only the format changes.
- **Marbling medium** (`medium.js`, new): a two-pigment phase field on a grid
  that follows the display and the active Power Mode profile (High: 0.55 x
  its shorter side, 448 to 960 texels), RGBA32F where the profile prefers
  float and it is renderable, RGBA16F otherwise, sampled with NEAREST
  filtering and manual bilinear interpolation. Each step advects both
  pigments by RK2 through the same velocity, then relaxes them in explicitly
  stable substeps (Allen-Cahn style phase separation, immiscibility, growth
  toward the coverage targets weighted toward thin ribbons, calm walls and
  re-seed drops). A box-averaged RGBA8 reading of the mean coverage is read
  back at the profile's interval (0.2 s in High), asynchronously on WebGL 2.
  `setQuality` cancels any in-flight readback before reallocating, and copies
  the phase picture across grid and format changes.
- **Display** (`display.js`, new): two-tone colour with a hue split that
  blends where the pigments meet, lighter rims and deeper interiors, a soft
  sheen, a highlight shoulder and blue-noise dithering.
- **Palettes** (`palettes.js`, new): Rose & Lavender Dusk (default), Rose &
  Champagne, Aurora Teal & Violet, Ember Amber & Crimson, Moonlit Silver &
  Ice, crossfading over 1.5 s.
- **Host** (`host-bridge.js`, as in `fluid-flow`; `project.json`): the ten
  `general.properties` controls and a `wallpaperPropertyListener` registered
  synchronously in global scope, buffering `applyUserProperties`,
  `applyGeneralProperties` and `setPaused` deliveries in arrival order.
- **Pointer**: hover and drag anywhere on the page, gated by `mouse_mode`;
  velocity only, no pigment; touch input is not handled.
- Added `project.json`, `preview.jpg` (a 640x320 capture of Fluid Drift in
  Rose & Lavender Dusk) and this file.

## Stage 3 customizations

- **Power Mode** (`project.json`, `controller.js`): a tenth combo control,
  `power_mode` (`Eco` / `Balanced` / `High`, default `Balanced`), appended
  after the nine Stage 2 controls. The controller's exported `POWER_PROFILES`
  map each mode to its frame-rate cap, canvas DPR cap, simulation resolution,
  pressure iterations, phase-grid scale and texel clamp, phase-storage
  preference and mass-readback interval (High keeps the pre-Stage-3 budgets
  and imposes no caps). Switching applies live in place: it never restarts
  the evolution, never clears the marbling field, and only `initial_seed`
  still restarts. The relaxation stability bound (`max(gA, gB) * h <= 0.09`)
  is unchanged across profiles and frame rates.
- **Frame pacing, host cap and pause** (`controller.js`, `host-bridge.js`,
  `main.js`): the bridge also buffers `applyGeneralProperties` (the host FPS
  cap; 0/false/null clears it, invalid values are ignored) and `setPaused`
  deliveries in arrival order. The controller resolves the effective FPS as
  the lower of the Power Mode and host caps and gates frames through
  `tick(nowMs)` with a small vsync tolerance, clamping `dt` to 1/30 s. While
  the host pause, `document.hidden`, or a lost WebGL context is active, the
  page schedules no animation frame, steps nothing, advances no clock
  (Auto-Rotate, growth integral, starvation and drops included), polls no
  readback and runs no GPU pass; resuming resets the frame clock.
  Visible-pointer inactivity never downclocks, and Flow Vitality 0 stays
  interactive. The initial `document.hidden` snapshot is not seeded, and
  once the host has delivered properties its `setPaused` is the pause
  authority: a desktop wallpaper WebView reports hidden for as long as it
  is displayed on the desktop, and seeding or obeying that report would
  leave the applied wallpaper permanently black.
- **Live GPU quality** (`gl.js`, `solver.js`, `medium.js`): the context is
  requested with the `low-power` power preference, the canvas resize honours
  the profile DPR cap, and the solver and medium accept quality budgets at
  creation and through `setQuality`, resizing and disposing framebuffers
  only when their dimensions actually change and keeping the live velocity
  and phase fields across a switch, including `RGBA16F` <-> `RGBA32F`. The
  medium cancels any in-flight PBO/fence readback before reallocating.
- **Context-loss recovery** (`main.js`, `controller.js`): on
  `webglcontextlost` the page prevents the default loss, halts the loop and
  drops its GPU references (and with them any pending readback handle)
  without disposing them on the dead context. On `webglcontextrestored` it
  rebuilds the WebGL services, solver, medium and display at the active
  profile and canvas size; the controller clears once, re-laying the phase
  field from the current seeded layout and targets, and resumes the same
  settings, palette, pattern and evolution, with no overlay.

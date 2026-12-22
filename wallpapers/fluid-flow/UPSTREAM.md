# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

`Fluid Flow` is the Stage 2 wallpaper, upgraded in Stage 3 for long-running
energy efficiency, pause pacing and WebGL recovery. It is derived from the
same pinned upstream commit as the frozen Stage 1 `fluid-baseline` package,
which stays unchanged beside it.

## Files from upstream

- `LICENSE` (unchanged)
- `LDR_LLL1_0.png` (dithering texture; unchanged)
- `gl.js`, `solver.js` and `silk-dye.js` are derived from upstream `script.js`
  and keep its MIT notice at the top.

Not used: `dat.gui.min.js` and the dat.GUI panel, the `?debug=1` switch, the
sunrays pass, the screenshot capture, keyboard shortcuts and the random
rainbow colours.

## Stage 2 customizations

- **Layout**: the single upstream script is split into plain scripts loaded in
  order by `index.html` (no modules, bundler or build step):
  `host-bridge.js`, `controller-core.js`, `controller.js`, `palettes.js`,
  `gl.js`, `solver.js`, `renderers.js`, `silk-dye.js`, `page-shell.js`,
  `main.js`. Cross-cutting runtime modules are synchronized from `shared/` via
  `tools/sync_shared.py`; `lightning.js` is omitted so `Fluid Flow` carries no
  point-sprite discharge shaders.
- **Simulation State Controller** (`controller.js`, new): pure JavaScript with
  no WebGL. Seeded generators, Random Cycle and five cyclic flow presets,
  timed crossfade rotation, Blank Start ignition, Flow Vitality, three-way
  pointer gating and the `applyUserProperties` rules. Each step returns
  `{ clear, field, splats }`. `field` describes the Driving Field: analytic
  stream-function primitives (Gaussian lobes, cell modes, a ring current and
  a double gyre) that evolve slowly and aperiodically, one structure per
  preset. `splats` are pointer impulses and Dye Replenishment drops: sparse,
  soft, dye-only drops that fade in over 0.32 s away from the walls. There
  are no point emitters.
- **Solver** (`solver.js`): the upstream passes unchanged in substance, with
  calmer constants (density dissipation 0.12, velocity dissipation 0.5,
  vorticity 8; upstream 1, 0.2 and 30). It adds:
  - a Driving Field force pass, new in GLSL ES 1.00. It adds the curl of the
    controller's stream function, with a smooth four-edge envelope in
    isotropic physical coordinates, after the splats and before curl and
    projection;
  - a dye dissipation floor of at least 0.08 that rises with the frame rate,
    so half-float dye never stops decaying;
  - a splat pass that applies up to eight splats at once and skips the
    velocity or dye pass when a batch does not touch it;
  - a palette-free dye field (red = density, green = density x hue);
  - framebuffers that are disposed when a resize replaces them.
- **WebGL plumbing** (`gl.js`): on WebGL 2, half-float fields use linear
  filtering without asking for an extension (upstream required the 32-bit
  float one and otherwise sampled nearest); format probes, framebuffers,
  fragment shaders and the dithering texture can all be freed. Every program
  binds `aPosition` to attribute 0.
- **Renderers** (`renderers.js`, new): a registry keyed by renderer id; a
  renderer reads the solver's fields through read-only views and owns its
  own framebuffers.
- **Silk Dye** (`silk-dye.js`): replaces the upstream display shader with
  palette mapping, filmic exposure and toe, silk relief shading with a faint
  sheen, a palette-tinted glow from the upstream bloom chain, a highlight
  shoulder, and blue-noise dithering on every frame.
- **Palettes** (`palettes.js`, new): Rose Dusk Pink (default), Aurora
  Cyan-Violet, Abyssal Bioluminescence, Amber Ember and Moonlit Silver.
- **Host** (`host-bridge.js`, new; `project.json`): the eight
  `general.properties` controls (`color_palette`, `dye_source`, `flow_pattern`,
  `initial_seed`, `flow_vitality`, `auto_rotate`, `mouse_mode`, `power_mode`)
  and a `wallpaperPropertyListener` registered synchronously in global scope.
  Under `docs/taxonomy.md`, forced-dissipative Turbulence and Lightning live in
  the separate `wallpapers/fluid-storm` package while sharing byte-identical
  copies of `gl.js`, `host-bridge.js`, `palettes.js`, `renderers.js`,
  `silk-dye.js` and `solver.js`.
- **Pointer**: hover and drag anywhere on the page, gated by `mouse_mode`;
  touch input is not handled.
- Added `project.json`, `preview.jpg` (a 640x320 capture of Fluid Flow's
  Twin-Vortex Orbit in Rose Dusk Pink) and this file.

## Stage 3 customizations

- **Power Mode** (`project.json`, `controller.js`): a seventh combo control,
  `power_mode` (`Eco` / `Balanced` / `High`, default `Balanced`), appended
  after the six Stage 2 controls. The controller's exported `POWER_PROFILES`
  map each mode to its frame-rate cap, canvas DPR cap, simulation and dye
  resolutions, pressure iterations, and bloom resolution and iterations
  (High keeps the pre-Stage-3 budgets and imposes no caps). Switching applies
  live in place: it never restarts the evolution, and only `initial_seed` or
  `flow_pattern` still do.
- **Frame pacing, host cap and pause** (`controller.js`, `host-bridge.js`,
  `main.js`): the bridge also buffers `applyGeneralProperties` (the host FPS
  cap; 0/false/null clears it, invalid values are ignored) and `setPaused`
  deliveries in arrival order. The controller resolves the effective FPS as
  the lower of the Power Mode and host caps and gates frames through
  `tick(nowMs)` with a small vsync tolerance, clamping `dt` to 1/30 s. While
  the host pause, `document.hidden`, or a lost WebGL context is active, the
  page schedules no animation frame, steps nothing, advances no clock, and
  runs no GPU pass; resuming resets the frame clock. Visible-pointer
  inactivity never downclocks, and Flow Vitality 0 stays interactive.
- **Live GPU quality** (`gl.js`, `solver.js`, `silk-dye.js`, `renderers.js`):
  the context is requested with the `low-power` power preference, the canvas
  resize honours the profile DPR cap, and the solver and Silk Dye renderer
  accept quality budgets at creation and through `setQuality`, resizing and
  disposing framebuffers only when their dimensions actually change and
  keeping the live dye and velocity fields across a switch.
- **Context-loss recovery** (`main.js`, `controller.js`): on
  `webglcontextlost` the page prevents the default loss, halts the loop and
  drops its GPU references without disposing them on the dead context. On
  `webglcontextrestored` it rebuilds the WebGL services, solver and renderer
  at the active profile and canvas size; the controller clears the fresh
  fields once and resumes the same settings, palette, pattern and evolution
  (or stays dormant in an unawakened Blank Start), with no overlay.

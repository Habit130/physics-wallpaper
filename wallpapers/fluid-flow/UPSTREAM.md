# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

`Fluid Flow` is the Stage 2 wallpaper. It is derived from the same pinned
upstream commit as the frozen Stage 1 `fluid-baseline` package, which stays
unchanged beside it.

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
  `host-bridge.js`, `controller.js`, `palettes.js`, `gl.js`, `solver.js`,
  `renderers.js`, `silk-dye.js`, `particle-trails.js`, `liquid-ripples.js`,
  `main.js`.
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
  binds `aPosition` to attribute 0; a 32-bit float format (`formatPrecise`,
  falling back to half float) serves renderer state such as particle
  positions; `drawArrays` draws a renderer's own vertex buffer and restores
  the full-screen quad.
- **Renderers** (`renderers.js`, new): a registry keyed by `visual_mode`; a
  renderer reads the solver's fields through read-only views and owns its
  own framebuffers.
- **Silk Dye** (`silk-dye.js`): replaces the upstream display shader with
  palette mapping, filmic exposure and toe, silk relief shading with a faint
  sheen, a palette-tinted glow from the upstream bloom chain, a highlight
  shoulder, and blue-noise dithering on every frame.
- **Flow-Field Particle Trails** (`particle-trails.js`, new; no upstream
  code): GPU particles in a float state texture, advected by the live
  velocity with a midpoint step, each drawing a one-pixel segment into a
  half-float trail buffer that fades with a fixed time constant. Lit by local
  flow speed, faded over each particle's lifespan, tinted by the palette.
- **Liquid Surface Ripples** (`liquid-ripples.js`, new; no upstream code): a
  height field from the smoothed dye and a broad Bernoulli-like speed dip,
  eased over time, lit with softened Fresnel against a dim palette-tinted sky
  and two broad specular lobes.
- **Palettes** (`palettes.js`, new): Rose Dusk Pink (default), Aurora
  Cyan-Violet, Abyssal Bioluminescence, Amber Ember and Moonlit Silver.
- **Host** (`host-bridge.js`, new; `project.json`): the seven
  `general.properties` controls and a `wallpaperPropertyListener` registered
  synchronously in global scope.
- **Pointer**: hover and drag anywhere on the page, gated by `mouse_mode`;
  touch input is not handled.
- Added `project.json`, `preview.jpg` (a 640x320 capture of Fluid Flow's
  Twin-Vortex Orbit in Rose Dusk Pink) and this file.

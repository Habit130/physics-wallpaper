# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Clearwater is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `hockney`).

## Model

Lengths are in shorter screen sides.

- Ripples obey the damped wave equation h_tt = c^2 lap h - k h_t on 192, 256 or
  320 cells per shorter side, stepped 180 times a second with c = 0.26 and
  k = 0.55. A small viscosity removes waves of a few cells, which the grid
  cannot carry at the right speed. Raindrops and the pointer press volume-free
  dents into it. Waves fade out in a margin beyond the screen instead of
  reflecting.
- The swell is 18 sine waves with the deep-water dispersion w^2 = g k. The
  controller advances their phases, so precision holds over long runs.
- Sunlight on the floor uses the area method known from Evan Wallace's WebGL
  Water, written here from scratch: a grid of rays is moved to where refraction
  lands it, and each cell is as bright as it was squeezed. Overlapping folds
  add up. The bend is 0.25 of the surface slope times the depth, the small-angle
  form of Snell's law for n = 1.33.
- Colours fade with depth by exponential absorption, red first.

## Artistic choices

The eye looks straight down while the sun slants in, so each sees the surface
through a different spot. The view bends 0.6 times as much as the light, to keep
the floor readable. Gravity, wave speed and depth are chosen for a calm screen,
not one physical scale. The sun's slant shifts the swell but not the ripples.
Palettes set light, absorption, scatter and sky together.

## Runtime

WebGL 2 with EXT_color_buffer_float is required. Eco runs at 30 FPS and 1x DPR,
Balanced at 30 FPS and up to 1.5x, rising to 60 while the pointer makes waves,
and High at 60 FPS and up to 2x. Resizing or changing quality smooths out
ripples in progress; the swell carries on.

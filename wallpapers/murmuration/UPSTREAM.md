# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Murmuration is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `starling`, flock size 60, 3 s).

## Model

Lengths are metres; the screen is 100 m tall at the flock's mean distance.

- Each bird follows the rules of the StarDisplay model (Hildenbrandt, Carere and
  Hemelrijk 2010), written here from scratch and simplified: it minds its seven
  nearest neighbours, as Ballerini et al. (2008) measured in real flocks, keeps
  1.15 m apart, matches their heading and closes up, at 7 to 22 m/s.
- The flock steps 30 times a second on the CPU and the picture moves smoothly
  between two steps. Neighbours are found on a 1.6 m grid and refreshed every
  sixth step. One unit of flock size is 60 birds.
- A falcon crosses the flock about every 40 seconds at the default speed. Birds
  within 15 m flee and hold their place in the flock less firmly. The pointer
  does the same along the whole line of sight.

## Artistic choices

Real flocks shape themselves; this one is led. Every bird has a place along a
winding path, a little earlier or later than its neighbours and to one side, so
the flock stretches into ribbons, folds and gathers without leaving the screen.
`cohesion` shortens that ribbon. Birds are drawn larger than life, and their
reflection is flattened to fit the water. Sky, land, water and reeds are
procedural.

## Runtime

WebGL 2 with EXT_color_buffer_float is required. The flock is the same in every
mode. Eco runs at 30 FPS and 1x DPR, Balanced at 30 FPS and up to 1.5x, rising to
60 while the pointer scares birds, and High at 60 FPS and up to 2x. The clouds are
a quarter-size image redrawn only when they have drifted, and the outlines of
the land are computed once per window size.

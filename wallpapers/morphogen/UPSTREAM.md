# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Morphogen is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `turing`, speed 60, 28 s).

## Model

- The sheet obeys the Gray-Scott equations u_t = lap u - u v^2 + F (1 - u) and
  v_t = lap v / 2 + u v^2 - (F + k) v, with the usual nine-point Laplacian and
  a time step of 1. At pattern size 100 a shorter side holds 330 cells.
- `growth_pattern` picks feed and kill rates that give spots, a maze or coral,
  after Pearson (1993), "Complex Patterns in a Simple System". The default
  wanders between the three over several minutes.
- The kill rate also differs gently from place to place, and that map drifts,
  so neighbouring regions show different textures and never set for good.
- A new sprout appears every 5 to 13 seconds at the default speed. It hardly
  shows on a full sheet and brings a bare one back to life.
- At speed 0 the reaction still runs for 40 seconds after a start or a change
  of pattern, size or screen shape (longer for sizes below 100), until the sheet
  is full, and for 8 seconds after a touch, until it has healed.

## Artistic choices

The height of the relief is the second chemical, passed through a flat-topped
profile and lit from the upper left. The shadow beside each wall is a single
offset sample, not traced. Palettes imitate glazed and unglazed clay.

## Runtime

WebGL 2 with EXT_color_buffer_float is required; the reaction is stored in
32-bit floats because half floats round slow growth away. The simulated cells
and pace are the same in every mode. Eco runs at 30 FPS and 1x DPR, Balanced at
30 FPS and up to 1.5x, rising to 60 after a touch, and High at 60 FPS and up to
2x. Changing `pattern_size` or the aspect ratio copies the picture cell by cell into
the middle of the new grid, so growth lives on at its new size, and plants new
dots in the part that was not there before.

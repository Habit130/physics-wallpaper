# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Aurelia is a self-contained WebGL 2 wallpaper. The full-screen triangle,
shader and target helpers in `gl2.js` derive from upstream via Fluid
Vorticity and retain the MIT notice. That file, `host-bridge.js`,
`controller-core.js` and `page-shell.js` are copied from `shared/` by
`tools/sync_shared.py`. The swimming model, meshes and lighting are
original. No images, recordings, libraries or network requests are needed
at runtime. The preview is a 1024 × 576 browser capture at 4.5 seconds
with seed `lumen` and otherwise default settings.

## Motion

The camera follows a group of jellyfish. Each animal has its own stroke
phase, rate, roll, tilt and drift. Bell contraction drives a short surge.
Each of 24 inextensible links rotates on a damped torsional spring, driven
by the preceding link, the stroke and two scales of oscillating current.
The controller integrates angular velocity and then angle at 60 Hz of
scene time. One length unit is the animal's relaxed bell radius. Positions
are reconstructed from the angles. This is a stylised animation with
prescribed currents and swimming paths, without hydrodynamic feedback.

A light wave travels at 0.55 view heights per scene second. Each bell's
arrival time is computed at emission, so resizing cannot retrigger it.
Light then travels down the tissue and tentacles. Up to four waves and
twelve recent pointer samples excite the plankton. At the default
frequency a first wave starts after 5–9 seconds, then every 16–30 seconds.
A click adds a wave without changing the automatic schedule. Speed 40
is real time. At zero the scene and interactions freeze together.

## Light and cost

`medusa.js` builds each bell from a deforming scalloped surface. The
four folded arms and tapered filaments share the moving spine. WebGL 2
instancing reuses a single grid per shape and detail level. `display.js`
draws distant animals and shafts of light at half resolution, then the
near pair and drifting particles in focus. Half-float additive blending
approximates transmission and emission. A five-level pyramid spreads
light before tone mapping and dithering. WebGL 2 and EXT_color_buffer_float
are required.

Eco caps at 24 FPS and 1× DPR with 32 filaments on the lead animal.
Balanced uses 30 FPS, 1.5× and 64. High uses 60 FPS, 2× and 80.
All profiles retain the same simulation and honour lower host FPS caps.
The controller survives context loss. Only the rendering resources are
rebuilt on restoration.

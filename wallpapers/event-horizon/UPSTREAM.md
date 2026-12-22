# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Event Horizon is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `kerr`, View Tilt 10).

## Model

Lengths are in Schwarzschild radii and times in light-crossing times.

- `geodesics.js` integrates u'' = (3/2)u^2 - u with u = 1/r (Chandrasekhar 1983)
  for 512 entry angles of a static camera at r = 34. The 512 x 384 table gives u
  by entry angle and swept angle, and the escape direction. Tests compare it
  with weak-field deflection to second order and with the critical impact
  parameter 3 sqrt(3)/2.
- `display.js` finds each pixel's orbital plane and reads up to three crossings
  of a thin disk from r = 3 (the innermost stable orbit) to 13.5: the direct
  image, the underside and the photon ring. Escaping light samples stars.
- Disk light is shifted by g = sqrt(1 - 3/(2r)) / (1 - Omega L) for circular
  orbits, L being the photon's angular momentum about the disk axis.

## Artistic choices

The hole does not rotate. Disk colours are palettes, not blackbody spectra.
Brightness follows a thin-disk temperature profile but uses a softer beaming
exponent than the physical fourth power, so the receding side stays visible.
Streaks come from two alternately winding noise layers, orbital motion is sped
up, and clicked gas sinks far faster than it would. Light travel delay across
the disk is ignored.

## Runtime

WebGL 2 with EXT_color_buffer_float (or half float) is required. Eco runs at 30
FPS and 1x DPR, Balanced at 30 FPS and up to 1.5x, rising to 60 while gas or
the pointer moves, and High at 60 FPS and up to 2x.

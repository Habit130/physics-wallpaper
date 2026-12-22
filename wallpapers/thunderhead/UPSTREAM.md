# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Thunderhead is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `cumulus`, dusk, one strike).

## How it works

- `weather.js` places eight cloud cells with seeded lifetimes: growth, anvil,
  rain, decay. Cells are pure functions of the seed and storm time, so nothing
  is integrated and nothing drifts over long runs. It is an art-directed shape
  model, not a weather simulation.
- `clouds.js` builds a tiling 128^3 Perlin-Worley volume once, then ray-marches
  the cells with multiple-scattering octaves. The result stores light from the
  Sun or Moon, light from the sky, transmittance and distance, without colour.
- The storm changes slowly, so one such image is built a few rows per frame
  over 1.8 s (2.4 s in Eco). Each frame moves the two latest images along the
  wind and blends them. Motion is continuous across every handover.
- A discharge is queued 0.07 to 0.13 s ahead. Its three emitters are marched
  into an RGB image during that lead, one emitter per channel, and the flash
  scales that image by three envelopes.
- `sky.js` maps local time to sky and light. Hours are fixed, not computed from
  location. The Moon's phase comes from the mean synodic month and can be a few
  hours off. A new Moon keeps a minimum light so the cloud stays readable.
- `display.js` applies colour, stars, the Moon, sea reflection and ripples.

## Runtime and limits

WebGL 2 with EXT_color_buffer_float (or half float) is required. Eco runs at 30
FPS with a 540-row cloud image, Balanced at 810 rows and 30 FPS, rising to 60
while lightning, ripples or the pointer move, and High at 1200 rows and 60 FPS.
Context restoration rebuilds the cloud where the storm stood. The page reads
the device clock and sends nothing anywhere.

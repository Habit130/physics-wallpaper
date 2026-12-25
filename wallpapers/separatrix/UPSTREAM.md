# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Separatrix is a self-contained WebGL 2 wallpaper. Only the full-screen
rendering and framebuffer helpers in `gl2.js` derive from the upstream
script.js, via Fluid Vorticity, and retain the MIT notice. `gl2.js`,
`host-bridge.js`, `controller-core.js` and `page-shell.js` are synchronized
from `shared/` by `tools/sync_shared.py`. No external assets are loaded. The
preview is a 1024x576 capture (Balanced, seed `east`, default settings, 8 s).

## Magnetic field

`equilibrium.js` holds an analytic Solov'ev solution of the Grad-Shafranov
equation with a lower X-point, after Cerfon and Freidberg (2010), "One size fits
all analytic solutions to the Grad-Shafranov equation". Its shape is that of a
medium-sized superconducting tokamak: R0 / a = 4, elongation 1.62, triangularity
0.42. The toroidal field is scaled to q95 = 4.6; q rises from 2.9 near the axis.

## Turbulence

`turbulence.js` solves two isothermal drift-reduced fluid equations for ln n and
the vorticity on a plane across the field at the outer midplane, 192 x 640 cells
of one ion sound radius:

- E x B advection, magnetic curvature (interchange drive and compression) and
  sheath currents, as in 2D filament models such as BOUT++ `blob2d`; see
  Krasheninnikov (2001) and the review by D'Ippolito, Myra and Zweben (2011).
- On closed surfaces the parallel electron response of Hasegawa and Wakatani
  (1983), without its zonal part. Open and closed regions share one plane, as in
  Bisai et al. (2005).
- A source at the core side, streaming losses along open lines, and a flow well
  just inside the separatrix.

Numerics: Arakawa's (1966) bracket, the third-order stiffly stable scheme of
Karniadakis, Israeli and Orszag (1991) with the parallel terms implicit in the
potential, and one multigrid cycle per step, which leaves the potential within
about 1% of its equation. Diffusion rises with the local speed, which keeps the
fixed step stable, and a plane whose potential runs away is started again.

At the default settings the relative density fluctuation in the scrape-off layer
is 0.3 to 0.6 and its skewness +1 to +3: intermittent, filament-dominated
transport, as probes measure.

`confinement` H-mode deepens the flow well until its shear suppresses the
turbulence. The pedestal then steepens until its density step passes a threshold;
the shear collapses, a ring of filaments bursts out, and the pedestal builds up
again. The cycle follows from the profile, not from a clock.

## Light

Every point of the vessel is mapped to the plane by following its field line back
to the outer midplane on the GPU, so filaments lie along the field, wind with the
local pitch, and are sheared near the X-point. The plane repeats three times
round the torus. Light is line emission, density squared times a neutral gas that
comes from the wall and burns up inside the separatrix: the core is transparent.
`inside` adds it up along the rays of a camera at an outer port; `section` shows
one poloidal cut with flux surfaces every 0.125 of the normalised flux.

## Simplifications

This is an illustration, not a prediction for a machine. The ion sound radius is
about 1/450 of the minor radius, larger than in a device of this size.
Turbulence is two-dimensional, with a prescribed ballooning envelope and
none on the inner side. Temperature is constant. The curvature, sheath loss and
collapse of the shear are tuned model parameters, and the threshold stands in for
peeling-ballooning stability. Light carries no atomic rates; `deuterium`, `lithium`
and `helium` take their hues from the main lines of each gas, and `thermal` is
false colour. The tiles are decorative and lit by a formula, not by the rays.

## Runtime

WebGL 2 with EXT_color_buffer_float is required. The plasma and its pace are the
same in every mode: 150 gyration times per second at speed 40. Eco runs at 24
FPS and 1x DPR, Balanced at 30 FPS and up to 1.5x, High at 60 FPS and up to 2x,
with the light marched at 400, 600 or 840 lines and scaled up. A start hides the
first 2600 steps behind a fade of about a second and a half.

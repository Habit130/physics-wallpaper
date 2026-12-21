# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

Fluid Vorticity is a self-contained WebGL 2 wallpaper. The full-screen
rendering and framebuffer helpers in `gl.js` derive from upstream script.js
via Fluid Drift and retain the MIT notice. `host-bridge.js`,
`controller-core.js` and `page-shell.js` are synchronized from `shared/` via
`tools/sync_shared.py`. No upstream dye, confinement, post-processing or
external assets are loaded. The preview is a 1024×576 capture of this solver
(Balanced, seed `kelvin`, step 1800, aspect 16:9).

## Model

A doubly periodic rectangle has short side L = 1. Time is in simulation
seconds. Velocity is in L/s. The split update approximates

    du/dt + (u · ∇)u = −∇p + ν Δu − αu + f,    ∇ · u = 0.

- `controller.js` builds a seeded transverse Fourier field. Initial target
  RMS speed is 0.045 L/s. Forcing peaks at 3, 4.5 or 8 cycles/L, with
  Gaussian amplitude width 20% of the peak, truncated at 2.5 widths
  and mode indices ±31. Complex coefficients follow an Ornstein–Uhlenbeck
  process with correlation time 1.4 s. Target RMS acceleration is
  0.012 L/s² at Flow Vitality 50, scaling linearly from zero. The seed
  repeats the input sequence at the same geometry, settings and steps.
  GPU roundoff and chaotic dynamics can diverge over time.
- `solver.js` transports velocity with midpoint backtraces and a
  donor-limited MacCormack correction. Mouse motion supplies a localized
  periodic Gaussian velocity impulse before projection. A two-axis
  Stockham FFT of u + i v packs both components. For each nonzero
  wavevector k in radians/L, the pressure projection subtracts
  k(k · û)/|k|². The mean and Nyquist axes are set to zero. Transverse
  forcing is added and each mode is damped by exp(−dt (ν |k|² + α)).
  Viscosity and linear drag slider units are 10⁻⁶ L²/s and 0.01/s.
  There is no artificial vorticity enhancement.
- `display.js` maps the final velocity diagnostics to a fixed linear
  range. The curl uses periodic centered differences with separate x and y
  spacings, y up. Negative is clockwise, positive counterclockwise. Speed
  and local enstrophy density use the sequential half of the palette.
  Default limits are ±5 s⁻¹, 0–0.16 L/s and 0–12.5 s⁻² respectively.
  Color Range scales these limits, saturating outside. Scalar samples
  are interpolated for display. Optional contours mark interior eighths
  of the scale, omitting zero. The legend uses the same stops and limits.

## Runtime and limits

WebGL 2 with EXT_color_buffer_float is required. RG32F interpolation
falls back to four periodic taps without OES_texture_float_linear.
The grid is power-of-two, with the long side rounded to the nearest
power-of-two ratio in log space, capped at 4× the short side. The
domain retains the display aspect. Eco uses 128 cells across L at
30 steps/s and 1× DPR, Balanced 256 at 60 and 1.5×, High 512 at 60
and 2× (DPR values are ceilings). Presentation respects lower host
caps. Up to four fixed steps run per frame, so very low frame rates
slow simulation time. Resizes resample and project the live velocity.
An aspect change rebuilds the forcing sequence. Context restoration
restarts from the selected seed. The host pause signal takes precedence
over desktop WebView visibility once properties arrive.

This is a visualization of a numerical model. Advection, limiting and
finite resolution introduce numerical dissipation. The projection uses
spectral derivatives while the displayed curl uses a finite difference.
No grid convergence or inertial-range scaling is claimed.

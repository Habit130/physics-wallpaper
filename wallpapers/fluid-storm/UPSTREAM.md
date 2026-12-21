# Upstream provenance

Repository: https://github.com/PavelDoGreat/WebGL-Fluid-Simulation
Branch: master
Commit: a2d292931f19d9b3b9f564e23e6c32729d2121c3
License: MIT (see `LICENSE`, copied unchanged from upstream)

`Fluid Storm` is the forced-dissipative turbulent wallpaper (split out of
`Fluid Flow` under `docs/taxonomy.md` so the calm damped regime and the
turbulent regime live in separate self-contained packages). It is derived from
the same pinned upstream commit as `fluid-baseline`.

## Files from upstream and shared engine modules

- `LICENSE` (unchanged)
- `LDR_LLL1_0.png` (dithering texture; unchanged)
- `controller-core.js`, `gl.js`, `host-bridge.js`, `lightning.js`,
  `page-shell.js`, `palettes.js`, `renderers.js`, `silk-dye.js` and `solver.js`
  are synchronized from `shared/` via `tools/sync_shared.py` (`lightning.js` is
  loaded only by `Fluid Storm`, while `Fluid Storm`'s controller runs under its
  own `window.FluidStorm` namespace).
- `controller.js`, `main.js`, `index.html` and `project.json` are tailored to
  `Fluid Storm`'s seven-control turbulent interface (`dye_source`: `soft-drops`,
  `drops-lightning`, `lightning-only`, plus `lightning_frequency` for the
  automatic strike cadence).
- `preview.jpg` is a 640x320 live WebGL capture of `Fluid Storm` (`drops-lightning`,
  `aurora` palette, seed `storm-7`) showing turbulent filaments and a branched
  lightning discharge so it is visually distinct from `Fluid Flow` and
  `Fluid Drift` in the wallpaper library.

# Build and verification

How to build and verify the wallpaper packages. Keep it in step with the checks: `scripts/smoke.sh` runs every command in the table below, and agov registers that script as this repository's required check (`AGENTS.md`, section 协作与交付).

## Commands

The product is static web wallpaper packages under `wallpapers/`, one directory per wallpaper: `wallpapers/fluid-baseline` (`Fluid Baseline`) is the frozen Stage 1 baseline, `wallpapers/fluid-flow` (`Fluid Flow`) is the Stage 2 wallpaper with the Stage 3 power, pacing and recovery upgrade, and `wallpapers/fluid-drift` (`Fluid Drift`) is the persistent two-pigment marbling wallpaper with the Stage 3 power, pacing and recovery upgrade. There is no build step, bundler or package manager. The verifier needs only macOS system `python3` (3.9 or later, standard library only). The Fluid Flow and Fluid Drift controller tests need Node.js 18 or later and use only its built-in test runner, with no npm packages (macOS does not ship Node.js; tested with Node.js 24). Run every command from the repository root.

| Check | Command | Passes when |
| --- | --- | --- |
| Package contract | `python3 tools/verify_package.py wallpapers/*/` | Exit 0 and one `OK` line per package (`wallpapers/fluid-baseline`, `wallpapers/fluid-flow` and `wallpapers/fluid-drift`) |
| Verifier unit tests | `python3 -m unittest discover -s tools/tests -v` | Exit 0 and `OK` |
| Fluid Flow controller tests | `node --test tools/tests/fluid-flow-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Fluid Drift controller tests | `node --test tools/tests/fluid-drift-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |

To run all four in order, stopping at the first failure: `sh scripts/smoke.sh` (exit 0 when all pass).

Name each test file as above: Node.js versions differ in how they expand a directory or glob given to `--test`. The controller tests load `wallpapers/fluid-flow/controller.js`, the Simulation State Controller, and check through its public interface, `step(dt)` returning `{ clear, field, splats }`, plus Lightning’s `strikes` and `click(x, y)`, `tick(nowMs)`, `applyGeneralProperties`, the pause setters, `contextRestored`, `getState` and the exported `POWER_PROFILES`; they also load `wallpapers/fluid-flow/host-bridge.js` through its `createHostBridge` factory. They read the Driving Field descriptor (`field`) with a JavaScript copy of the solver's force-pass formula (`solver.js`), so a change to one needs the same change to the other. The splat `sigma` convention is shared the same way: the controller converts the pointer's upstream radius to `sigma`, and the solver's splat pass turns `sigma` back into the upstream shader metric; the tests pin only the controller side. They cover:

- `Initial Seed` determinism of both the Driving Field and the dye drops;
- the five presets: distinct flow structures that keep evolving, never loop with any period from 20 seconds to 5 minutes, reach the whole interior, and calm toward the walls with no wall jets;
- Dye Replenishment drops never carry velocity. Lightning discharges are the only automatic injection that couples dye and momentum. They travel along branched paths and never act as a continuous point emitter.
- Turbulence and Lightning stay outside Random Cycle. Both use the same seeded Fourier forcing and sparse dye drops. Lightning adds automatic discharges and primary presses on independent random streams. Tests compare complete Lightning solver commands across frame rates, jitter and Power Mode changes and check recovery, click gating and the effect of Flow Vitality on timing.
- Dye Replenishment: about one sparse drop a second, each wide, low-peak, ramped in over about a third of a second, kept away from the walls and sized the same in landscape and portrait;
- Random Cycle crossfades that change the field in small steps without clearing, and the rotation order;
- Blank Start: dormancy, a first stroke that wakes a gradual field running along the stroke, and silence with the mouse Off;
- Flow Vitality: 0 stops the field and the drops while the pointer still stirs, and higher vitality gives a stronger, faster field without more dye;
- the three mouse modes, pointer dye bounds, and the pointer stroke size at any aspect;
- the `applyUserProperties` rules (restart on `initial_seed` or `flow_pattern` only, partial deliveries, slider clamping) and that every `project.json` default and combo option matches the controller;
- the seven-control manifest with `Power Mode` last (no `visual_mode`), and that a legacy cached `visual_mode` payload (`particle-trails`, `liquid-ripples`, `silk-dye` or anything else) is silently ignored: no restart, no change to the seven settings;
- Power Mode: the exact `eco` / `balanced` / `high` budgets (frame-rate and DPR caps, simulation and dye resolutions, pressure iterations, bloom budget), `balanced` by default, live in-place switching with no restart, no clear and the same evolution, and unknown values ignored;
- effective FPS as the lower of the Power Mode cap and the host cap from `applyGeneralProperties` (bare, wrapped and numeric-string values; invalid or missing values keep the cap, 0/false/null clears it), and the jitter-tolerant `tick` pacing gate at exact and jittered 60 Hz and 120 Hz streams (no alternate-frame drops, about 30 FPS in Eco, about 60 FPS in Balanced, uncapped in High, `dt` clamped to 1/30 s, re-timing on cap changes, no idle downclocking);
- the combined pause state (`setPaused`, `setDocumentHidden`, `setContextLost`): zero stepping and zero clock advancement (Auto-Rotate included) while any source is active, pointer splats and samples dropped at pause, a `dt` 0 resume with no jump, and visible Flow Vitality 0 remaining unpaused and pointer-interactive;
- context recovery through the controller: settings, seed, preset and evolution preserved, exactly one clear and a gate reset on restoration, an unawakened Blank Start staying dormant, an awakened one driving on, a still-pending clear while another source pauses, and a no-op restoration without a loss;
- the host bridge: `applyUserProperties`, `applyGeneralProperties` and `setPaused` deliveries buffered before connect replay in arrival order, live delivery in order after connect, a missing handler dropping its events, and the buffered deliveries applying to a controller in order on connect.

The Fluid Drift controller tests load `wallpapers/fluid-drift/controller.js` and check through its public interface, `step(dt)` returning `{ clear, layout, field, splats, medium }`, plus `tick(nowMs)`, `measure`, `pointer`, `setAspect`, `applyUserProperties`, `applyGeneralProperties`, the pause setters, `contextRestored` and `getState` (including the exported `POWER_PROFILES`); they also load `wallpapers/fluid-drift/host-bridge.js` through its `createHostBridge` factory. Their Driving Field reader is their own copy of the same force-pass formula, kept in step with `wallpapers/fluid-drift/solver.js`. Expected values for the marbling medium are the literals habit accepted on ticket #18. They cover:

- the ten-control manifest in the accepted order, with `Power Mode` last, and that every `project.json` default, combo option and slider range matches the controller;
- the `applyUserProperties` rules: only `initial_seed` restarts (and only then does a step clear and carry a new layout); every other setting, `flow_pattern` included, applies in place; partial deliveries; slider rounding and clamping; unknown values ignored;
- `Initial Seed` replay of the layout, the Driving Field, the Breeze Sweeps timing and the Random Cycle order, different seeds diverging and an empty seed drawing a fresh one, and that pointer strokes and coverage readings never change any of them;
- the four patterns: distinct structures that keep evolving, never loop with any period from 20 seconds to 5 minutes, reach the whole interior, stay bounded and calm toward the walls in landscape and portrait; Twin-Vortex Reversal's mirrored lobes whose sense reverses, and Breeze Sweeps' intermittent jets with their accepted timing;
- 20-second crossfades on a pattern change and on each Random Cycle rotation (`10m`, `30m`, none when `off`), changing the field in small steps without clearing;
- Flow Vitality: 0 stops every autonomous disturbance while the pointer still stirs, and higher vitality gives a stronger, faster field;
- the three mouse modes, velocity-only pointer impulses with the accepted forces and widths, the hop limit and the eight-splat cap;
- the medium: per-pigment cohesion from Viscosity Contrast, targets from Coverage Density and Pigment Mix, the growth controller (proportional, integral, bounded, no wind-up) and the re-seed safety net (when it fires, where, how large and for how long);
- Power Mode: the exact `eco` / `balanced` / `high` budgets (frame-rate and DPR caps, simulation resolution, pressure iterations, phase-grid scale and texel clamp, phase-storage preference, mass-readback interval), `balanced` by default, live in-place switching with no restart, no clear and the same evolution, and unknown values ignored;
- effective FPS as the lower of the Power Mode cap and the host cap from `applyGeneralProperties` (bare, wrapped and numeric-string values; invalid or missing values keep the cap, 0/false/null clears it), and the jitter-tolerant `tick` pacing gate at exact and jittered 60 Hz and 120 Hz streams (no alternate-frame drops, about 30 FPS in Eco, about 60 FPS in Balanced, uncapped in High, `dt` clamped to 1/30 s, re-timing on cap changes, no idle downclocking);
- the combined pause state (`setPaused`, `setDocumentHidden`, `setContextLost`): zero stepping and zero clock advancement (Auto-Rotate, growth integral, starvation clock and re-seed drops included) while any source is active, pointer splats and samples dropped at pause, a `dt` 0 resume with no jump, and visible Flow Vitality 0 remaining unpaused and pointer-interactive;
- context recovery through the controller: settings, seed, pattern and evolution preserved, exactly one clear carrying the same seeded layout on restoration, the growth controller and an in-flight re-seed drop carried on, a still-pending clear while another source pauses, and a no-op restoration without a loss;
- the host bridge: `applyUserProperties`, `applyGeneralProperties` and `setPaused` deliveries buffered before connect replay in arrival order, live delivery in order after connect, a missing handler dropping its events, and the buffered deliveries applying to a controller in order on connect.

The Lightning test records solver draw calls with a stub WebGL context. Actual GPU pixels and the GPU medium have no automated test; the manual browser and WallpaperMachine checks below cover them.

The verifier checks each package's `project.json` (valid JSON, `type` is `web`, non-empty `title` and `description`, existing `file` entry HTML and `preview` image); every local file the entry HTML references (`src`, `srcset`, `href`, `imagesrcset`, `<object data>`, `poster`, CSS `url()` and `@import`, following stylesheets to any depth), plus the files its scripts load (external scripts it references and inline `<script>` blocks): a string literal given as the first argument of a call named `load…`, `…Load…`, `…Texture…`, `…Image…` or `…Fetch…`, or assigned to `.src`, resolved against the entry HTML. Attribute values are checked after character-reference decoding, so an encoded `http`, `https`, `ws`, `wss`, `ftp` or `file` URL is still rejected; the `LICENSE`, which must match the upstream MIT text; and the `UPSTREAM.md` provenance record, whose `Repository:` and `Commit:` lines must name the pinned upstream set in the verifier. When a manifest declares user properties under `general.properties`, it checks that `general` and `properties` are objects of objects, each property's `type` is `combo`, `slider`, `bool`, `textinput` or `color`, and each has a default `value`: a combo needs a non-empty `options` list of `{ label, value }` objects with the default among the option values (JSON types must match); a slider needs numeric `min` <= `value` <= `max`; a bool default must be `true` or `false`, a textinput default a string, and a color default three numbers from 0 to 1 as `"r g b"`. Other keys such as `text`, `order` and `fraction` are not checked. It also scans every HTML, JS and CSS file for remote URLs (including protocol-relative ones), `file:` URLs, and analytics or promo code. Only a license notice in a block comment at the very start of a JS or CSS file is exempt from that scan. A package built from another upstream commit needs that pin updated in the verifier.

### Supported hosts

| Host | Loading | Status |
| --- | --- | --- |
| WallpaperMachine | `file://` in WKWebView with its `allowFileAccessFromFileURLs` and `allowUniversalAccessFromFileURLs` settings | Supported; the dithering texture loads with no console error (pre-merge smoke on PR #6) |
| Desktop browser | `http://127.0.0.1` through the local server below | Supported; used for the manual browser check |
| Desktop browser | `file://` opened directly | Not supported: Chrome, and WebKit without the settings above, block the dithering texture (`texImage2D` `SecurityError`) and render with a 1x1 fallback. habit chose this over inlining the texture (PR #6). |

### Manual browser check

Check in a browser through a local server (see Supported hosts). Fluid Baseline:

1. `python3 -m http.server 8000 --bind 127.0.0.1 -d wallpapers/fluid-baseline`
2. Open `http://127.0.0.1:8000/` with the developer console open. Pass: full-window fluid with initial splats, the pointer stirs it, no panel or other overlay, no console errors, and no requests outside `127.0.0.1` in the network panel.
3. Open `http://127.0.0.1:8000/?debug=1`. Pass: the dat.GUI panel shows in the top-right corner, and the console holds exactly one line of the form `[fluid-baseline] <WebGL version> | canvas <W>x<H> px | DPR <n>`, with no errors.
4. Stop the server.

Fluid Flow (it has no `?debug=1` and no panel):

1. `python3 -m http.server 8001 --bind 127.0.0.1 -d wallpapers/fluid-flow`
2. Open `http://127.0.0.1:8001/` with the developer console open and watch for several minutes without clicks. Pass:
   - after a dark start of under a second, full-window Rose Dusk Pink Silk Dye fluid keeps moving calmly on its own;
   - the whole screen takes part, with no fixed or moving bright source, no motionless dead region and no visible repeating loop;
   - new dye fades in softly as sparse drops away from the edges, with no sudden pop;
   - fading dye decays smoothly, with no stepped bands;
   - it neither fades to black nor fills the screen with uniform grey or white, and roughly 30% to 50% of the screen shows fluid with deep dark negative space;
   - moving the pointer stirs it gently and dragging stirs it harder, blending in without blowing out;
   - no overlay or text, no console errors, and no requests outside `127.0.0.1` in the network panel.

   Coverage depends on Power Mode and refresh rate: each frame's advection smooths the dye, so uncapped High on a 120 Hz display shows less fluid than a 60 Hz cadence, while the default Balanced caps stepping at 60 FPS on either display. Judge the look on the target display in each mode.
3. With no host in a browser the defaults apply. To try other settings, call the host listener from the console, for example `wallpaperPropertyListener.applyUserProperties({ flow_pattern: { value: 'blank-start' } })`. Pass:
   - each of the five presets shows its own large-scale structure;
   - select `flow_pattern: "lightning"` and `initial_seed: "dusk"`. At default vitality, expect the first branched flash after 1–3 seconds and another every 4–9 seconds. A flash starts at full brightness on its first presented frame, then fades over about a quarter second as the Turbulence flow stretches and mixes the dye. At 1–3 FPS it should still be visible for one frame. Increasing vitality shortens the intervals. At 0, automatic discharges stop. A primary press still fires from the cursor in Hover + Drag and Drag Only. Holding or moving does not fire again. Off suppresses mouse strikes.
   - repeat the pause, recovery and Power Mode checks below in Lightning. It advances the solver at a fixed 60 steps per second to replay the same seed at different refresh rates. Eco normally runs two steps per picture. High uses full resolution with up to 60 distinct simulation states per second. The catch-up limit allows one capped interval (up to one second) plus 0.1 seconds of scheduling delay. Compare replay at the same resolution and settings, since resizing the GPU fields changes numerical results.
   - Random Cycle (`auto_rotate` `10m`) crossfades to another preset without clearing;
   - Blank Start clears and stays dark until the pointer moves, then a gradual full-screen flow wakes and runs along the stroke;
   - Blank Start with `mouse_mode` `off` stays dark and silent;
   - `flow_vitality` 0 stops the autonomous flow and the dye drops, while the pointer still stirs.
4. Stage 3, from the console:
   - `wallpaperPropertyListener.applyUserProperties({ power_mode: { value: 'eco' } })`, then `'balanced'`, then `'high'`, and back repeatedly, with window resizes between switches. Pass: each switch applies in place with no clear and no restart (the flowing picture continues), no console errors and no leaked or black frames; Eco runs at a calm 30 FPS look on a dark canvas with no blowout and no stalled decay, Balanced (the default) is smooth at 60 FPS, and High is full-resolution.
   - `wallpaperPropertyListener.applyGeneralProperties({ fps: 20 })`. Pass: motion throttles to about 20 FPS in visible steps with no leap in the flow; `applyGeneralProperties({ fps: 0 })` restores the Power Mode cadence.
   - `wallpaperPropertyListener.setPaused(true)`, then `setPaused(false)`. Switching to a hidden tab and back. Pass: while paused or hidden the picture freezes with no console errors and pointer movement does nothing; on resume it continues from the same picture with no time jump, and the pointer stirs again.
   - Simulated context loss from the console: `const loseExt = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); loseExt.loseContext();` (use `'webgl'` if the page fell back to WebGL 1). Pass: rendering halts cleanly, the canvas stays dark with no overlay and no console errors. Then `loseExt.restoreContext();`. Pass: the fluid rebuilds and resumes with the same settings, palette and flow pattern, still no overlay and no console errors.
5. Legacy `visual_mode` payloads, delivered from the console with `wallpaperPropertyListener.applyUserProperties({ visual_mode: { value: 'particle-trails' } })` (then `'liquid-ripples'`, then `'silk-dye'`). Pass:
   - Silk Dye keeps running without a restart, a clear or any interruption, and the seven settings are unchanged;
   - `color_palette` switches still fade in place afterwards;
   - resizing the window leaves no console errors.
6. Stop the server.

Fluid Drift (it has no `?debug=1` and no panel):

1. `python3 -m http.server 8002 --bind 127.0.0.1 -d wallpapers/fluid-drift`
2. Open `http://127.0.0.1:8002/` with the developer console open and watch for several minutes (eight for a full check) without clicks. Pass:
   - after a dark start of under a second, rose and lavender pigments (Rose & Lavender Dusk) cover roughly 40% to 65% of a deep dark canvas and keep being stretched into ribbons and folded by slow currents;
   - the two colours stay distinct: they never blend into one uniform grey or lilac, never fade to black, and neither colour disappears;
   - colour stays spread over the screen rather than gathering along the walls and leaving the centre empty;
   - edges are crisp but soft on the display, with no pixel-scale grid noise, banding or stalled patches;
   - moving the pointer stirs the pigments gently and dragging stirs them harder; the pointer adds no colour;
   - no overlay or text, no console errors, and no requests outside `127.0.0.1` in the network panel.
3. With no host in a browser the defaults apply. To try other settings, call the host listener from the console, for example `wallpaperPropertyListener.applyUserProperties({ flow_pattern: { value: 'breeze-sweeps' } })`. Pass:
   - each of the four patterns shows its own motion (`twin-vortex-reversal`, `tidal-shear-drift`, `breeze-sweeps`, `multi-cell-breathing`), and switching crossfades over about 20 seconds without clearing the pigments;
   - every `color_palette` value fades in over about 1.5 seconds without disturbing the motion;
   - `coverage_density`, `pigment_mix` and `viscosity_contrast` change the look in place over several seconds without a restart;
   - `flow_vitality` 0 lets the pigments coast to rest, and a drag still stirs them;
   - a new `initial_seed` lays the pigments out afresh at once, and the same seed gives the same start;
   - resizing the window repeatedly keeps the picture without console errors.
4. Stage 3, from the console:
   - `wallpaperPropertyListener.applyUserProperties({ power_mode: { value: 'eco' } })`, then `'balanced'`, then `'high'`, and back repeatedly, with window resizes between switches. Pass: each switch applies in place with no clear and no restart (the marbling picture continues, two tones distinct with no banding or grid noise), no console errors and no leaked or black frames; Eco runs at a calm 30 FPS look in `RGBA16F`, Balanced (the default) is smooth at 60 FPS in `RGBA16F`, and High is full-resolution in `RGBA32F` when supported.
   - `wallpaperPropertyListener.applyGeneralProperties({ fps: 20 })`. Pass: motion throttles to about 20 FPS in visible steps with no leap in the flow; `applyGeneralProperties({ fps: 0 })` restores the Power Mode cadence.
   - `wallpaperPropertyListener.setPaused(true)`, then `setPaused(false)`. Switching to a hidden tab and back. Pass: while paused or hidden the picture freezes with no console errors and pointer movement does nothing; on resume it continues from the same picture with no time jump, and the pointer stirs again.
   - Simulated context loss from the console: `const loseExt = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); loseExt.loseContext();` (use `'webgl'` if the page fell back to WebGL 1). Pass: rendering halts cleanly, the canvas stays dark with no overlay and no console errors. Then `loseExt.restoreContext();`. Pass: the medium rebuilds and resumes with the same settings, palette and flow pattern, re-laid from the seeded layout, still no overlay and no console errors.
5. Stop the server.

### Manual WallpaperMachine check

1. In WallpaperMachine choose `+ Import` (`+ 导入`) and pick one package directory, `wallpapers/fluid-baseline`, `wallpapers/fluid-flow` or `wallpapers/fluid-drift`; repeat for the others. Do not use Linked Folders: on WallpaperMachine 1.18.2, linking the parent `wallpapers` directory reported 0 wallpapers, and linking one package directory imported its files one by one instead of the wallpaper (ticket #5).
2. Pass: each package appears in the library with its title and preview image; applied, it fills every display on Retina without black screen, clipping, stretching or white borders; it matches the browser look; the pointer stirs the fluid on the desktop.
3. With the page inspectable, its console shows no errors, in particular no `file://` texture security error for `LDR_LLL1_0.png`.
4. Fluid Flow only. Pass: the properties panel shows exactly seven controls in this order: Color Palette, Startup / Flow Pattern, Initial Seed, Flow Vitality, Auto-Rotate Interval, Mouse Interaction, Power Mode (no Visual Mode). Changing Initial Seed or Startup / Flow Pattern restarts the fluid at once, and the same seed replays the same start; every other control changes in place without clearing the fluid. Power Mode transitions smoothly in place across Eco, Balanced and High with a calm dark-canvas Silk Dye look and no console errors, and host pause/resume is clean. Blank Start stays dark until the first pointer stroke wakes it; Blank Start with Mouse Interaction Off stays dark with no text. Hover + Drag stirs on hover and harder on drag, Drag Only only on drag, Off not at all. Flow Vitality 0 stops the autonomous flow while the pointer still stirs. Across the presets and Blank Start: no visible source, dead region or loop, and a calm Rose Dusk Pink look at roughly 30% to 50% coverage. Silk Dye renders smoothly on Retina with the look described in the browser check, and switching palettes keeps the flow running; a previously cached `visual_mode` preference from an older import is ignored with no console error.
   For Lightning, repeat the browser discharge and mouse checks on the desktop. Check Retina line width, flash comfort, how quickly the traces disperse in the fast flow, and sustained frame pacing and energy use in each Power Mode on M5. Confirm the host forwards primary presses, including stationary clicks.
5. Fluid Drift only. Pass: the properties panel shows exactly ten controls in this order: Color Palette, Flow Pattern, Initial Seed, Flow Vitality, Auto-Rotate Interval, Mouse Interaction, Coverage Density, Pigment Mix, Viscosity Contrast, Power Mode. Changing Initial Seed restarts the medium at once with a fresh layout, and the same seed replays the same start; every other control changes in place without clearing the pigments, and Flow Pattern crossfades to the new pattern. Power Mode transitions smoothly in place across Eco, Balanced and High with no loss of the marbling composition and no banding or grid artifacts, and host pause/resume is clean. Hover + Drag stirs on hover and harder on drag, Drag Only only on drag, Off not at all. Flow Vitality 0 stops the autonomous currents while the pointer still stirs. Over several minutes untouched the two colours stay distinct at roughly 40% to 65% coverage on a dark canvas, with no fade to black, no grey or lilac wash and no colour lost; it renders smoothly on Retina, and switching palettes keeps the motion running.

## CI

GitHub Actions runs `sh scripts/smoke.sh` as `smoke` on pull requests to `main` and pushes to `main`. The separate `agov-risk` job checks the full change history on branch pushes. Routine delivery requires both checks. Locally, agov runs `scripts/smoke.sh` from a clean export of the commit.

## Actions secrets

No custom Actions secrets are required. The risk check uses the read-only GitHub Actions token to verify owner approval for sensitive changes.

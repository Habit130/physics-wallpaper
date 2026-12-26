# Build and verification

How to build and verify the wallpaper packages. Keep it in step with the checks: `scripts/smoke.sh` runs every check in the table below, and agov registers that script as this repository's required check (`AGENTS.md`, section 协作与交付). For the wallpaper classification and control-layout benchmark, see `docs/taxonomy.md`.

## Commands

The product is static web wallpaper packages under `wallpapers/`, one directory per wallpaper (see `docs/taxonomy.md`): `wallpapers/fluid-baseline` (`Fluid Baseline`) is the frozen Stage 1 baseline, `wallpapers/fluid-flow` (`Fluid Flow`) is the calm damped Silk Dye wallpaper with orthogonal `Dye Source` and `Flow Pattern` controls, `wallpapers/fluid-storm` (`Fluid Storm`) is the forced-dissipative turbulent Silk Dye wallpaper with selectable `Dye Source` (`Soft Drops`, `Drops + Lightning`, `Lightning Only`) and a `Lightning Frequency` slider for the automatic strike cadence, `wallpapers/fluid-vorticity` (`Fluid Vorticity`) visualizes periodic forced turbulence without dye, `wallpapers/fluid-drift` (`Fluid Drift`) is the persistent two-pigment marbling wallpaper, `wallpapers/thunderhead` (`Thunderhead`) is a ray-marched thunderstorm over the sea, `wallpapers/event-horizon` (`Event Horizon`) is a gravitationally lensed black hole, `wallpapers/clearwater` (`Clearwater`) is sunlit shallow water with refracted caustics, `wallpapers/separatrix` (`Separatrix`) is the turbulent edge of a tokamak plasma, and `wallpapers/aurelia` (`Aurelia`) is a group of bioluminescent jellyfish. Cross-cutting runtime modules live once under `shared/` (`host-bridge.js`, `controller-core.js`, `page-shell.js`, `gl.js`, plus the Silk Dye engine and optional `lightning.js`) and are synchronized into each self-contained package via `python3 tools/sync_shared.py` (`tools/verify_package.py` enforces zero drift automatically). There is no bundler or package manager. The words of the settings panel live once in `shared/settings-text.json`; the same script writes them into each `project.json` (rules in `docs/taxonomy.md`, section 5). The verifier and sync script need only macOS system `python3` (3.9 or later, standard library only). The controller and contract tests need Node.js 18 or later and use only its built-in test runner, with no npm packages (macOS does not ship Node.js; tested with Node.js 24). Run every command from the repository root.

| Check | Command | Passes when |
| --- | --- | --- |
| Package & taxonomy contract | `python3 tools/verify_package.py wallpapers/*/` | Exit 0 and one `OK` line per package (`aurelia`, `clearwater`, `event-horizon`, `fluid-baseline`, `fluid-drift`, `fluid-flow`, `fluid-storm`, `fluid-vorticity`, `morphogen`, `murmuration`, `separatrix`, `thunderhead`, including `shared/` sync parity) |
| Shared module sync check | `python3 tools/sync_shared.py --check` | Exit 0 and `shared modules: OK` |
| Verifier unit tests | `python3 -m unittest discover -s tools/tests -v` | Exit 0 and `OK` |
| Fluid Flow controller tests | `node --test tools/tests/fluid-flow-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Fluid Drift controller tests | `node --test tools/tests/fluid-drift-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Fluid Storm controller tests | `node --test tools/tests/fluid-storm-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Fluid Vorticity controller tests | `node --test tools/tests/fluid-vorticity-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Thunderhead controller tests | `node --test tools/tests/thunderhead-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Event Horizon controller tests | `node --test tools/tests/event-horizon-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Aurelia controller tests | `node --test tools/tests/aurelia-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Clearwater controller tests | `node --test tools/tests/clearwater-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Morphogen controller tests | `node --test tools/tests/morphogen-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Murmuration controller tests | `node --test tools/tests/murmuration-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Separatrix controller tests | `node --test tools/tests/separatrix-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |
| Cross-package contract & page shell tests | `node --test tools/tests/wallpaper-contract.test.js` | Exit 0, a non-zero test count and `fail 0` |

To run them all, stopping at the first failing step: `sh scripts/smoke.sh` (exit 0 when all pass). The package contract step includes the shared module sync check, and one `node --test` run covers all the JavaScript test files.

`smoke.sh` picks up new tests by name: `tools/tests/*.test.js` for Node.js and `tools/tests/test_*.py` for Python, both directly in `tools/tests`. It fails before running anything if that directory holds a file it would not run, such as `foo.spec.js` or a test in a subdirectory. The exceptions are helper modules in `tools/tests/helpers/` (without `test` in the name) and `fluid-vorticity-gpu.js`, which runs in a browser (see Fluid Vorticity browser and GPU checks). Add a row to the table for each new test file.

To run one test file, name it as above: Node.js versions differ in how they expand a directory or glob given to `--test`. The Fluid Flow controller tests load `wallpapers/fluid-flow/controller.js`, the Simulation State Controller, and check through its public interface, `step(dt)` returning `{ clear, field, splats }`, plus `tick(nowMs)`, `applyGeneralProperties`, the pause setters, `contextRestored`, `getState` and the exported `POWER_PROFILES`; they also load `wallpapers/fluid-flow/host-bridge.js` through its `createHostBridge` factory. They read the Driving Field descriptor (`field`) with a JavaScript copy of the solver's force-pass formula (`solver.js`), so a change to one needs the same change to the other. The splat `sigma` convention is shared the same way: the controller converts the pointer's upstream radius to `sigma`, and the solver's splat pass turns `sigma` back into the upstream shader metric; the tests pin only the controller side. They cover:

- `Initial Seed` determinism of both the Driving Field and the dye drops;
- the five presets: distinct flow structures that keep evolving, never loop with any period from 20 seconds to 5 minutes, reach the whole interior, and calm toward the walls with no wall jets;
- Dye Replenishment drops never carry velocity: about one sparse drop a second, each wide, low-peak, ramped in over about a third of a second, kept away from the walls and sized the same in landscape and portrait;
- `Dye Source`: `soft-drops` (default) vs `pointer-only` (no startup or automatic drops while the Driving Field keeps running and pointer strokes still inject dye), switching in place without clearing;
- Random Cycle crossfades that change the field in small steps without clearing, and the rotation order;
- Flow Vitality: 0 stops the field and the drops while the pointer still stirs, and higher vitality gives a stronger, faster field without more dye;
- the three mouse modes, pointer dye bounds, and the pointer stroke size at any aspect;
- the `applyUserProperties` rules (restart on `initial_seed` or `flow_pattern` only; `dye_source` and every other setting apply in place; partial deliveries; slider clamping) and that every `project.json` default and combo option matches the controller;
- the eight-control manifest in `docs/taxonomy.md` order (no `visual_mode`), and that legacy `visual_mode` payloads and retired `flow_pattern` values (`blank-start`, `turbulence`, `lightning`) are silently ignored;
- Power Mode, effective FPS, combined pause state, context recovery (preserving `pointer-only` suppression) and the host bridge.

The Fluid Storm controller tests load `wallpapers/fluid-storm/controller.js` and `wallpapers/fluid-storm/host-bridge.js`, plus `wallpapers/fluid-flow/controller.js` for cross-package drop brightness parity. They cover the seven-control manifest, byte-identical parity of the six shared engine modules with `wallpapers/fluid-flow`, restart on `initial_seed` or `dye_source` (every other setting, `lightning_frequency` included, applies in place), the 20-mode seeded Fourier turbulence forcing (RMS strength, decorrelation, non-looping, wall calming, vitality scaling, 2x drop dye), `soft-drops` / `drops-lightning` / `lightning-only` behavior, Lightning Frequency (0 stops automatic strikes, 50 keeps the 1–3 s first strike and 4–9 s intervals, 100 doubles the cadence with the same bolts; it changes nothing but automatic strike times, Flow Vitality never changes them, and click strikes ignore both), and deterministic fixed-60 Hz Lightning replay across frame rates, jitter, low host FPS caps, pause/resume, context recovery, click gating and stub-WebGL flash scheduling.

The Fluid Drift controller tests load `wallpapers/fluid-drift/controller.js` and check through its public interface, `step(dt)` returning `{ clear, layout, field, splats, medium }`, plus `tick(nowMs)`, `measure`, `pointer`, `setAspect`, `applyUserProperties`, `applyGeneralProperties`, the pause setters, `contextRestored` and `getState` (including the exported `POWER_PROFILES`); they also load `wallpapers/fluid-drift/host-bridge.js` through its `createHostBridge` factory. Their Driving Field reader is their own copy of the same force-pass formula, kept in step with `wallpapers/fluid-drift/solver.js`. Expected values for the marbling medium are the literals habit accepted on ticket #18. They cover:

- the ten-control manifest in `docs/taxonomy.md` order, and that every `project.json` default, combo option and slider range matches the controller;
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

The verifier checks each package's `project.json` (valid JSON, `type` is `web`, non-empty `title` and `description`, existing `file` entry HTML and `preview` image); every local file the entry HTML references (`src`, `srcset`, `href`, `imagesrcset`, `<object data>`, `poster`, CSS `url()` and `@import`, following stylesheets to any depth), plus the files its scripts load (external scripts it references and inline `<script>` blocks): a string literal given as the first argument of a call named `load…`, `…Load…`, `…Texture…`, `…Image…` or `…Fetch…`, or assigned to `.src`, resolved against the entry HTML. Attribute values are checked after character-reference decoding, so an encoded `http`, `https`, `ws`, `wss`, `ftp` or `file` URL is still rejected; the `LICENSE`, which must match the allowlisted upstream license text; and the `UPSTREAM.md` provenance record, whose `Repository:` and `Commit:` lines must match an entry in `ALLOWED_UPSTREAMS`. When a manifest declares user properties under `general.properties`, it checks that `general` and `properties` are objects of objects, each property carries a non-empty `text` label and contiguous integer `order` (`0..N-1`), `type` is `combo`, `slider`, `bool`, `textinput`, `color` or `group` (a heading with neither value nor condition), and each other type has a default `value`: a combo needs a non-empty `options` list of `{ label, value }` objects with the default among the option values (JSON types must match); a slider needs numeric `min` <= `value` <= `max`, boolean `fraction` (integer bounds/step when `fraction` is `false`) and positive `step` when present; a bool default must be `true` or `false`, a textinput default a string, and a color default three numbers from 0 to 1 as `"r g b"`; any `condition` expression must reference existing sibling `<property>.value` keys and valid combo options. For product wallpapers under `wallpapers/`, it also enforces the `docs/taxonomy.md` panel layout (three headings, fixed opening and ending controls), labels and translations equal to `shared/settings-text.json`, standard `mouse_mode` / `power_mode` options, required slider `step`, and byte-identical sync with `shared/`. It scans every HTML, JS and CSS file for remote URLs (including protocol-relative ones), `file:` URLs, and analytics or promo code. Only a license notice in a block comment at the very start of a JS or CSS file is exempt from that scan.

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
3. With no host in a browser the defaults apply. To try other settings, call the host listener from the console, for example `wallpaperPropertyListener.applyUserProperties({ dye_source: { value: 'pointer-only' } })`. Pass:
   - each of the five presets shows its own large-scale structure;
   - Random Cycle (`auto_rotate` `10m`) crossfades to another preset without clearing;
   - `dye_source: 'pointer-only'` stops automatic drops in place without clearing (or starts dark on launch) while the chosen `flow_pattern` keeps driving any pointer-injected dye; with `mouse_mode` `off` it stays dark and silent;
   - `flow_vitality` 0 stops the autonomous flow and the dye drops, while the pointer still stirs.
4. Stage 3, from the console:
   - `wallpaperPropertyListener.applyUserProperties({ power_mode: { value: 'eco' } })`, then `'balanced'`, then `'high'`, and back repeatedly, with window resizes between switches. Pass: each switch applies in place with no clear and no restart (the flowing picture continues), no console errors and no leaked or black frames; Eco runs at a calm 30 FPS look on a dark canvas with no blowout and no stalled decay, Balanced (the default) is smooth at 60 FPS, and High is full-resolution.
   - `wallpaperPropertyListener.applyGeneralProperties({ fps: 20 })`. Pass: motion throttles to about 20 FPS in visible steps with no leap in the flow; `applyGeneralProperties({ fps: 0 })` restores the Power Mode cadence.
   - `wallpaperPropertyListener.setPaused(true)`, then `setPaused(false)`. Switching to a hidden tab and back (test tab-hidden pausing on a freshly loaded tab before calling `applyUserProperties`, since once `applyUserProperties` has been delivered the host's `setPaused` owns pause authority so occluded desktop WebViews never freeze). Pass: while paused or hidden the picture freezes with no console errors and pointer movement does nothing; on resume it continues from the same picture with no time jump, and the pointer stirs again.
   - Simulated context loss from the console: `const loseExt = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); loseExt.loseContext();` (use `'webgl'` if the page fell back to WebGL 1). Pass: rendering halts cleanly, the canvas stays dark with no overlay and no console errors. Then `loseExt.restoreContext();`. Pass: the fluid rebuilds and resumes with the same settings, palette and flow pattern, still no overlay and no console errors.
5. Legacy `visual_mode` payloads, delivered from the console with `wallpaperPropertyListener.applyUserProperties({ visual_mode: { value: 'particle-trails' } })` (then `'liquid-ripples'`, then `'silk-dye'`). Pass:
   - Silk Dye keeps running without a restart, a clear or any interruption, and the eight settings are unchanged;
   - `color_palette` switches still fade in place afterwards;
   - resizing the window leaves no console errors.
6. Stop the server.

Fluid Storm (it has no `?debug=1` and no panel):

1. `python3 -m http.server 8003 --bind 127.0.0.1 -d wallpapers/fluid-storm`
2. Open `http://127.0.0.1:8003/` with the developer console open. Pass: forced-dissipative turbulent Silk Dye fluid with sparse 2x drops and automatic branched lightning discharges (`dye_source` defaults to `drops-lightning`), no overlay, no console errors, and no requests outside `127.0.0.1`.
3. From the console test `dye_source: 'soft-drops'` (turbulence + drops, no lightning), `dye_source: 'drops-lightning'` (first branched flash after 1–3 s, then every 4–9 s at the default `lightning_frequency` 50; primary click fires from cursor unless `mouse_mode` is `off`; fixed 60 Hz substepping across Power Modes), and `dye_source: 'lightning-only'` (no automatic drops; dark canvas lit by flashes and pointer strokes). Then, at a fixed `flow_vitality`, compare `lightning_frequency` 10 and 100: only the automatic strike cadence changes, applied in place with no restart, and 0 stops automatic strikes while clicks still fire; at a fixed `lightning_frequency`, compare `flow_vitality` 10 and 90: the flow calms or quickens while the strike cadence stays the same. Repeat pause, context recovery and Power Mode checks as for Fluid Flow.
4. Stop the server.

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
   - `wallpaperPropertyListener.setPaused(true)`, then `setPaused(false)`. Switching to a hidden tab and back (test tab-hidden pausing on a freshly loaded tab before calling `applyUserProperties`, since once `applyUserProperties` has been delivered the host's `setPaused` owns pause authority so occluded desktop WebViews never freeze). Pass: while paused or hidden the picture freezes with no console errors and pointer movement does nothing; on resume it continues from the same picture with no time jump, and the pointer stirs again.
   - Simulated context loss from the console: `const loseExt = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); loseExt.loseContext();` (use `'webgl'` if the page fell back to WebGL 1). Pass: rendering halts cleanly, the canvas stays dark with no overlay and no console errors. Then `loseExt.restoreContext();`. Pass: the medium rebuilds and resumes with the same settings, palette and flow pattern, re-laid from the seeded layout, still no overlay and no console errors.
5. Stop the server.

### Fluid Vorticity browser and GPU checks

1. Run `python3 -m http.server 8004 --bind 127.0.0.1 -d wallpapers/fluid-vorticity` and visit `http://127.0.0.1:8004/` in a WebGL 2 browser with EXT_color_buffer_float. See the package's `UPSTREAM.md` for units, numerical assumptions and budgets.
2. Observe at least two minutes of autonomous motion. Expect cool clockwise and warm counterclockwise rotation on a dark field, evolving fine filaments, no overlay, no external requests and no console errors. Hover and drag should stir. Set `flow_vitality` to 0 and check that the seeded velocity decays while the pointer stays active.
3. Try `wallpaperPropertyListener.applyUserProperties({field:{value:'speed'}, color_bar:{value:true}, contours:{value:true}})`. Switch field between `vorticity`, `speed` and `enstrophy`. Check the signed versus sequential scale, units and limits. Change `color_range`, `color_palette`, `forcing_scale`, `viscosity` and `drag` without a restart. Only changing `initial_seed` restarts the field. Repeat the power, host FPS, pause and context checks above, including landscape/portrait resizes. Context restoration recreates the initial field.
4. In this page's developer console run the contents of `tools/tests/fluid-vorticity-gpu.js` as a snippet. It uses a separate canvas and real production shaders. Expect a maximum-error object without exceptions for longitudinal projection, periodic shear decay, curl, speed, enstrophy and seam checks on both orientations. Stop the server.

### Thunderhead and Event Horizon browser checks

1. Run `python3 -m http.server 8005 --bind 127.0.0.1 -d wallpapers/thunderhead` (or `-d wallpapers/event-horizon`) and visit `http://127.0.0.1:8005/`. Pass for both: a picture within about a second, no overlay, no console errors and no external requests; landscape and portrait resizes, Power Mode, host FPS, pause and simulated context loss behave as in the checks above.
2. Thunderhead: watch two minutes at `flow_vitality` 100. Pass: the clouds glide with no pop or flicker every 1.8 seconds, no straight seams in the cloud or the sea. Step `time_of_day` through its values and every palette. Click low on the cloud for a bolt to the sea, higher for light inside the cloud. `lightning_frequency` 0 leaves only clicks.
3. Event Horizon: Pass: the photon ring is a continuous thin line, stars do not twinkle or crawl, and streaks flow without visible resets. Try `view_tilt` 1, 8 and 60, `size` 40 and 160 and each `placement`. Click the disk and watch the gas stretch along its orbit.

### Clearwater browser checks

1. Run `python3 -m http.server 8006 --bind 127.0.0.1 -d wallpapers/clearwater` and visit `http://127.0.0.1:8006/`. Resizes, Power Mode, host FPS, pause and simulated context loss behave as in the checks above, with no console errors or external requests.
2. Pass: thin bright lines of light drift over the floor and join into a net, without a visible repeat, flicker or square cells. Rings from drops spread, cross and die away, and none bounce off the screen edge.
3. Move, drag and click: a hover leaves a faint wake, a drag a strong one, a click one ring at the pointer. Try each `pool_floor` and `color_palette`, `water_depth` 10 and 100, and `rainfall` 0 and 100. `flow_vitality` 0 stills the swell and the rain while the pointer still makes ripples.

### Morphogen browser checks

1. Run `python3 -m http.server 8007 --bind 127.0.0.1 -d wallpapers/morphogen` and visit `http://127.0.0.1:8007/`. Resizes, Power Mode, host FPS, pause and simulated context loss behave as in the checks above, with no console errors or external requests. A lost context starts the growth again.
2. Pass: rings and lines grow from a few dots until they fill the screen in about half a minute, then keep rearranging slowly. Edges are smooth, without square cells, and nothing lines up with the screen edge.
3. Hover, drag and click: a hover wipes a trail that heals, a drag plants growth, a click clears a round patch that grows back. This also works at `flow_vitality` 0, where the first growth still fills the screen and everything then stands still.
4. Try each `color_palette` and `growth_pattern`, `relief` 0 and 100, and `pattern_size` 50 and 200. Changing the size enlarges or shrinks the picture about its middle at once; after shrinking, new growth fills the rim within a minute. A new pattern takes over in about the same time. Both, and a window of another shape, also work at `flow_vitality` 0, after which the picture stands still again.

### Murmuration browser checks

1. Run `python3 -m http.server 8008 --bind 127.0.0.1 -d wallpapers/murmuration` and visit `http://127.0.0.1:8008/`. Resizes, Power Mode, host FPS, pause and simulated context loss behave as in the checks above, with no console errors or external requests. The flock flies on through all of them.
2. Pass: the flock stretches, folds and gathers without a repeat, and stays in the sky. Birds move smoothly at 30 and 60 FPS. A larger bird crosses about every 45 seconds and leaves the screen in flight, and the birds it scatters close up again.
3. Hover, drag and click on the flock: a hole opens at the pointer and closes once it rests or leaves. At `flow_vitality` 0 everything stands still, the pointer included, but a new `cohesion`, `flock_size` or window shape still shows.
4. Try each `landscape` and `color_palette`, `flock_size` 10 and 100, and `cohesion` 0 and 100. Over the lake and the reeds the water mirrors the flock.

### Separatrix browser checks

1. Run `python3 -m http.server 8009 --bind 127.0.0.1 -d wallpapers/separatrix` and visit `http://127.0.0.1:8009/`. Resizes, Power Mode, host FPS, pause and simulated context loss behave as in the checks above, with no console errors or external requests. A lost context starts the plasma again.
2. Pass: the picture fades in within about two seconds. Glowing threads lie along the field, continuous from the inner column to the outer edge, and break outwards at the right-hand limb without a visible repeat, flicker or grid noise. No cut-off arcs in the light beside the column.
3. Set `viewpoint` to `section`. Pass: mushroom-shaped filaments cross the separatrix on the outer side only, the inner side stays smooth, and the bright legs meet at the X-point and end on the divertor.
4. Set `confinement` to `h-mode`. Pass: the edge calms within a few seconds without a burst at the switch, then a ring of filaments bursts out every ten to thirty seconds at the default speed. `heating` 0 and 100 stay stable for several minutes in both modes.
5. Click, drag and hover on the edge in both views: a click leaves a bright filament where it hit, which then drifts outwards. `flow_vitality` 0 stands still, the pointer included. Try each `color_palette`.

### Aurelia browser checks

1. Run `python3 -m http.server 8010 --bind 127.0.0.1 -d wallpapers/aurelia` and visit `http://127.0.0.1:8010/`. Expect a full-window underwater scene within about a second, no overlays, no console errors and no external requests. Repeat the landscape and portrait resize, Power Mode, host FPS, pause and context-loss checks above. The animals resume in place.
2. Watch the bells contract and surge, with the folded arms and long strands trailing. An automatic glow should start in the first ten seconds at defaults. Look for light moving from crown to rim and down the tentacles. Set `pulse_frequency` to 0. After any current wave passes, only clicks should start a new one.
3. Move, drag and click in dark water. Expect a faint sparkling wake, a stronger wake and a cloud of lights followed by the bells lighting up in order of distance. Try each `mouse_mode`. At `flow_vitality` 0 the scene stays still, including pointer interaction.
4. Try all four palettes, `sunbeams` 0 and 100, and `jelly_count` 1 and 12. The close animal stays in place as the others fade in or out. Changing the seed restarts the scene. Stop the server.

### Manual WallpaperMachine check

1. Link the parent `wallpapers` directory once: Settings → Library & Steam → Linked folders → Link Folder… (`设置 → 壁纸库与 Steam → 已关联的文件夹 → 关联文件夹…`). Every package directory in it becomes its own wallpaper. After that, saved edits and new packages reach the library by themselves within seconds, with no re-import (checked on 1.24.0: about 4 seconds for an edit).
   - Move library copies that were imported by hand to the Trash before linking. A link never updates or counts a wallpaper it did not import itself, so those copies stay stale and the folder can show 0 wallpapers. For the same reason, do not use `+ Import` (`+ 导入`) for a package the link should follow.
   - Link `wallpapers`, never a single package directory: only the top level of a linked folder is read, so a package's `preview.jpg` and `index.html` would be imported as two separate wallpapers.
   - Keep Mirror deletions (`同步删除`) off. The library follows the checked-out branch, and with it on, switching to a branch without a package removes that wallpaper from the library.
   - Before checking, make sure the branch under test is checked out in the linked directory; a separate worktree is not followed.
2. Pass: each package appears in the library with its title and preview image; applied, it fills every display on Retina without black screen, clipping, stretching or white borders; it matches the browser look; the pointer stirs the fluid on the desktop.
3. With the page inspectable, its console shows no errors, in particular no `file://` texture security error for `LDR_LLL1_0.png`.
4. Every product package. Pass: with the app in Simplified Chinese the panel shows the headings 画面, 动态 and 互动与性能, each folding on a click, no `ui_pw_` token and no English label; with the app in English the same rows read in English. Every panel opens with 配色 and ends with 鼠标互动, 画质与功耗, 画面种子. Hints sit on their own small line under a slider or the seed field, and no menu option is cut off. Hidden controls: 闪电频率 in Fluid Storm while 颜料来源 is 自动滴落, 轮换间隔 in Fluid Flow and Fluid Drift while 流动方式 is not 自动轮换, and 雨势 in Clearwater and 发光频率 in Aurelia while 速度 is 0. Settings saved before the relabelling keep their values, since keys and option values did not change.
5. Settings behaviour. Changing 画面种子 restarts the scene, and the same text replays the same start. 流动方式 also restarts Fluid Flow and 颜料来源 also restarts Fluid Storm; every other control applies in place without a clear. 画质与功耗 switches smoothly between its three options with no console errors, and host pause/resume is clean. Previously cached `visual_mode` payloads and retired `flow_pattern` values (`blank-start`, `turbulence`, `lightning`) are ignored in Fluid Flow.
6. Fluid Flow, Fluid Storm and Fluid Drift. 仅鼠标 stops automatic drops in Fluid Flow while the flow keeps driving pointer paint; with 鼠标互动 off it stays dark. In Fluid Storm, 闪电频率 changes only the automatic strike cadence and 速度 only the flow; check all three 颜料来源 options, desktop primary presses (stationary clicks included), Retina line width and flash comfort on M5. In Fluid Drift, each 鼠标互动 option allows only its own strokes (移动与拖动 stirs gently on a move and harder on a drag, 仅拖动 only on a drag, 关闭 never), 画质与功耗 keeps the composition with no banding or grid artifacts, 流动方式 crossfades, 速度 0 stops the currents while the pointer still stirs, and over several minutes untouched the two colours stay distinct at roughly 40% to 65% coverage with no fade to black, no grey or lilac wash and no colour lost.
7. Fluid Vorticity only. Check all twelve controls, including contour and color bar switches. Repeat the browser observations on the desktop and verify that changing power modes keeps the flow visible. This package uses no dithering texture.
8. Thunderhead, Event Horizon, Clearwater, Morphogen, Murmuration and Separatrix. Check all seven controls of Thunderhead and eight of each other. Only 画面种子 restarts the scene. Desktop primary presses should call lightning, drop gas, make a ring, clear a patch that grows back, scatter the birds or fire a plasma filament.
9. Aurelia. Check all eight controls, the wake and click response on the desktop, and the glow passing from bell to bell. Only 画面种子 restarts the scene.

## CI

GitHub Actions runs `sh scripts/smoke.sh` as `smoke` on pull requests to `main` and pushes to `main`. The separate `agov-risk` job checks the full change history on branch pushes. Routine delivery requires both checks. Locally, agov runs `scripts/smoke.sh` from a clean export of the commit.

## Actions secrets

No custom Actions secrets are required. The risk check uses the read-only GitHub Actions token to verify owner approval for sensitive changes.

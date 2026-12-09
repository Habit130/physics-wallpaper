# Build and verification

Initialize records what the generator ran. Maintain this repository-owned file by PR (medium floor under `docs/agents/`). Builder runs and checks these procedures. Planner uses them for ticket Verification.

## Commands

The product is static web wallpaper packages under `wallpapers/`, one directory per wallpaper: `wallpapers/fluid-baseline` (`Fluid Baseline`) is the frozen Stage 1 baseline, and `wallpapers/fluid-flow` (`Fluid Flow`) is the Stage 2 wallpaper. There is no build step, bundler or package manager. The verifier needs only macOS system `python3` (3.9 or later, standard library only). The Fluid Flow controller tests need Node.js 18 or later and use only its built-in test runner, with no npm packages (macOS does not ship Node.js; tested with Node.js 24). Run every command from the repository root.

| Check | Command | Passes when |
| --- | --- | --- |
| Package contract | `python3 tools/verify_package.py wallpapers/*/` | Exit 0 and one `OK` line per package (`wallpapers/fluid-baseline` and `wallpapers/fluid-flow`) |
| Verifier unit tests | `python3 -m unittest discover -s tools/tests -v` | Exit 0 and `OK` |
| Fluid Flow controller tests | `node --test tools/tests/fluid-flow-controller.test.js` | Exit 0, a non-zero test count and `fail 0` |

Name the test file as above: Node.js versions differ in how they expand a directory or glob given to `--test`. The controller tests load `wallpapers/fluid-flow/controller.js`, the Simulation State Controller, and check through its public interface, `step(dt)` returning `{ clear, field, splats }`. They read the Driving Field descriptor (`field`) with a JavaScript copy of the solver's force-pass formula (`solver.js`), so a change to one needs the same change to the other. The splat `sigma` convention is shared the same way: the controller converts the pointer's upstream radius to `sigma`, and the solver's splat pass turns `sigma` back into the upstream shader metric; the tests pin only the controller side. They cover:

- `Initial Seed` determinism of both the Driving Field and the dye drops;
- the five presets: distinct flow structures that keep evolving, never loop with any period from 20 seconds to 5 minutes, reach the whole interior, and calm toward the walls with no wall jets;
- no autonomous splat carrying velocity, so there is no point emitter;
- Dye Replenishment: about one sparse drop a second, each wide, low-peak, ramped in over about a third of a second, kept away from the walls and sized the same in landscape and portrait;
- Random Cycle crossfades that change the field in small steps without clearing, and the rotation order;
- Blank Start: dormancy, a first stroke that wakes a gradual field running along the stroke, and silence with the mouse Off;
- Flow Vitality: 0 stops the field and the drops while the pointer still stirs, and higher vitality gives a stronger, faster field without more dye;
- the three mouse modes, pointer dye bounds, and the pointer stroke size at any aspect;
- the `applyUserProperties` rules (restart on `initial_seed` or `flow_pattern` only, partial deliveries, slider clamping) and that every `project.json` default and combo option matches the controller;
- the three `visual_mode` values (`silk-dye` default, `particle-trails`, `liquid-ripples`): switching among them in any order never restarts or changes the evolution, and an unknown value keeps the current mode.

The renderers themselves (WebGL) have no automated test; the manual browser and WallpaperMachine checks below cover them.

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

   Coverage depends on the refresh rate: each frame's advection smooths the dye, so a 120 Hz display shows less fluid than a 60 Hz one. Judge the look on the target display.
3. With no host in a browser the defaults apply. To try other settings, call the host listener from the console, for example `wallpaperPropertyListener.applyUserProperties({ flow_pattern: { value: 'blank-start' } })`. Pass:
   - each of the five presets shows its own large-scale structure;
   - Random Cycle (`auto_rotate` `10m`) crossfades to another preset without clearing;
   - Blank Start clears and stays dark until the pointer moves, then a gradual full-screen flow wakes and runs along the stroke;
   - Blank Start with `mouse_mode` `off` stays dark and silent;
   - `flow_vitality` 0 stops the autonomous flow and the dye drops, while the pointer still stirs.
4. Visual modes, switched from the console with `wallpaperPropertyListener.applyUserProperties({ visual_mode: { value: 'particle-trails' } })` (then `'liquid-ripples'`, then `'silk-dye'`), each watched for a minute. Pass:
   - **Flow-Field Particle Trails**: fine one-pixel luminous streamlines of medium length follow the flow, vortices and shear layers read clearly, still regions stay dark, and there is no coloured smoke, no dots or arrows;
   - **Liquid Surface Ripples**: a deep dark liquid surface whose soft sheen and highlights move with the flow, with no grid, stripe or speckle pattern and no hard plastic emboss;
   - each switch keeps the fluid running without a restart; Particle Trails builds its trails up again over about a second after the switch;
   - with each mode, `color_palette` switches fade in place, and under `moonlit-silver` the trails are pure starlight silver;
   - resizing the window and switching modes many times leaves no console errors.
5. Stop the server.

### Manual WallpaperMachine check

1. In WallpaperMachine choose `+ Import` (`+ 导入`) and pick one package directory, `wallpapers/fluid-baseline` or `wallpapers/fluid-flow`; repeat for the other. Do not use Linked Folders: on WallpaperMachine 1.18.2, linking the parent `wallpapers` directory reported 0 wallpapers, and linking one package directory imported its files one by one instead of the wallpaper (ticket #5).
2. Pass: each package appears in the library with its title and preview image; applied, it fills every display on Retina without black screen, clipping, stretching or white borders; it matches the browser look; the pointer stirs the fluid on the desktop.
3. With the page inspectable, its console shows no errors, in particular no `file://` texture security error for `LDR_LLL1_0.png`.
4. Fluid Flow only. Pass: the properties panel shows exactly seven controls in this order: Visual Mode (Silk Dye, Flow-Field Particle Trails, Liquid Surface Ripples; Silk Dye by default), Color Palette, Startup / Flow Pattern, Initial Seed, Flow Vitality, Auto-Rotate Interval, Mouse Interaction. Changing Initial Seed or Startup / Flow Pattern restarts the fluid at once, and the same seed replays the same start; every other control changes in place without clearing the fluid. Blank Start stays dark until the first pointer stroke wakes it; Blank Start with Mouse Interaction Off stays dark with no text. Hover + Drag stirs on hover and harder on drag, Drag Only only on drag, Off not at all. Flow Vitality 0 stops the autonomous flow while the pointer still stirs. Across the presets and Blank Start: no visible source, dead region or loop, and a calm Rose Dusk Pink look at roughly 30% to 50% coverage. Each of the three visual modes renders smoothly on Retina with the look described in the browser check, and switching modes or palettes keeps the flow running.

## CI

The only workflows are the generator's governance workflows; there is no product build or test CI.

| Workflow | Job | Trigger | Covers |
| --- | --- | --- | --- |
| `governance-gate` | `governance-gate` | `pull_request_target` on PRs to `main` (opened, edited, synchronize, reopened) | PR governance inputs; no Verification command |
| `merge-watch` | `merge-watch` | push to `main`; completed workflow runs on `main` | Miss records after merge; not a PR check |

Required checks: the fixed `governance-gate` check only; the record confirms no additional required check. The gate first applies on the PR after the Initialize PR.

## Actions secrets

CI uses no Actions secret.

For the owner action follow `AGENTS.md`, Secrets. Use the ticket fields from `planner.md`, Tickets.

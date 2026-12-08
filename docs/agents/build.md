# Build and verification

Initialize records what the generator ran. Maintain this repository-owned file by PR (medium floor under `docs/agents/`). Builder runs and checks these procedures. Planner uses them for ticket Verification.

## Commands

The product is static web wallpaper packages under `wallpapers/`, one directory per wallpaper (`wallpapers/fluid-baseline` is the frozen Stage 1 baseline). There is no build step, bundler or package manager. Tools need only macOS system `python3` (3.9 or later, standard library only). Run every command from the repository root.

| Check | Command | Passes when |
| --- | --- | --- |
| Package contract | `python3 tools/verify_package.py wallpapers/*/` | Exit 0 and one `OK` line per package |
| Verifier unit tests | `python3 -m unittest discover -s tools/tests -v` | Exit 0 and `OK` |

The verifier checks each package's `project.json` (valid JSON, `type` is `web`, non-empty `title` and `description`, existing `file` entry HTML and `preview` image); every local file the entry HTML references (`src`, `srcset`, `href`, `imagesrcset`, `<object data>`, `poster`, CSS `url()` and `@import`, following stylesheets to any depth), plus the files its scripts load (external scripts it references and inline `<script>` blocks): a string literal given as the first argument of a call named `load…`, `…Load…`, `…Texture…`, `…Image…` or `…Fetch…`, or assigned to `.src`, resolved against the entry HTML. Attribute values are checked after character-reference decoding, so an encoded `http`, `https`, `ws`, `wss`, `ftp` or `file` URL is still rejected; the `LICENSE`, which must match the upstream MIT text; and the `UPSTREAM.md` provenance record, whose `Repository:` and `Commit:` lines must name the pinned upstream set in the verifier. It also scans every HTML, JS and CSS file for remote URLs (including protocol-relative ones), `file:` URLs, and analytics or promo code. Only a license notice in a block comment at the very start of a JS or CSS file is exempt from that scan. A package built from another upstream commit needs that pin updated in the verifier.

### Supported hosts

| Host | Loading | Status |
| --- | --- | --- |
| WallpaperMachine | `file://` in WKWebView with its `allowFileAccessFromFileURLs` and `allowUniversalAccessFromFileURLs` settings | Supported; the dithering texture loads with no console error (pre-merge smoke on PR #6) |
| Desktop browser | `http://127.0.0.1` through the local server below | Supported; used for the manual browser check |
| Desktop browser | `file://` opened directly | Not supported: Chrome, and WebKit without the settings above, block the dithering texture (`texImage2D` `SecurityError`) and render with a 1x1 fallback. habit chose this over inlining the texture (PR #6). |

### Manual browser check

Check in a browser through a local server (see Supported hosts):

1. `python3 -m http.server 8000 --bind 127.0.0.1 -d wallpapers/fluid-baseline`
2. Open `http://127.0.0.1:8000/` with the developer console open. Pass: full-window fluid with initial splats, the pointer stirs it, no panel or other overlay, no console errors, and no requests outside `127.0.0.1` in the network panel.
3. Open `http://127.0.0.1:8000/?debug=1`. Pass: the dat.GUI panel shows in the top-right corner, and the console holds exactly one line of the form `[fluid-baseline] <WebGL version> | canvas <W>x<H> px | DPR <n>`, with no errors.
4. Stop the server.

### Manual WallpaperMachine check

1. In WallpaperMachine add the repository's `wallpapers` directory under Linked Folders (or import one package directory).
2. Pass: each package appears in the library with its title and preview image; applied, it fills every display on Retina without black screen, clipping, stretching or white borders; it matches the browser look; the pointer stirs the fluid on the desktop.
3. With the page inspectable, its console shows no errors, in particular no `file://` texture security error for `LDR_LLL1_0.png`.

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

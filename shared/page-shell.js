// Shared browser page lifecycle shell for WallpaperMachine web wallpapers.
//
// Owns the cross-cutting DOM and WebView rules so individual wallpaper
// `main.js` files only wire their GPU solver and renderer:
//   - Wait 400 ms after window load (or immediately if readyState is complete)
//     before stepping autonomously so saved host properties apply before the
//     first frame moves.
//   - Do not seed initial `document.hidden`: an occluded desktop wallpaper
//     WebView can report `hidden === true` permanently without firing
//     `visibilitychange`. Browser tabs still pause on `visibilitychange` until
//     the host connects (`host.delivered`), after which host `setPaused` is the
//     sole pause authority.
//   - While paused, hidden, context-lost or without WebGL, schedule zero
//     animation frames and drop pointer button state cleanly.
//   - Defer GPU rebuilds after `webglcontextrestored` if another pause source
//     is still active, and stay silent (no console errors or retry loops) when
//     WebGL is unavailable.

(function (root) {
    'use strict';

    const DEFAULT_WAIT_MS = 400;
    const DEFAULT_FADE_SECONDS = 1.5;

    function createPaletteFader (palettes, fallbackId, fadeSeconds) {
        const duration = fadeSeconds || DEFAULT_FADE_SECONDS;
        let paletteId = null;
        let paletteFrom = null;
        let paletteShown = null;
        let paletteFade = 1;

        return function paletteFor (id, dt) {
            const target = palettes.byId[id] || palettes.byId[fallbackId];
            if (paletteId === null) {
                paletteId = id;
                paletteShown = target;
            } else if (id !== paletteId) {
                paletteId = id;
                paletteFrom = paletteShown;
                paletteFade = 0;
            }
            if (paletteFade < 1) {
                paletteFade = Math.min(1, paletteFade + dt / duration);
                const k = paletteFade * paletteFade * (3 - 2 * paletteFade);
                paletteShown = palettes.blend(paletteFrom, target, k);
            } else {
                paletteShown = target;
            }
            return paletteShown;
        };
    }

    // Mounts a wallpaper page loop onto `canvas`.
    // Options:
    //   canvas             target <canvas> element
    //   host               WallpaperHost bridge ({ connect, delivered })
    //   controller         Simulation State Controller instance
    //   buildGpu()         initializes GPU services; returns truthy on success
    //   dropGpu()          clears GPU references on context loss without disposing
    //   onBeforeFrame()    resizes canvas / applies live Power Mode changes
    //   onWaitingFrame()   optional draw while waiting for first host delivery
    //   onStepFrame(cmd)   advances GPU simulation and renders one due frame
    //   onUserProperties() optional hook after applyUserProperties
    //   onPress(x, y)      optional primary-button press callback in UV space
    //   deferGpuUntilReady when true, delays initial buildGpu() until running
    function mount (options) {
        const canvas = options.canvas;
        const host = options.host || root.WallpaperHost;
        const controller = options.controller;
        const waitMs = options.hostWaitMs || DEFAULT_WAIT_MS;
        const deferGpu = !!options.deferGpuUntilReady;

        let running = false;
        let rafId = null;
        let hasGpu = false;
        let unavailable = false;
        let rebuildPending = false;
        let buttonDown = false;

        function isPaused () {
            return controller.getState().paused;
        }

        function canSchedule () {
            if (unavailable || isPaused()) return false;
            if (deferGpu && !running) return false;
            return hasGpu || (deferGpu && running);
        }

        function schedule () {
            if (rafId !== null || !canSchedule()) return;
            rafId = root.requestAnimationFrame(frame);
        }

        function cancelScheduled () {
            if (rafId !== null) {
                root.cancelAnimationFrame(rafId);
                rafId = null;
            }
        }

        function ensureGpu () {
            if (hasGpu) return true;
            if (unavailable) return false;
            if (options.buildGpu()) {
                hasGpu = true;
                rebuildPending = false;
                return true;
            }
            hasGpu = false;
            unavailable = true;
            return false;
        }

        function clearPointer () {
            buttonDown = false;
            controller.pointer(null);
        }

        function frame (now) {
            rafId = null;
            if (unavailable || isPaused()) return;
            if (!ensureGpu()) return;
            if (options.onBeforeFrame) options.onBeforeFrame();

            if (!running) {
                if (options.onWaitingFrame) options.onWaitingFrame();
                schedule();
                return;
            }

            const commands = controller.tick(now);
            if (commands) options.onStepFrame(commands);
            else if (options.onIdleTick) options.onIdleTick();
            schedule();
        }

        function onPauseChange () {
            if (isPaused()) {
                clearPointer();
                cancelScheduled();
            } else {
                if (rebuildPending && !hasGpu) {
                    unavailable = false;
                    if (!deferGpu || running) ensureGpu();
                }
                schedule();
            }
        }

        host.connect({
            applyUserProperties (properties) {
                controller.applyUserProperties(properties);
                running = true;
                if (options.onUserProperties) options.onUserProperties();
                // Once the host delivers properties, its setPaused signal owns
                // pause state so an occluded desktop WebView never freezes.
                controller.setDocumentHidden(false);
                onPauseChange();
            },
            applyGeneralProperties (properties) {
                controller.applyGeneralProperties(properties);
            },
            setPaused (paused) {
                controller.setPaused(paused);
                onPauseChange();
            },
        });

        root.document.addEventListener('visibilitychange', () => {
            controller.setDocumentHidden(root.document.hidden && !host.delivered);
            onPauseChange();
        });

        canvas.addEventListener('webglcontextlost', event => {
            event.preventDefault();
            buttonDown = false;
            controller.setContextLost(true);
            cancelScheduled();
            hasGpu = false;
            options.dropGpu();
        });

        canvas.addEventListener('webglcontextrestored', () => {
            unavailable = false;
            controller.contextRestored();
            if (isPaused()) {
                rebuildPending = true;
                return;
            }
            if (deferGpu && !running) {
                rebuildPending = true;
                return;
            }
            if (!ensureGpu()) return;
            schedule();
        });

        function canInteract () {
            return !unavailable && !isPaused() && (hasGpu || (deferGpu && running));
        }

        function sample (event, press) {
            if (!canInteract()) return;
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const x = (event.clientX - rect.left) / rect.width;
            const y = 1 - (event.clientY - rect.top) / rect.height;
            if (press && options.onPress) options.onPress(x, y);
            controller.pointer({ x, y, down: buttonDown }, rect.width / rect.height);
        }

        root.addEventListener('mousedown', event => {
            if (!canInteract()) return;
            const primary = event.button === 0;
            if (primary) buttonDown = true;
            sample(event, primary);
        });
        root.addEventListener('mousemove', event => sample(event, false));
        root.addEventListener('mouseup', event => {
            if (event.button === 0) buttonDown = false;
            sample(event, false);
        });
        root.addEventListener('mouseout', event => {
            if (!event.relatedTarget) clearPointer();
        });
        root.addEventListener('blur', clearPointer);

        if (!deferGpu && !ensureGpu()) return;

        function startSoon () {
            root.setTimeout(() => {
                running = true;
                if (options.onReadyTimeout) options.onReadyTimeout();
                schedule();
            }, waitMs);
        }
        if (root.document.readyState === 'complete') startSoon();
        else root.addEventListener('load', startSoon);

        schedule();
    }

    root.WallpaperShell = { mount, createPaletteFader };
})(typeof window !== 'undefined' ? window : globalThis);

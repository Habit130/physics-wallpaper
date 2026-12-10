// Fluid Drift: the page. Connects the host bridge and the pointer to the
// Simulation State Controller, carries out its commands on the GPU solver and
// the marbling medium, feeds the medium's coverage readings back, and draws
// each stepped frame with the marbling display.
//
// The page loop is a thin shell over the controller's pacing gate: tick()
// decides whether a frame steps, and while any pause source is active (host
// pause, hidden document, lost WebGL context) no frame is scheduled at all,
// so no simulation step, no GPU pass and no readback polling runs. Power
// Mode changes are applied to the canvas, solver and medium budgets when the
// loop next runs, in place, without clearing the marbling field. A lost
// context drops the GPU objects without disposing them on the dead context
// (which also discards any in-flight readback handle); the restored context
// rebuilds them at the active profile and the controller re-lays the medium
// from its seeded layout once.

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift;
    const canvas = document.getElementsByTagName('canvas')[0];

    // The host delivers saved properties just after load. Wait this long for
    // them before the medium is laid out, so a saved seed applies before
    // anything moves; a plain browser starts after the wait.
    const HOST_WAIT_MS = 400;
    const PALETTE_FADE_SECONDS = 1.5;

    const controller = FluidDrift.controller.createController();
    // The initial document.hidden snapshot is deliberately not seeded: a
    // desktop wallpaper WebView reports hidden=true for the whole time it is
    // displayed on the desktop (an occluded background window that never
    // fires visibilitychange), which would pause the page forever. Hidden
    // still pauses through visibilitychange events, until the host connects;
    // after that the host's setPaused is the authority (see below).

    let running = false;
    let rafId = null;
    let gpu = null;
    let solver = null;
    let medium = null;
    let display = null;
    let appliedPowerMode = null;
    let rebuildPending = false;
    let buttonDown = false;

    // The palette follows color_palette, fading over PALETTE_FADE_SECONDS.
    const palettes = FluidDrift.palettes;
    let paletteId = null;
    let paletteFrom = null;
    let paletteShown = null;
    let paletteFade = 1;
    function paletteFor (id, dt) {
        const target = palettes.byId[id] || palettes.byId['rose-lavender'];
        if (paletteId === null) {
            paletteId = id;
            paletteShown = target;
        } else if (id !== paletteId) {
            paletteId = id;
            paletteFrom = paletteShown;
            paletteFade = 0;
        }
        if (paletteFade < 1) {
            paletteFade = Math.min(1, paletteFade + dt / PALETTE_FADE_SECONDS);
            const k = paletteFade * paletteFade * (3 - 2 * paletteFade);
            paletteShown = palettes.blend(paletteFrom, target, k);
        } else {
            paletteShown = target;
        }
        return paletteShown;
    }

    function profile () {
        return controller.getState().profile;
    }

    function schedule () {
        if (rafId !== null || !gpu) return;
        if (controller.getState().paused) return;
        rafId = root.requestAnimationFrame(frame);
    }

    function cancelScheduled () {
        if (rafId !== null) {
            root.cancelAnimationFrame(rafId);
            rafId = null;
        }
    }

    // (Re)creates the GPU services at the active Power Mode profile.
    function buildGpu () {
        gpu = FluidDrift.gl.create(canvas);
        if (!gpu) {
            solver = null;
            medium = null;
            display = null;
            return false;
        }
        gpu.resizeCanvas(profile().maxDpr);
        controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver = FluidDrift.solver.create(gpu, profile());
        medium = FluidDrift.medium.create(gpu, profile());
        display = FluidDrift.display.create(gpu);
        appliedPowerMode = controller.getState().settings.power_mode;
        return true;
    }

    // Applies a Power Mode switch live: canvas DPR first, then the solver
    // and medium budgets, each reallocating only what actually changes and
    // copying the live velocity and phase fields across.
    function applyQuality () {
        const budgets = profile();
        const changed = gpu.resizeCanvas(budgets.maxDpr);
        if (changed)
            controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver.setQuality(budgets);
        medium.setQuality(budgets);
        appliedPowerMode = controller.getState().settings.power_mode;
    }

    function fitCanvas () {
        if (!gpu.resizeCanvas(profile().maxDpr)) return;
        controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver.resize();
        medium.resize();
    }

    function renderFrame (dt, settings) {
        display.render(medium.phase, solver.fields.dithering, paletteFor(settings.color_palette, dt));
    }

    function frame (now) {
        rafId = null;
        if (!gpu || controller.getState().paused) return;
        if (controller.getState().settings.power_mode !== appliedPowerMode) applyQuality();
        else fitCanvas();

        if (!running) {
            // Still waiting for the host's first delivery: paint the dark
            // empty medium, step nothing.
            renderFrame(0, controller.getState().settings);
            schedule();
            return;
        }

        const commands = controller.tick(now);
        if (!commands) {
            schedule();
            return;
        }
        if (commands.clear) {
            solver.clear();
            medium.reset(commands.layout, commands.medium.targets);
        }
        solver.splat(commands.splats);
        solver.step(commands.dt, commands.field);
        medium.step(commands.dt, solver.fields.velocity, commands.medium);
        const reading = medium.reading();
        if (reading) controller.measure(reading);
        renderFrame(commands.dt, controller.getState().settings);
        schedule();
    }

    function onPauseChange () {
        if (controller.getState().paused) {
            buttonDown = false;
            controller.pointer(null);
            cancelScheduled();
        } else {
            // A context restored while another pause source was active is
            // rebuilt only now, so no GPU work runs under a pause.
            if (rebuildPending && !gpu && buildGpu()) rebuildPending = false;
            schedule();
        }
    }

    FluidDrift.host.connect({
        applyUserProperties (properties) {
            controller.applyUserProperties(properties);
            running = true;
            // The host is present from its first delivery on: its setPaused
            // is the pause authority, so a desktop WebView's permanently
            // hidden report must not keep the wallpaper paused.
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

    document.addEventListener('visibilitychange', () => {
        controller.setDocumentHidden(document.hidden && !FluidDrift.host.delivered);
        onPauseChange();
    });

    canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        controller.setContextLost(true);
        cancelScheduled();
        buttonDown = false;
        // Drop the stale GPU references without disposing them: the context
        // is gone, so delete calls on it cannot be assumed to work. Any
        // in-flight readback handle goes with the medium reference.
        gpu = null;
        solver = null;
        medium = null;
        display = null;
        appliedPowerMode = null;
    });

    canvas.addEventListener('webglcontextrestored', () => {
        controller.contextRestored();
        if (controller.getState().paused) {
            rebuildPending = true;    // rebuilt when the last pause source clears
            return;
        }
        if (!buildGpu()) return;      // no WebGL to rebuild with: stay dark
        schedule();
    });

    // Pointer: texture coordinates (y up) and the primary button state.
    function sample (event) {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        controller.pointer({
            x: (event.clientX - rect.left) / rect.width,
            y: 1 - (event.clientY - rect.top) / rect.height,
            down: buttonDown,
        });
    }
    function leave () {
        buttonDown = false;
        controller.pointer(null);
    }
    root.addEventListener('mousedown', event => {
        if (event.button === 0) buttonDown = true;
        sample(event);
    });
    root.addEventListener('mousemove', sample);
    root.addEventListener('mouseup', event => {
        if (event.button === 0) buttonDown = false;
        sample(event);
    });
    root.addEventListener('mouseout', event => {
        if (!event.relatedTarget) leave();
    });
    root.addEventListener('blur', leave);

    if (!buildGpu()) return;                // without WebGL the page stays dark and silent

    function startSoon () {
        setTimeout(() => { running = true; }, HOST_WAIT_MS);
    }
    if (document.readyState === 'complete') startSoon();
    else root.addEventListener('load', startSoon);

    schedule();
})(window);

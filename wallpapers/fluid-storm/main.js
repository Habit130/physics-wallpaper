// Fluid Storm: the page. Connects the host bridge and the pointer to the
// Simulation State Controller, carries out its splats and Driving Field on the
// GPU solver, and draws each stepped frame with the Silk Dye renderer.
//
// The page loop is a thin shell over the controller's pacing gate: tick()
// decides whether a frame steps, and while any pause source is active (host
// pause, hidden document, lost WebGL context) no frame is scheduled at all,
// so no simulation step and no GPU pass runs. Power Mode changes are applied
// to the canvas, solver and renderer budgets when the loop next runs, in
// place, without clearing the fluid. A lost context drops the GPU objects
// without disposing them on the dead context; the restored context rebuilds
// them at the active profile (deferred while another pause source is
// active) and the controller clears the fresh fields once.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow;
    const canvas = document.getElementsByTagName('canvas')[0];

    // The host delivers saved properties just after load. Wait this long for
    // them before the fluid starts, so a saved dye source or seed applies
    // before anything moves; a plain browser starts after the wait.
    const HOST_WAIT_MS = 400;
    const PALETTE_FADE_SECONDS = 1.5;
    // The one renderer the page draws with. A legacy cached visual_mode
    // payload from an older install names a renderer that no longer exists;
    // the controller ignores it, so this never changes.
    const RENDERER_ID = 'silk-dye';

    const controller = FluidFlow.controller.createController();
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
    let renderer = null;
    let appliedPowerMode = null;
    let rebuildPending = false;
    let time = 0;
    let buttonDown = false;

    // The palette follows color_palette, fading over PALETTE_FADE_SECONDS.
    const palettes = FluidFlow.palettes;
    let paletteId = null;
    let paletteFrom = null;
    let paletteShown = null;
    let paletteFade = 1;
    function paletteFor (id, dt) {
        const target = palettes.byId[id] || palettes.byId['rose-dusk'];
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
        gpu = FluidFlow.gl.create(canvas);
        if (!gpu) {
            solver = null;
            renderer = null;
            return false;
        }
        gpu.resizeCanvas(profile().maxDpr);
        controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver = FluidFlow.solver.create(gpu, profile());
        renderer = null;
        appliedPowerMode = controller.getState().settings.power_mode;
        return true;
    }

    // Applies a Power Mode switch live: canvas DPR first, then the solver
    // and renderer budgets, each reallocating only what actually changes.
    function applyQuality () {
        const budgets = profile();
        const changed = gpu.resizeCanvas(budgets.maxDpr);
        if (changed)
            controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver.setQuality(budgets);
        if (renderer) {
            const reallocated = typeof renderer.setQuality === 'function'
                ? renderer.setQuality(budgets) : false;
            if (changed && !reallocated) renderer.resize();
        }
        appliedPowerMode = controller.getState().settings.power_mode;
    }

    function fitCanvas () {
        if (!gpu.resizeCanvas(profile().maxDpr)) return;
        controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
        solver.resize();
        if (renderer) renderer.resize();
    }

    // Silk Dye is the only renderer; the registry still resolves it so a
    // future renderer can plug in without touching the solver.
    function activeRenderer () {
        if (!renderer) renderer = FluidFlow.renderers.create(RENDERER_ID, gpu, profile());
        return renderer;
    }

    function renderFrame (dt) {
        const active = activeRenderer();
        active.update(solver.fields, dt);
        const palette = paletteFor(controller.getState().settings.color_palette, dt);
        active.render(solver.fields, palette, { time });
        solver.flash(palette.glow);
    }

    function frame (now) {
        rafId = null;
        if (!gpu || controller.getState().paused) return;
        if (controller.getState().settings.power_mode !== appliedPowerMode) applyQuality();
        else fitCanvas();

        if (!running) {
            // Still waiting for the host's first delivery: paint the dark
            // solver fields, step nothing.
            renderFrame(0);
            schedule();
            return;
        }

        const commands = controller.tick(now);
        if (!commands) {
            schedule();
            return;
        }
        simulate(commands);
        let dt = commands.dt;
        if (commands.following) {
            for (const substep of commands.following) {
                simulate(substep);
                dt += substep.dt;
            }
        }
        renderFrame(dt);
        schedule();
    }

    function simulate (commands) {
        if (commands.clear) solver.clear();
        solver.splat(commands.splats);
        // A zero-time Lightning resume redraws the existing fields. Even a
        // dt=0 pressure projection would change the next simulation state.
        if (!commands.strikes || commands.dt > 0 || commands.clear)
            solver.step(commands.dt, commands.field);
        // Inject at the frame boundary so the first picture shows the complete
        // path before fast advection tears it apart.
        if (commands.strikes) solver.discharge(commands.strikes);
        time += commands.dt;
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

    FluidFlow.host.connect({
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
        controller.setDocumentHidden(document.hidden && !FluidFlow.host.delivered);
        onPauseChange();
    });

    canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        controller.setContextLost(true);
        cancelScheduled();
        buttonDown = false;
        // Drop the stale GPU references without disposing them: the context
        // is gone, so delete calls on it cannot be assumed to work.
        gpu = null;
        solver = null;
        renderer = null;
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
    function sample (event, press = false) {
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const x = (event.clientX - rect.left) / rect.width;
        const y = 1 - (event.clientY - rect.top) / rect.height;
        if (press) controller.click(x, y);
        controller.pointer({ x, y, down: buttonDown });
    }
    function leave () {
        buttonDown = false;
        controller.pointer(null);
    }
    root.addEventListener('mousedown', event => {
        if (event.button === 0) buttonDown = true;
        sample(event, event.button === 0);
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

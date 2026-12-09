// Fluid Flow: the page. Connects the host bridge and the pointer to the
// Simulation State Controller, carries out its splats and Driving Field on the
// GPU solver, and draws each frame with the Silk Dye renderer.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow;
    const canvas = document.getElementsByTagName('canvas')[0];

    // The host delivers saved properties just after load. Wait this long for
    // them before the fluid starts, so a saved Blank Start or seed applies
    // before anything moves; a plain browser starts after the wait.
    const HOST_WAIT_MS = 400;
    // Longest step per frame, for the solver and the controller alike. Below
    // 30 frames a second the fluid runs slower than real time, and so does
    // the Auto-Rotate clock, which counts simulated seconds.
    const MAX_DT = 1 / 30;
    const PALETTE_FADE_SECONDS = 1.5;
    // The one renderer the page draws with. A legacy cached visual_mode
    // payload from an older install names a renderer that no longer exists;
    // the controller ignores it, so this never changes.
    const RENDERER_ID = 'silk-dye';

    const controller = FluidFlow.controller.createController();
    let running = false;
    FluidFlow.host.connect(properties => {
        controller.applyUserProperties(properties);
        running = true;
    });

    const gpu = FluidFlow.gl.create(canvas);
    if (!gpu) return;                // without WebGL the page stays dark and silent
    gpu.resizeCanvas();
    const solver = FluidFlow.solver.create(gpu);
    const gl = gpu.gl;
    controller.setAspect(gl.drawingBufferWidth / gl.drawingBufferHeight);

    function startSoon () {
        setTimeout(() => { running = true; }, HOST_WAIT_MS);
    }
    if (document.readyState === 'complete') startSoon();
    else root.addEventListener('load', startSoon);

    // Pointer: texture coordinates (y up) and the primary button state.
    let buttonDown = false;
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

    // Silk Dye is the only renderer; the registry still resolves it so a
    // future renderer can plug in without touching the solver.
    let renderer = null;
    function activeRenderer () {
        if (!renderer) renderer = FluidFlow.renderers.create(RENDERER_ID, gpu);
        return renderer;
    }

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

    let last = null;
    let time = 0;
    function frame (now) {
        const dt = last === null ? 0 : Math.min(MAX_DT, Math.max(0, (now - last) / 1000));
        last = now;
        if (gpu.resizeCanvas()) {
            controller.setAspect(gl.drawingBufferWidth / gl.drawingBufferHeight);
            solver.resize();
            if (renderer) renderer.resize();
        }

        if (running) {
            time += dt;
            const commands = controller.step(dt);
            if (commands.clear) solver.clear();
            solver.splat(commands.splats);
            solver.step(dt, commands.field);
        }

        const settings = controller.getState().settings;
        const active = activeRenderer();
        active.update(solver.fields, dt);
        active.render(solver.fields, paletteFor(settings.color_palette, dt), { time });
        root.requestAnimationFrame(frame);
    }
    root.requestAnimationFrame(frame);
})(window);

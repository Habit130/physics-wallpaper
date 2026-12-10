// Fluid Drift: the page. Connects the host bridge and the pointer to the
// Simulation State Controller, carries out its commands on the GPU solver and
// the marbling medium, feeds the medium's coverage readings back, and draws
// each frame with the marbling display.

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift;
    const canvas = document.getElementsByTagName('canvas')[0];

    // The host delivers saved properties just after load. Wait this long for
    // them before the medium is laid out, so a saved seed applies before
    // anything moves; a plain browser starts after the wait.
    const HOST_WAIT_MS = 400;
    // Longest step per frame. Below 30 frames a second the fluid runs slower
    // than real time, and so does the Auto-Rotate clock.
    const MAX_DT = 1 / 30;
    const PALETTE_FADE_SECONDS = 1.5;

    const controller = FluidDrift.controller.createController();
    let running = false;
    FluidDrift.host.connect(properties => {
        controller.applyUserProperties(properties);
        running = true;
    });

    const gpu = FluidDrift.gl.create(canvas);
    if (!gpu) return;                // without WebGL the page stays dark and silent
    gpu.resizeCanvas();
    const gl = gpu.gl;
    const solver = FluidDrift.solver.create(gpu);
    const medium = FluidDrift.medium.create(gpu);
    const display = FluidDrift.display.create(gpu);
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

    let last = null;
    function frame (now) {
        const dt = last === null ? 0 : Math.min(MAX_DT, Math.max(0, (now - last) / 1000));
        last = now;
        if (gpu.resizeCanvas()) {
            controller.setAspect(gl.drawingBufferWidth / gl.drawingBufferHeight);
            solver.resize();
            medium.resize();
        }

        if (running) {
            const commands = controller.step(dt);
            if (commands.clear) {
                solver.clear();
                medium.reset(commands.layout, commands.medium.targets);
            }
            solver.splat(commands.splats);
            solver.step(dt, commands.field);
            medium.step(dt, solver.fields.velocity, commands.medium);
            const reading = medium.reading();
            if (reading) controller.measure(reading);
        }

        const settings = controller.getState().settings;
        display.render(medium.phase, solver.fields.dithering, paletteFor(settings.color_palette, dt));
        root.requestAnimationFrame(frame);
    }
    root.requestAnimationFrame(frame);
})(window);

// Fluid Flow: page assembly over the shared WallpaperShell, WallpaperGL and
// SilkEngine modules.

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine;
    const FluidFlow = root.FluidFlow = root.FluidFlow || {};
    FluidFlow.host = root.WallpaperHost;

    const canvas = document.getElementsByTagName('canvas')[0];
    const RENDERER_ID = 'silk-dye';
    const controller = FluidFlow.controller.createController();
    const paletteFor = root.WallpaperShell.createPaletteFader(SilkEngine.palettes, 'rose-dusk');

    let gpu = null;
    let solver = null;
    let renderer = null;
    let appliedPowerMode = null;
    let time = 0;

    function profile () {
        return controller.getState().profile;
    }

    function activeRenderer () {
        if (!renderer) renderer = SilkEngine.renderers.create(RENDERER_ID, gpu, profile());
        return renderer;
    }

    function renderFrame (dt) {
        const active = activeRenderer();
        active.update(solver.fields, dt);
        const palette = paletteFor(controller.getState().settings.color_palette, dt);
        active.render(solver.fields, palette, { time });
    }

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

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        buildGpu () {
            gpu = root.WallpaperGL.create(canvas);
            if (!gpu) {
                solver = null;
                renderer = null;
                return false;
            }
            gpu.resizeCanvas(profile().maxDpr);
            controller.setAspect(gpu.gl.drawingBufferWidth / gpu.gl.drawingBufferHeight);
            solver = SilkEngine.solver.create(gpu, profile());
            renderer = null;
            appliedPowerMode = controller.getState().settings.power_mode;
            return true;
        },
        dropGpu () {
            gpu = null;
            solver = null;
            renderer = null;
            appliedPowerMode = null;
        },
        onBeforeFrame () {
            if (controller.getState().settings.power_mode !== appliedPowerMode) applyQuality();
            else fitCanvas();
        },
        onWaitingFrame () {
            renderFrame(0);
        },
        onStepFrame (commands) {
            if (commands.clear) solver.clear();
            solver.splat(commands.splats);
            solver.step(commands.dt, commands.field);
            time += commands.dt;
            renderFrame(commands.dt);
        },
    });
})(window);

// Fluid Drift: page assembly over the shared WallpaperShell and WallpaperGL
// modules, pairing the Navier-Stokes velocity solver with the marbling medium.

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift = root.FluidDrift || {};
    FluidDrift.host = root.WallpaperHost;

    const canvas = document.getElementsByTagName('canvas')[0];
    const controller = FluidDrift.controller.createController();
    const paletteFor = root.WallpaperShell.createPaletteFader(FluidDrift.palettes, 'rose-lavender');

    let gpu = null;
    let solver = null;
    let medium = null;
    let display = null;
    let appliedPowerMode = null;

    function profile () {
        return controller.getState().profile;
    }

    function renderFrame (dt) {
        const settings = controller.getState().settings;
        display.render(medium.phase, solver.fields.dithering, paletteFor(settings.color_palette, dt));
    }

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

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        buildGpu () {
            gpu = root.WallpaperGL.create(canvas);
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
        },
        dropGpu () {
            gpu = null;
            solver = null;
            medium = null;
            display = null;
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
            if (commands.clear) {
                solver.clear();
                medium.reset(commands.layout, commands.medium.targets);
            }
            solver.splat(commands.splats);
            solver.step(commands.dt, commands.field);
            medium.step(commands.dt, solver.fields.velocity, commands.medium);
            const reading = medium.reading();
            if (reading) controller.measure(reading);
            renderFrame(commands.dt);
        },
    });
})(window);

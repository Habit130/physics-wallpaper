// Fluid Vorticity: page assembly over the shared WallpaperShell.

(function (root) {
    'use strict';

    const Vortex = root.Vortex = root.Vortex || {};
    Vortex.host = root.WallpaperHost;

    const canvas = document.querySelector('canvas');
    const legend = document.getElementById('legend');
    const { createController, grid, profiles } = Vortex.controller;
    const controller = createController();
    const settings = controller.settings;

    let solver = null;
    let display = null;
    let appliedPowerMode = null;
    let dirty = true;

    function fitCanvas () {
        const { power_mode } = settings;
        const ratio = Math.min(root.devicePixelRatio || 1, profiles[power_mode].dpr);
        const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
        const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
        if (width !== canvas.width || height !== canvas.height) {
            canvas.width = width;
            canvas.height = height;
            controller.setAspect(width / height);
            dirty = true;
        }
        if (power_mode !== appliedPowerMode) {
            appliedPowerMode = power_mode;
            dirty = true;
        }
    }

    function render (timing) {
        const { power_mode, field } = settings;
        const restart = controller.takeRestart();
        if (dirty || restart) {
            solver.resize(grid(canvas.width / canvas.height, power_mode), controller.seed, restart);
        }
        if (timing) {
            for (let i = 0; i < timing.steps; i++)
                solver.step(settings, timing.dt, controller.takeImpulse());
        }
        display(solver.measure(field), settings);
        dirty = false;
    }

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        deferGpuUntilReady: true,
        onUserProperties () {
            dirty = true;
        },
        buildGpu () {
            const gpu = Vortex.createGPU(canvas);
            if (!gpu) return false;
            const nextSolver = Vortex.createSolver(gpu);
            const nextDisplay = Vortex.createDisplay(gpu, legend);
            if (gpu.broken) return false;
            solver = nextSolver;
            display = nextDisplay;
            appliedPowerMode = null;
            fitCanvas();
            solver.resize(grid(canvas.width / canvas.height, settings.power_mode), controller.seed, true);
            controller.takeRestart();
            dirty = false;
            return true;
        },
        dropGpu () {
            solver = null;
            display = null;
            appliedPowerMode = null;
            dirty = true;
            legend.hidden = true;
        },
        onBeforeFrame () {
            fitCanvas();
        },
        onStepFrame (timing) {
            render(timing);
        },
        onIdleTick () {
            if (dirty) render(null);
        },
    });
})(window);

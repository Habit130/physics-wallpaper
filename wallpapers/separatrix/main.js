// Separatrix: page assembly over the shared WallpaperShell and WallpaperGL2.

(function (root) {
    'use strict';

    const Separatrix = root.Separatrix = root.Separatrix || {};
    const canvas = document.querySelector('canvas');
    const controller = Separatrix.controller.createController();
    let gpu = null, display = null;

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        deferGpuUntilReady: true,
        onPress (x, y) { controller.click(x, y); },
        buildGpu () {
            gpu = root.WallpaperGL2.create(canvas);
            if (!gpu) return false;
            display = Separatrix.createDisplay(gpu);
            return !gpu.broken && !!display;
        },
        dropGpu () {
            gpu = display = null;
        },
        onStepFrame (frame) {
            const { profile } = controller.getState();
            gpu.resizeCanvas(profile.maxDpr);
            controller.setAspect(canvas.width / canvas.height);
            display.draw(frame, canvas, profile);
        },
    });
})(window);

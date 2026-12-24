// Morphogen: page assembly over the shared WallpaperShell and WallpaperGL2.

(function (root) {
    'use strict';

    const Morphogen = root.Morphogen = root.Morphogen || {};
    const canvas = document.querySelector('canvas');
    const controller = Morphogen.controller.createController();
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
            display = Morphogen.createDisplay(gpu);
            return !gpu.broken && !!display;
        },
        dropGpu () {
            gpu = display = null;
        },
        onStepFrame (frame) {
            const { profile } = controller.getState();
            gpu.resizeCanvas(profile.maxDpr);
            const aspect = canvas.width / canvas.height;
            controller.setAspect(aspect);
            display.draw(frame, aspect, controller.starts);
        },
    });
})(window);

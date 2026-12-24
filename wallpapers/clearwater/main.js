// Clearwater: page assembly over the shared WallpaperShell and WallpaperGL2.

(function (root) {
    'use strict';

    const Clearwater = root.Clearwater = root.Clearwater || {};
    const canvas = document.querySelector('canvas');
    const controller = Clearwater.controller.createController();
    let gpu = null, display = null, sizedFor = null;

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        deferGpuUntilReady: true,
        onPress (x, y) { controller.click(x, y); },
        buildGpu () {
            gpu = root.WallpaperGL2.create(canvas);
            if (!gpu) return false;
            display = Clearwater.createDisplay(gpu);
            sizedFor = null;
            return !gpu.broken && !!display;
        },
        dropGpu () {
            gpu = display = sizedFor = null;
        },
        onStepFrame (frame) {
            const { profile } = controller.getState();
            const resized = gpu.resizeCanvas(profile.maxDpr);
            controller.setAspect(canvas.width / canvas.height);
            if (resized || sizedFor !== profile) {
                display.resize(canvas.width, canvas.height, profile.grid);
                sizedFor = profile;
            }
            display.draw(frame);
        },
    });
})(window);

(function (root) {
    'use strict';

    const canvas = document.querySelector('canvas');
    const controller = root.Aurelia.createController();
    controller.setAspect(canvas.clientWidth / canvas.clientHeight);
    let gpu, display;
    root.WallpaperShell.mount({
        canvas, controller, host: root.WallpaperHost, deferGpuUntilReady: true,
        onPress: controller.click,
        buildGpu () {
            gpu = root.WallpaperGL2.create(canvas);
            if (!gpu) return false;
            display = root.Aurelia.createDisplay(gpu);
            return !gpu.broken;
        },
        dropGpu () { gpu = display = null; },
        onStepFrame (frame) {
            gpu.resizeCanvas(frame.profile.maxDpr);
            const aspect = canvas.width / canvas.height;
            controller.setAspect(aspect);
            display.draw(frame, aspect);
        },
    });
})(window);

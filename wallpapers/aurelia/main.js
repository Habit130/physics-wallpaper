(function (root) {
    'use strict';

    const canvas = document.querySelector('canvas');
    const controller = root.Aurelia.createController();
    controller.setAspect(canvas.clientWidth / canvas.clientHeight);
    let gpu, display, still;
    root.WallpaperShell.mount({
        canvas, controller, host: root.WallpaperHost, deferGpuUntilReady: true,
        onPress: controller.click,
        onUserProperties () { still = false; },
        buildGpu () {
            still = false;
            gpu = root.WallpaperGL2.create(canvas);
            if (!gpu) return false;
            display = root.Aurelia.createDisplay(gpu);
            return !gpu.broken;
        },
        dropGpu () { gpu = display = null; },
        onStepFrame (frame) {
            const resized = gpu.resizeCanvas(frame.profile.maxDpr);
            if (still && !resized) return;
            const aspect = canvas.width / canvas.height;
            controller.setAspect(aspect);
            const settled = display.draw(frame, aspect);
            still = frame.settings.flow_vitality === 0 && settled;
        },
    });
})(window);

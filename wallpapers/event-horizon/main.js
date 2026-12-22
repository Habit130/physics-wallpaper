// Event Horizon: page assembly over the shared WallpaperShell and WallpaperGL2.

(function (root) {
    'use strict';

    const EventHorizon = root.EventHorizon = root.EventHorizon || {};
    const canvas = document.querySelector('canvas');
    const controller = EventHorizon.controller.createController();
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
            display = EventHorizon.createDisplay(gpu);
            sizedFor = null;
            return !gpu.broken && !!display;
        },
        dropGpu () {
            gpu = display = sizedFor = null;
        },
        onStepFrame (frame) {
            const { profile } = controller.getState();
            const resized = gpu.resizeCanvas(profile.maxDpr);
            const aspect = canvas.width / canvas.height;
            controller.setAspect(aspect);
            if (resized || sizedFor !== profile) {
                display.resize(canvas.width, canvas.height, profile.bloomLevels);
                sizedFor = profile;
            }
            display.draw(frame, controller.framing(), aspect);
        },
    });
})(window);

// Thunderhead: page assembly over the shared WallpaperShell and WallpaperGL2.

(function (root) {
    'use strict';

    const Thunderhead = root.Thunderhead = root.Thunderhead || {};
    const { sky } = Thunderhead;
    const { FLASH_SLOTS } = Thunderhead.controller;
    const canvas = document.querySelector('canvas');
    const controller = Thunderhead.controller.createController();
    const FADE_SECONDS = 1.6;

    let gpu = null, clouds = null, display = null;
    let images = null;     // { from, to, next, flashes, bolts }
    let built = 0;         // rows of `next` already marched
    let since = 0;         // phase at which `next` was begun
    let lit = [];          // per slot: { id, rows, key, scene }
    let nextScene = null;
    let look = null;       // sky currently shown, easing towards the hour's

    const profile = () => controller.getState().profile;
    const aspect = () => canvas.width / canvas.height;

    function release (old) {
        [old.from, old.to, old.next, ...old.flashes, ...old.bolts].forEach(t => t.dispose());
    }

    // New sizes for the canvas or Power Mode. A Power Mode change keeps the
    // picture by scaling it across; returns whether it could.
    function allocate () {
        const old = images;
        const { keyShort, litScale } = profile();
        const short = Math.min(keyShort, Math.min(canvas.width, canvas.height));
        const w = Math.round(short * Math.max(1, aspect())), h = Math.round(short * Math.max(1, 1 / aspect()));
        const some = (count, make) => Array.from({ length: count }, make);
        images = {
            from: gpu.target(w, h), to: gpu.target(w, h), next: gpu.target(w, h),
            flashes: some(FLASH_SLOTS, () => gpu.target(Math.ceil(w * litScale), Math.ceil(h * litScale))),
            bolts: some(FLASH_SLOTS, () => gpu.target(w, h)),
        };
        images.profile = profile();
        images.aspect = aspect();
        lit = [];
        const keep = !!old && old.aspect === images.aspect;
        if (keep) {
            copy(old.from, images.from);
            copy(old.to, images.to);
        }
        if (old) release(old);
        return keep;
    }

    function sceneAt (time, hour) {
        const { shape, form } = controller.cellsAt(time);
        return { time, shape, form, aspect: aspect(), light: sky.keyLight(hour).direction };
    }

    // Marches both visible images at once: at start, after a resize or a new seed.
    function rebuild (frame) {
        const { key, hour } = frame;
        clouds.buildKeyframe(images.from, sceneAt(key.from, hour), 0, images.from.h);
        if (key.to === key.from) copy(images.from, images.to);
        else clouds.buildKeyframe(images.to, sceneAt(key.to, hour), 0, images.to.h);
        begin(frame);
        lit = [];
    }

    // Starts the next image, spread over what is left of this interval.
    function begin ({ key, hour }) {
        nextScene = sceneAt(key.next, hour);
        built = 0;
        since = key.phase;
    }

    function copy (source, dest) {
        const { gl } = gpu;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source.fbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dest.fbo);
        gl.blitFramebuffer(0, 0, source.w, source.h, 0, 0, dest.w, dest.h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    }

    function advance (frame) {
        const { key } = frame;
        if (key.swap) {
            clouds.buildKeyframe(images.next, nextScene, built, images.next.h);
            const old = images.from;
            images.from = images.to;
            images.to = images.next;
            images.next = old;
            begin(frame);
            since = 0;
        }
        // Finish a little early so the swap frame has nothing left to do.
        const rows = Math.min(images.next.h, Math.ceil(images.next.h * (key.phase - since) / (1 - since) * 1.06));
        clouds.buildKeyframe(images.next, nextScene, built, rows);
        built = Math.max(built, rows);
    }

    function lightFlashes (frame) {
        for (const flash of frame.flashes) {
            let state = lit[flash.slot];
            const target = images.flashes[flash.slot];
            if (!state || state.id !== flash.id) {
                state = lit[flash.slot] = { id: flash.id, rows: 0, scene: sceneAt(frame.key.to, frame.hour) };
                clouds.drawBolt(images.bolts[flash.slot], images.to, flash.event, aspect());
            }
            const rows = Math.ceil(target.h * flash.ready);
            clouds.buildFlash(target, images.to, state.scene, flash.event.emitters, state.rows, rows);
            state.rows = Math.max(state.rows, rows);
        }
    }

    function lookFor (frame) {
        const date = new Date();
        const moon = sky.moonFraction(date);
        const target = sky.skyAt(frame.hour, controller.getState().settings.color_palette, moon);
        look = look ? sky.blend(look, target, 1 - Math.exp(-frame.dt * 3 / FADE_SECONDS)) : target;
        return moon.phase;
    }

    root.WallpaperShell.mount({
        canvas,
        host: root.WallpaperHost,
        controller,
        deferGpuUntilReady: true,
        onPress (x, y) { controller.click(x, y); },
        buildGpu () {
            gpu = root.WallpaperGL2.create(canvas);
            if (!gpu) return false;
            clouds = Thunderhead.createClouds(gpu);
            display = clouds && Thunderhead.createDisplay(gpu);
            if (gpu.broken || !display) return false;
            images = null;
            return true;
        },
        dropGpu () {
            gpu = clouds = display = images = null;
            lit = [];
        },
        onStepFrame (frame) {
            const resized = gpu.resizeCanvas(profile().maxDpr);
            controller.setAspect(aspect());
            const stale = !images || resized || images.profile !== profile();
            const kept = stale && allocate();
            if (frame.clear || (stale && (!kept || frame.key.swap))) rebuild(frame);
            else if (stale) begin(frame);
            else advance(frame);
            lightFlashes(frame);
            const moonPhase = lookFor(frame);
            display(images, frame, look, { aspect: aspect(), moonPhase });
        },
    });
})(window);

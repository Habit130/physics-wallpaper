(function (root) {
    'use strict';
    const canvas = document.querySelector('canvas');
    const legend = document.getElementById('legend');
    const { createController, grid, profiles } = Vortex.controller;
    const control = createController();
    const settings = control.settings;
    let solver, display, raf;
    let unavailable = false;
    let lost = false;
    let paused = false;
    let hidden = false;
    let ready = false;
    let dirty = true;
    let buttonDown = false;

    function active () {
        return ready && !unavailable && !lost && !paused && !hidden;
    }

    function schedule () {
        if (active() && !raf) raf = root.requestAnimationFrame(frame);
    }

    function sync () {
        if (!active()) {
            if (raf) {
                root.cancelAnimationFrame(raf);
                raf = null;
            }
            buttonDown = false;
            control.resetClock();
        } else schedule();
    }

    function frame (now) {
        raf = null;
        if (!active()) return;
        const { power_mode, field } = settings;
        const ratio = Math.min(root.devicePixelRatio || 1, profiles[power_mode].dpr);
        const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
        const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
        if (width !== canvas.width || height !== canvas.height) {
            canvas.width = width;
            canvas.height = height;
            dirty = true;
        }
        const timing = control.tick(now);
        if (dirty || timing) {
            const restart = control.takeRestart();
            if (!solver) {
                const gpu = Vortex.createGPU(canvas);
                if (!gpu) {
                    // Without WebGL 2 + float render targets, stay dark and silent.
                    unavailable = true;
                    return;
                }
                solver = Vortex.createSolver(gpu);
                display = Vortex.createDisplay(gpu, legend);
                solver.resize(grid(width / height, power_mode), control.seed, true);
            } else if (dirty || restart) {
                solver.resize(grid(width / height, power_mode), control.seed, restart);
            }
            if (timing) {
                for (let i = 0; i < timing.steps; i++)
                    solver.step(settings, timing.dt, control.takeImpulse());
            }
            display(solver.measure(field), settings);
            dirty = false;
        }
        schedule();
    }

    Vortex.host.connect({
        applyUserProperties (properties) {
            control.apply(properties);
            dirty = ready = true;
            hidden = false;
            sync();
        },
        applyGeneralProperties: control.cap,
        setPaused (value) { paused = value; sync(); },
    });
    // WallpaperMachine can report a permanently hidden desktop WebView.
    // Once the host connects its own pause signal has authority.
    document.addEventListener('visibilitychange', () => {
        hidden = document.hidden && !Vortex.host.delivered;
        sync();
    });
    canvas.addEventListener('webglcontextlost', event => {
        event.preventDefault();
        lost = true;
        solver = display = null;
        legend.hidden = true;
        sync();
    });
    canvas.addEventListener('webglcontextrestored', () => {
        lost = false;
        unavailable = false;
        dirty = true;
        sync();
    });

    function sample (event) {
        if (!active()) return;
        const rect = canvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        control.pointer({
            x: (event.clientX - rect.left) / rect.width,
            y: 1 - (event.clientY - rect.top) / rect.height,
            down: buttonDown,
        }, rect.width / rect.height);
    }
    function leave () {
        buttonDown = false;
        control.pointer(null);
    }
    root.addEventListener('mousedown', event => {
        if (event.button === 0) buttonDown = true;
        sample(event);
    });
    root.addEventListener('mousemove', sample);
    root.addEventListener('mouseup', event => {
        if (event.button === 0) buttonDown = false;
        sample(event);
    });
    root.addEventListener('mouseout', event => {
        if (!event.relatedTarget) leave();
    });
    root.addEventListener('blur', leave);

    function startSoon () {
        setTimeout(() => { ready = true; sync(); }, 400);
    }
    if (document.readyState === 'complete') startSoon();
    else root.addEventListener('load', startSoon);
})(window);

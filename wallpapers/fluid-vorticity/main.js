(function () {
    'use strict';
    const canvas = document.querySelector('canvas');
    const legend = document.getElementById('legend');
    const { createController, grid, profiles } = Vortex.controller;
    const control = createController();
    const settings = control.settings;
    let solver, display, raf;
    let lost = false;
    let paused = false;
    let hidden = false;
    let ready = false;
    let dirty = true;

    function active () {
        return ready && !lost && !paused && !hidden;
    }

    function schedule () {
        if (active() && !raf) raf = requestAnimationFrame(frame);
    }

    function sync () {
        if (!active()) {
            cancelAnimationFrame(raf);
            raf = null;
            control.resetClock();
        } else schedule();
    }

    function frame (now) {
        raf = null;
        if (!active()) return;
        const { power_mode, field } = settings;
        const ratio = Math.min(devicePixelRatio, profiles[power_mode].dpr);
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
                    console.error('Fluid Vorticity requires WebGL 2 and EXT_color_buffer_float');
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
        dirty = true;
        sync();
    });

    function sample (event) {
        if (!active() || !canvas.clientHeight || !canvas.clientWidth) return;
        control.pointer({
            x: event.clientX / canvas.clientWidth,
            y: 1 - event.clientY / canvas.clientHeight,
            down: !!(event.buttons & 1),
        }, canvas.clientWidth / canvas.clientHeight);
    }
    window.addEventListener('mousemove', sample);
    window.addEventListener('mousedown', sample);
    window.addEventListener('mouseout', event => {
        if (!event.relatedTarget) control.pointer(null);
    });
    window.addEventListener('blur', () => control.pointer(null));
    window.addEventListener('load', () => setTimeout(() => { ready = true; sync(); }, 400));
})();

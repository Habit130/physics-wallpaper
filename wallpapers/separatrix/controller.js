// Separatrix: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the plasma's operating point and the pointer's gas puffs; the GPU
// integrates the turbulence and draws the glow.
//
//   tick(ms) -> null | { dt, clear, steps, shown, ripples, drive, crash, puffs, settings }
//
// Puffs are in cells of the turbulent plane (see view.js).

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'), require('./view.js'));
    else {
        const ns = root.Separatrix = root.Separatrix || {};
        ns.controller = factory(root.WallpaperControllerCore, ns.view);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core, view) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['deuterium', 'lithium', 'helium', 'thermal'],
        viewpoint: ['inside', 'section'],
        confinement: ['l-mode', 'h-mode'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { flow_vitality: [0, 100], heating: [0, 100] };
    const DEFAULTS = {
        color_palette: 'deuterium',
        viewpoint: 'inside',
        flow_vitality: 40,
        confinement: 'l-mode',
        heating: 50,
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
        initial_seed: '',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    // The plasma is the same in every mode; quality changes only how often and
    // how sharply it is drawn. `glow` is the short side of the ray-marched light.
    const POWER_PROFILES = {
        eco: { fpsCap: 24, maxDpr: 1, glow: 400 },
        balanced: { fpsCap: 30, maxDpr: 1.5, glow: 600 },
        high: { fpsCap: 60, maxDpr: 2, glow: 840 },
    };

    // In ion sound radii and gyration times; one cell is one sound radius.
    const MODEL = {
        NX: view.NX, NY: view.NY, EDGE: view.EDGE,
        dt: 1,
        coupling: 3e-4,        // parallel electrons, closed surfaces
        sheath: 3e-4,          // sound radius over connection length, open lines
        loss: 1e-3,            // streaming to the divertor
        diffusion: 0.02,
        viscosity: 0.02,
        refill: 0.01,          // of the core-side buffer
        floor: -3.6,           // ln of the thinnest plasma
        well: view.EDGE - 12,  // centre and width of the flow well inside the separatrix
        wellWidth: 10,
        zonalDrag: 2e-5,
    };
    const RATE = 150;          // gyration times per second at speed 40
    const MAX_DT = 1 / 20;
    const MAX_STEPS = 19;      // full speed at MAX_DT
    const WARM_STEPS = 2600;   // until the first filaments cross the edge
    const WARM_PER_FRAME = 60;
    const MAX_PUFFS = 8;
    const RIPPLES = 12;

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6;
        let seed, ripples, clearPending, stepDebt, warm, puffs, last, drive;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            const random = core.seededRandom(core.hashSeed('separatrix:' + seed));
            // Waves along y, phase, place across the edge, height.
            ripples = Array.from({ length: RIPPLES }, (_, i) =>
                [3 + 2 * i + Math.floor(3 * random()), 2 * Math.PI * random(), view.EDGE - 40 + 50 * random(), 0.05 + 0.05 * random()]);
            begin();
        }

        function begin () {
            clearPending = true;
            stepDebt = 0;
            warm = WARM_STEPS;
            puffs = [];
            last = null;
            drive = target();
        }

        // Heating fills the core side and strengthens the curvature drive; in
        // H-mode a deep flow well shears the turbulence away.
        function target () {
            const heat = settings.heating / 100, high = settings.confinement === 'h-mode';
            const fill = -0.35 + 0.7 * heat, limit = (0.44 - 0.07 * heat) * Math.exp(fill);
            return high
                ? { core: fill, shear: 0.42, curvature: 0.0024 + 0.0012 * heat, reach: 84, limit }
                : { core: fill, shear: 0.03, curvature: 0.0026 + 0.0028 * heat, reach: 50, limit };
        }

        const lifecycle = core.createLifecycle({
            getProfileFpsCap: () => POWER_PROFILES[settings.power_mode].fpsCap,
            onPauseEnter () { last = null; puffs = []; },
            onContextRestored: begin,
            runTimedStep: elapsed => step(Math.min(MAX_DT, Math.max(0, elapsed))),
        });

        function step (dt) {
            const want = target(), ease = 1 - Math.exp(-dt / 2);
            for (const key of Object.keys(want)) drive[key] += (want[key] - drive[key]) * ease;
            stepDebt += dt * RATE * settings.flow_vitality / 40 / MODEL.dt;
            let steps = Math.min(MAX_STEPS, Math.floor(stepDebt + 1e-6));
            stepDebt = Math.max(0, Math.min(1, stepDebt - steps));
            if (warm > 0) {
                steps = Math.min(warm, WARM_PER_FRAME);
                warm -= steps;
            }
            // Puffs wait for the next step; a plasma at rest takes none.
            const ready = steps > 0 ? puffs : [];
            if (steps > 0 || settings.flow_vitality === 0) puffs = [];
            const frame = {
                dt,
                clear: clearPending,
                steps,
                shown: 1 - warm / WARM_STEPS,
                ripples,
                drive: [drive.core, drive.shear, drive.curvature, drive.reach],
                crash: [drive.limit, settings.confinement === 'h-mode' ? 1 : 0, 0, 0],
                puffs: ready,
                settings,
            };
            clearPending = false;
            return frame;
        }

        function applyUserProperties (properties) {
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, name => {
                if (name === 'initial_seed') reset = true;
                if (name === 'mouse_mode' || name === 'viewpoint') { last = null; puffs = []; }
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (reset) reseed();
            return { reset };
        }

        function touch (x, y, radius, amount) {
            const cell = view.locate(view.camera(settings.viewpoint, aspect), x, y);
            if (!cell) return false;
            if (puffs.length < MAX_PUFFS) puffs.push({ x: cell.x, y: cell.y, radius, amount });
            return true;
        }

        // Hovering breathes a little gas on the edge under the pointer, dragging more.
        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            if (!sample || lifecycle.effectivePaused() || settings.mouse_mode === 'off') { last = null; return; }
            const { x, y, down } = sample;
            if (!down && settings.mouse_mode !== 'hover-drag') { last = null; return; }
            if (last && Math.hypot((x - last.x) * aspect, y - last.y) < 0.02) return;
            if (last) touch(x, y, down ? 9 : 7, down ? 0.3 : 0.1);
            last = { x, y };
        }

        // A click fires a pellet: one dense filament.
        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            return touch(x, y, 12, 1);
        }

        function setAspect (value) {
            if (Number.isFinite(value) && value > 0) aspect = value;
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                settings: Object.assign({}, settings),
                profile: POWER_PROFILES[settings.power_mode],
                seed,
                aspect,
                warm,
                puffs: puffs.length,
            });
        }

        reseed();
        return {
            applyUserProperties,
            applyGeneralProperties: lifecycle.applyGeneralProperties,
            setPaused: lifecycle.setPaused,
            setDocumentHidden: lifecycle.setDocumentHidden,
            setContextLost: lifecycle.setContextLost,
            contextRestored: lifecycle.contextRestored,
            tick: lifecycle.tick,
            step,
            pointer,
            click,
            setAspect,
            getState,
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, MODEL, RATE, MAX_STEPS, MAX_PUFFS, WARM_STEPS, RIPPLES };
});

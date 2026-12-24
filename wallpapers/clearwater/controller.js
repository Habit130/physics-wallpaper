// Clearwater: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the swell (a fixed set of water waves whose phases advance here),
// the rain and the pointer's pushes; the GPU only integrates the ripples and
// draws what a frame object describes.
//
//   tick(ms) -> null | { dt, clear, steps, waves, drops, settings }
//
// Lengths are in shorter screen sides, x to the right and y up from the
// lower left corner.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'));
    else {
        const ns = root.Clearwater = root.Clearwater || {};
        ns.controller = factory(root.WallpaperControllerCore);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['lagoon', 'emerald', 'sunset', 'moonlit-silver'],
        pool_floor: ['tiles', 'sand', 'pebbles'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { water_depth: [10, 100], flow_vitality: [0, 100], rainfall: [0, 100] };
    const DEFAULTS = {
        color_palette: 'lagoon',
        pool_floor: 'tiles',
        water_depth: 45,
        flow_vitality: 40,
        rainfall: 10,
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
        initial_seed: '',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    // `grid` counts ripple cells along the shorter side.
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1, grid: 192 },
        balanced: { fpsCap: 60, calmFps: 30, maxDpr: 1.5, grid: 256 },
        high: { fpsCap: 60, maxDpr: 2, grid: 320 },
    };

    // Ripples: h_tt = c^2 lap h - damping h_t, stepped at a fixed rate so that
    // c dt / dx stays under the 2D limit of 1/sqrt(2) on the finest grid.
    const RIPPLE = { speed: 0.26, damping: 0.55, hz: 180, smoothing: 0.04 };
    const WAVES = 18;
    const GRAVITY = 0.42;      // sets the pace of the swell
    const MAX_DT = 1 / 20;
    const MAX_DROPS = 8;
    const WAKE_SECONDS = 2.5;

    // Deep-water waves: short ones move slower, w = sqrt(g k).
    function makeWaves (random) {
        const heading = random() * 2 * Math.PI;
        return Array.from({ length: WAVES }, (_, i) => {
            const length = 0.8 * Math.pow(0.13, (i + 0.6 * random()) / WAVES);
            const k = 2 * Math.PI / length;
            // Long waves share a heading, short ones run every way.
            const spread = (0.9 + 3.6 * i / WAVES) * (random() * 2 - 1);
            const angle = heading + spread;
            return {
                kx: k * Math.cos(angle),
                ky: k * Math.sin(angle),
                slope: 0.052 * Math.pow(length / 0.3, 0.15),
                rate: Math.sqrt(GRAVITY * k),
                phase: random() * 2 * Math.PI,
            };
        });
    }

    function rainRate (rainfall) {
        return 14 * Math.pow(rainfall / 100, 1.7);
    }

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6;
        let seed, random, waves, clearPending, stepDebt, untilDrop, drops, last, awake;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            waves = makeWaves(core.seededRandom(core.hashSeed('clearwater:' + seed)));
            random = core.seededRandom(core.hashSeed('clearwater-rain:' + seed));
            clearPending = true;
            stepDebt = 0;
            untilDrop = 1;
            drops = [];
            last = null;
            awake = 0;
        }

        function frameCap () {
            const { fpsCap, calmFps } = POWER_PROFILES[settings.power_mode];
            return calmFps && awake <= 0 ? calmFps : fpsCap;
        }

        function retiming (change) {
            const before = frameCap();
            const result = change();
            if (frameCap() !== before) lifecycle.retimeGate();
            return result;
        }

        const lifecycle = core.createLifecycle({
            getProfileFpsCap: frameCap,
            onPauseEnter () { last = null; drops = []; },
            onContextRestored () { clearPending = true; },
            runTimedStep: elapsed => retiming(() => step(Math.min(MAX_DT, Math.max(0, elapsed)))),
        });

        function wide () { return Math.max(1, aspect); }
        function tall () { return Math.max(1, 1 / aspect); }

        function addDrop (x, y, radius, push) {
            if (drops.length < MAX_DROPS) drops.push({ x, y, radius, push });
        }

        function step (dt) {
            const pace = settings.flow_vitality / 40;
            for (const wave of waves)
                wave.phase = (wave.phase + dt * pace * wave.rate) % (2 * Math.PI);
            // `untilDrop` counts expected drops, so a new rate takes hold at once.
            untilDrop -= dt * pace * rainRate(settings.rainfall) * wide() * tall();
            while (untilDrop <= 0) {
                addDrop(random() * wide(), random() * tall(), 0.012 + 0.007 * random(), -0.5 - 0.5 * random());
                untilDrop -= Math.log(1 - random());
            }
            awake = Math.max(0, awake - dt);
            stepDebt += dt * RIPPLE.hz;
            const steps = Math.floor(stepDebt + 1e-6);
            stepDebt = Math.max(0, stepDebt - steps);
            const frame = { dt, clear: clearPending, steps, waves, drops, settings };
            drops = [];
            clearPending = false;
            return frame;
        }

        function applyUserProperties (properties) {
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, name => {
                if (name === 'initial_seed') reset = true;
                if (name === 'mouse_mode') { last = null; drops = []; }
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (reset) reseed();
            return { reset };
        }

        // A moving pointer draws a finger through the water: it presses the
        // surface down along its path, harder the faster it goes.
        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            if (!sample || lifecycle.effectivePaused() || settings.mouse_mode === 'off') { last = null; return; }
            const x = sample.x * wide(), y = sample.y * tall(), down = !!sample.down;
            const stirs = down || settings.mouse_mode === 'hover-drag';
            if (stirs && last) {
                const travel = Math.hypot(x - last.x, y - last.y);
                if (travel > 0.25) last = null;       // a jump, not a stroke
                else if (travel > 0.004) {
                    const push = -Math.min(1, travel * 18) * (down ? 0.55 : 0.2);
                    const count = Math.min(4, Math.ceil(travel / 0.02));
                    for (let i = 1; i <= count; i++)
                        addDrop(last.x + (x - last.x) * i / count, last.y + (y - last.y) * i / count,
                            down ? 0.02 : 0.014, push / count);
                    awake = WAKE_SECONDS;
                } else return;                         // keep the anchor until it moves
            }
            last = { x, y };
        }

        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            addDrop(x * wide(), y * tall(), 0.024, -1.3);
            awake = WAKE_SECONDS;
            return true;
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
                waves: waves.map(wave => Object.assign({}, wave)),
                drops: drops.length,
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
            pointer: (sample, viewAspect) => retiming(() => pointer(sample, viewAspect)),
            click: (x, y) => retiming(() => click(x, y)),
            setAspect,
            getState,
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, RIPPLE, WAVES, GRAVITY, MAX_DROPS, rainRate };
});

// Morphogen: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the slowly wandering chemistry and the pointer's dabs; the GPU
// integrates the reaction and draws the relief.
//
//   tick(ms) -> null | { dt, clear, seeds, steps, climate, dabs, settings }
//
// Positions are in shorter screen sides, x to the right and y up.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'));
    else {
        const ns = root.Morphogen = root.Morphogen || {};
        ns.controller = factory(root.WallpaperControllerCore);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['porcelain', 'terracotta', 'matcha', 'ink'],
        growth_pattern: ['changing', 'spots', 'maze', 'coral'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { pattern_size: [50, 200], relief: [0, 100], flow_vitality: [0, 100] };
    const DEFAULTS = {
        color_palette: 'porcelain',
        pattern_size: 100,
        relief: 60,
        flow_vitality: 40,
        growth_pattern: 'changing',
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
        initial_seed: '',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    // The reaction runs on the same cells in every mode, so quality never
    // changes the pattern, only how often and how sharply it is drawn.
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1 },
        balanced: { fpsCap: 60, calmFps: 30, maxDpr: 1.5 },
        high: { fpsCap: 60, maxDpr: 2 },
    };

    // Gray-Scott: u' = Du lap u - u v^2 + F (1 - u)
    //             v' = Dv lap v + u v^2 - (F + k) v
    // `scale` is cells per shorter side at pattern size 100.
    const REACTION = { du: 1, dv: 0.5, scale: 330, rate: 420 };
    // Feed and kill rates of each pattern (Pearson 1993 classes), centred so
    // that DRIFT and BREATH together neither starve the growth nor flood it.
    const CLIMATES = {
        spots: { feed: 0.031, kill: 0.0613 },
        maze: { feed: 0.037, kill: 0.0605 },
        coral: { feed: 0.0545, kill: 0.0622 },
    };
    const DRIFT = 0.0010;      // how far the kill rate differs across the screen
    const BREATH = 0.0002;     // and how far a chosen pattern's sways in time
    const MAX_DT = 1 / 20;
    const MAX_STEPS = 53;     // full speed at MAX_DT
    const MAX_DABS = 8;
    const WAKE_SECONDS = 2;
    // Even at speed 0 the reaction runs this long after a touch, and after a
    // start, a new pattern, size or screen shape, so a still picture is a finished one.
    // GROW_SECONDS is for pattern size 100; smaller ones have further to go.
    const HEAL_SECONDS = 8;
    const GROW_SECONDS = 40;
    const SEEDS = 24;
    const SPROUT_SECONDS = 9;  // new growth turns up about this often

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6, grownAspect = 1.6;
        let seed, random, clearPending, stepDebt, untilSprout, age, phases, dabs, last, awake, healing, climate;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            random = core.seededRandom(core.hashSeed('morphogen:' + seed));
            phases = Array.from({ length: 8 }, () => random() * 2 * Math.PI);
            clearPending = true;
            stepDebt = 0;
            untilSprout = SPROUT_SECONDS;
            age = 0;
            dabs = [];
            last = null;
            awake = 0;
            healing = growth();
            climate = target();
        }

        // `changing` walks slowly through all three classes; the others hold
        // one but still breathe a little, so nothing ever sets for good.
        function target () {
            const slow = (period, i) => Math.sin(2 * Math.PI * age / period + phases[i]);
            const chosen = CLIMATES[settings.growth_pattern];
            if (chosen) return { feed: chosen.feed, kill: chosen.kill + BREATH * slow(97, 0) };
            const along = 1 + 0.6 * slow(431, 1) + 0.55 * slow(263, 2);     // -0.15 .. 2.15
            const { spots, maze, coral } = CLIMATES;
            const mix = (a, b, k) => ({ feed: a.feed + (b.feed - a.feed) * k, kill: a.kill + (b.kill - a.kill) * k });
            const at = Math.min(2, Math.max(0, along));
            return at < 1 ? mix(spots, maze, at) : mix(maze, coral, at - 1);
        }

        function growth () { return GROW_SECONDS * Math.max(1, 100 / settings.pattern_size); }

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
            onPauseEnter () { last = null; dabs = []; },
            onContextRestored () { clearPending = true; healing = growth(); },
            runTimedStep: elapsed => retiming(() => step(Math.min(MAX_DT, Math.max(0, elapsed)))),
        });

        function wide () { return Math.max(1, aspect); }
        function tall () { return Math.max(1, 1 / aspect); }

        function step (dt) {
            const pace = settings.flow_vitality / 40, reacting = healing > 0 ? Math.max(1, pace) : pace;
            age += dt * pace;
            const want = target(), ease = 1 - Math.exp(-dt / 6);
            climate.feed += (want.feed - climate.feed) * ease;
            climate.kill += (want.kill - climate.kill) * ease;
            // A sprout disturbs a full sheet a little and repopulates a bare one.
            untilSprout -= dt * reacting;
            if (untilSprout <= 0) {
                untilSprout = SPROUT_SECONDS * (0.6 + 0.8 * random());
                addDab(random() * wide(), random() * tall(), 0.02, 0.8);
            }
            awake = Math.max(0, awake - dt);
            stepDebt += dt * reacting * REACTION.rate;
            healing = Math.max(0, healing - dt);
            const steps = Math.min(MAX_STEPS, Math.floor(stepDebt + 1e-6));
            stepDebt = Math.max(0, Math.min(1, stepDebt - steps));
            const frame = {
                dt,
                clear: clearPending,
                steps,
                climate: { feed: climate.feed, kill: climate.kill, drift: DRIFT, time: age, phases },
                dabs,
                settings,
            };
            dabs = [];
            clearPending = false;
            return frame;
        }

        // Where growth starts: a few dabs of the second chemical.
        function starts () {
            const pick = core.seededRandom(core.hashSeed('morphogen-start:' + seed));
            return Array.from({ length: SEEDS }, () => ({ x: pick(), y: pick(), radius: 0.012 + 0.02 * pick() }));
        }

        function applyUserProperties (properties) {
            const { pattern_size, growth_pattern } = settings;
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, name => {
                if (name === 'initial_seed') reset = true;
                if (name === 'mouse_mode') { last = null; dabs = []; }
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (settings.pattern_size !== pattern_size || settings.growth_pattern !== growth_pattern)
                healing = Math.max(healing, growth());
            if (reset) reseed();
            return { reset };
        }

        function addDab (x, y, radius, amount) {
            if (dabs.length < MAX_DABS) dabs.push({ x, y, radius, amount });
        }

        function touch (x, y, radius, amount) {
            addDab(x, y, radius, amount);
            awake = WAKE_SECONDS;
            healing = Math.max(healing, HEAL_SECONDS);
        }

        // Hovering brushes the pattern away a little, which it then heals;
        // dragging plants new growth.
        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            if (!sample || lifecycle.effectivePaused() || settings.mouse_mode === 'off') { last = null; return; }
            const x = sample.x * wide(), y = sample.y * tall(), down = !!sample.down;
            if (!down && settings.mouse_mode !== 'hover-drag') { last = null; return; }
            if (last && Math.hypot(x - last.x, y - last.y) < 0.012) return;
            if (last || down) touch(x, y, down ? 0.016 : 0.022, down ? 0.5 : -0.35);
            last = { x, y };
        }

        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            touch(x * wide(), y * tall(), 0.05, -1);
            return true;
        }

        function setAspect (value) {
            if (!Number.isFinite(value) || value <= 0) return;
            aspect = value;
            // A screen of another shape has bare parts to grow over. The
            // pointer's and the canvas's rounding differ, hence the tolerance.
            if (Math.abs(value / grownAspect - 1) < 0.005) return;
            grownAspect = value;
            healing = Math.max(healing, growth());
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                settings: Object.assign({}, settings),
                profile: POWER_PROFILES[settings.power_mode],
                seed,
                aspect,
                climate: Object.assign({}, climate),
                dabs: dabs.length,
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
            starts,
            pointer: (sample, viewAspect) => retiming(() => pointer(sample, viewAspect)),
            click: (x, y) => retiming(() => click(x, y)),
            setAspect,
            getState,
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, REACTION, CLIMATES, DRIFT, BREATH, SPROUT_SECONDS, HEAL_SECONDS, GROW_SECONDS, MAX_DABS, MAX_STEPS, SEEDS };
});

// Aurelia. All motion lives here, independent of the drawing budget.
// The GPU dresses each moving spine with a bell, oral arms and fine tentacles.
(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'));
    else
        root.Aurelia = factory(root.WallpaperControllerCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['tide', 'rose-lavender', 'ember', 'moonlit'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { sunbeams: [0, 100], jelly_count: [1, 12], flow_vitality: [0, 100], pulse_frequency: [0, 100] };
    const DEFAULTS = {
        color_palette: 'tide', sunbeams: 60, jelly_count: 7,
        flow_vitality: 40, pulse_frequency: 50,
        mouse_mode: 'hover-drag', power_mode: 'balanced', initial_seed: '',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    const POWER_PROFILES = {
        eco: { fpsCap: 24, maxDpr: 1 },
        balanced: { fpsCap: 30, maxDpr: 1.5 },
        high: { fpsCap: 60, maxDpr: 2 },
    };

    // Anchors in screen coordinates, radius in view heights, heading from up.
    // Keep the close pair apart and stagger the little ones in the water column.
    const CAST = [
        [0.61, 0.625, 0.208, 0.44], [0.235, 0.395, 0.103, -0.27],
        [0.82, 0.32, 0.066, 0.24], [0.34, 0.765, 0.044, 0.41],
        [0.12, 0.67, 0.034, -0.33], [0.885, 0.71, 0.031, -0.28],
        [0.39, 0.16, 0.036, -0.43], [0.09, 0.155, 0.025, 0.13],
        [0.48, 0.89, 0.022, 0.31], [0.73, 0.12, 0.039, -0.42],
        [0.955, 0.46, 0.021, 0.35], [0.245, 0.9, 0.019, -0.18],
    ];
    const STEP = 1 / 60;
    const KNOTS = 25, LINK = 0.2;
    const { sin, cos } = Math;

    function place (a, time, aspect) {
        const [x, y, radius, heading] = CAST[a.id];
        const portrait = Math.min(1, aspect / 1.35);
        const t = time * a.rate, u = a.offset;
        a.phase = t * 1.64 + u + 0.33 * sin(0.53 * t + u);
        a.squeeze = (0.5 - 0.5 * cos(a.phase)) ** 2;
        a.roll = heading * (0.42 + 0.58 * portrait) + 0.23 * sin(0.24 * t + u)
            + 0.12 * sin(0.51 * t + a.spin);
        a.pitch = 0.295 + 0.16 * sin(0.26 * t + a.spin);
        a.r = radius * Math.min(1, 1.42 * aspect) * (1 + 0.064 * sin(0.18 * t + a.spin));
        // The contraction propels the bell. The camera follows its mean rise.
        const kick = -0.102 * sin(a.phase) + 0.026 * sin(2 * a.phase);
        const reach = a.id === 0 ? 0.061 : 0.047;
        a.x = x + reach * sin(t * 0.132 + u) + 0.022 * sin(t * 0.347 + a.spin)
            + kick * sin(a.roll) * a.r / aspect;
        a.y = y + 0.061 * sin(t * 0.214 + a.spin) + 0.033 * sin(t * 0.38 + u)
            + kick * cos(a.roll) * a.r;
    }

    // A chain of damped torsional springs in the swimming frame. Each link
    // feels the local current and follows the angle of its upstream neighbour.
    // Integrating angles keeps links inextensible even on a strong stroke.
    // The GPU reads xy. The last two components hold angle and angular rate.
    function drift (a, time) {
        const p = a.spine, t = time * a.rate;
        for (let i = 4; i < p.length; i += 4) {
            const s = i * LINK / 4;
            const eddy = 0.64 * sin(1.84 * s - 1.15 * t + a.offset)
                + 0.34 * sin(3.53 * s - 1.37 * t + a.spin) + 0.26 * sin(0.83 * t - s);
            const current = eddy + 0.32 * sin(a.roll) + 0.22 * sin(a.phase - 2.2*s);
            const angle = p[i + 2], rate = p[i + 3];
            const torque = 18 * (current - angle) + 22 * (p[i - 2] - angle);
            p[i + 3] += STEP * (torque - 8.5 * rate);
            p[i + 2] += STEP * p[i + 3];
            p[i] = p[i - 4] + LINK * sin(p[i + 2]);
            p[i + 1] = p[i - 3] - LINK * cos(p[i + 2]);
        }
    }

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6, seed, random, salt, animals, waves, trail, time, debt, nextPulse;
        const lifecycle = core.createLifecycle({
            getProfileFpsCap: () => POWER_PROFILES[settings.power_mode].fpsCap,
            runTimedStep: elapsed => step(Math.min(0.1, elapsed)),
        });

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            random = core.seededRandom(core.hashSeed('aurelia:' + seed));
            salt = random() * 100;
            debt = time = 0;
            nextPulse = 5 + random() * 4;
            waves = [];
            trail = [];
            animals = CAST.map((_, id) => {
                const a = {
                    id, offset: random() * 6.283, spin: random() * 6.283,
                    rate: (id ? 1.05 : 0.84) + random() * 0.32,
                    visibility: id < settings.jelly_count ? 1 : 0,
                    signal: -10, spine: new Float32Array(KNOTS * 4),
                };
                for (let i = -90; i <= 0; i++) {
                    place(a, i * STEP, aspect);
                    drift(a, i * STEP);
                }
                return a;
            });
        }

        function pulse (x, y) {
            // Arrival is fixed at emission, so a resize cannot fire a bell twice.
            const delays = animals.map(a => Math.hypot((x - a.x) * aspect, y - a.y) / 0.55);
            if (waves.length === 4) waves.shift();
            waves.push({ x, y, age: 0, delays, duration: Math.max(6, ...delays) });
        }

        function advance () {
            time += STEP;
            nextPulse -= STEP * settings.pulse_frequency / 50;
            if (nextPulse <= 0) {
                const source = animals[Math.floor(random() * settings.jelly_count)];
                pulse(source.x, source.y);
                nextPulse += 16 + random() * 14;
            }
            for (const a of animals) {
                place(a, time, aspect);
                drift(a, time);
                const target = a.id < settings.jelly_count ? 1 : 0;
                a.visibility += Math.max(-STEP, Math.min(STEP, target - a.visibility));
                if (a.signal >= 0 && (a.signal += STEP) > 3.6) a.signal = -10;
                for (const w of waves) {
                    const delay = w.delays[a.id];
                    if (w.age <= delay && w.age + STEP > delay) a.signal = 0;
                }
            }
            for (const w of waves) w.age += STEP;
            for (const p of trail) p.age += STEP;
            while (waves.length && waves[0].age > waves[0].duration) waves.shift();
            while (trail.length && trail[0].age > 1.6) trail.shift();
        }

        function step (dt) {
            debt += Math.min(0.1, Math.max(dt, 0)) * settings.flow_vitality / 40;
            while (debt >= STEP - 1e-10) {
                advance();
                debt -= STEP;
            }
            return { dt, time, salt, animals, waves, trail, settings, aspect, profile: POWER_PROFILES[settings.power_mode] };
        }

        function applyUserProperties (properties) {
            const changes = core.applyProperties(SCHEMA, settings, properties);
            const reset = changes.includes('initial_seed');
            if (reset) reseed();
            if (changes.includes('power_mode')) lifecycle.retimeGate();
            if (!settings.flow_vitality || !time)
                for (const a of animals) a.visibility = a.id < settings.jelly_count ? 1 : 0;
            return { reset };
        }

        function interactive () {
            return !lifecycle.effectivePaused() && settings.flow_vitality > 0 && settings.mouse_mode !== 'off';
        }

        function pointer (sample) {
            if (!sample || !interactive() || (!sample.down && settings.mouse_mode === 'drag-only')) return;
            const { x, y, down } = sample;
            const last = trail[trail.length - 1];
            if (last && Math.hypot((x - last.x) * aspect, y - last.y) < 0.018 && last.age < 0.08) return;
            if (trail.length === 12) trail.shift();
            trail.push({ x, y, age: 0, strength: down ? 1 : 0.35 });
        }

        function click (x, y) {
            if (!interactive()) return false;
            pulse(x, y);
            return true;
        }

        function setAspect (value) {
            if (!Number.isFinite(value) || value <= 0 || value === aspect) return;
            aspect = value;
            for (const a of animals) place(a, time, aspect);
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                seed, time, aspect, settings: Object.assign({}, settings), profile: POWER_PROFILES[settings.power_mode],
            });
        }

        reseed();
        return {
            applyUserProperties, applyGeneralProperties: lifecycle.applyGeneralProperties,
            setPaused: lifecycle.setPaused, setDocumentHidden: lifecycle.setDocumentHidden,
            setContextLost: lifecycle.setContextLost, contextRestored: lifecycle.contextRestored,
            tick: lifecycle.tick, step, pointer, click, setAspect, getState,
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, KNOTS, LINK };
});

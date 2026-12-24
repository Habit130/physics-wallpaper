// Murmuration: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the flock, the path it follows and the falcon; the GPU only draws.
//
//   tick(ms) -> null | { dt, clear, flock, blend, falcon, time, settings }
//
// `blend` is how far the picture is between the flock's last two steps.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'), require('./flock.js'));
    else {
        const ns = root.Murmuration = root.Murmuration || {};
        ns.controller = factory(root.WallpaperControllerCore, ns.flock);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core, air) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['amber', 'rose', 'blue-hour', 'mist'],
        landscape: ['lake', 'hills', 'reeds'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { flock_size: [10, 100], flow_vitality: [0, 100], cohesion: [0, 100] };
    const DEFAULTS = {
        color_palette: 'amber',
        landscape: 'lake',
        flock_size: 40,
        flow_vitality: 40,
        cohesion: 40,
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
        initial_seed: '',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    // The flock is the same in every mode; only drawing gets cheaper.
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1 },
        balanced: { fpsCap: 60, calmFps: 30, maxDpr: 1.5 },
        high: { fpsCap: 60, maxDpr: 2 },
    };
    const BIRDS = 60;          // per unit of flock size
    const MAX_DT = 1 / 20;
    const MAX_STEPS = 6;
    const WAKE_SECONDS = 2;
    const CHASE_SECONDS = 14;  // after which a falcon gives up reaching the flock
    const REST_SECONDS = 38;   // the mean calm between two falcons
    const WARM_STEPS = 45;     // flown before a new flock is shown

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6, flownAspect = 1.6;
        let seed, random, flock, stale, unseen, clearPending, debt, time, phases, scare, resting, awake, falcon, untilHunt;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            random = core.seededRandom(core.hashSeed('murmuration:' + seed));
            phases = Array.from({ length: 12 }, () => random() * 2 * Math.PI);
            time = 0;
            debt = 0;
            scare = resting = null;
            awake = 0;
            falcon = null;
            untilHunt = 20 + 20 * random();
            flock = null;
            stale = false;
            clearPending = true;
        }

        const half = () => air.VIEW * aspect / 2;

        // The leading path at time t: broad sweeps over the sky with small loops.
        function lead (t, out, at) {
            const wave = (size, period, i) => {
                const rate = 2 * Math.PI / period, turn = rate * t + phases[i];
                out[at] += size * Math.sin(turn);
                out[at + 3] += size * rate * Math.cos(turn);
            };
            const reach = Math.min(54, Math.max(2, half() - 34)), small = Math.min(1, half() / 60);
            wave(reach, 43, 0); wave(13 * small, 13.7, 1); at++;
            out[at] = 57; wave(12, 17.3, 2); wave(5, 9.1, 3); at++;
            wave(17, 19.9, 4); wave(6, 11.3, 5);
        }

        // The flock along that path: long and thin or short and round, with
        // bulges running through it and a flat section that slowly rolls.
        const path = new Float64Array(12 * (air.KNOTS + 1));
        function layPath () {
            const wave = (period, i) => 0.5 + 0.5 * Math.sin(2 * Math.PI * time / period + phases[i]);
            const loose = 1.35 - 0.95 * settings.cohesion / 100, size = Math.cbrt(settings.flock_size / 50);
            const span = 4.6 * loose * size * (0.4 + 0.6 * wave(31, 6));
            const wide = 10.5 * (0.6 + 0.45 * loose) * size;
            path.fill(0);
            for (let k = 0; k <= air.KNOTS; k++) {
                const s = 2 * k / air.KNOTS - 1, row = 12 * k;
                lead(time + s * span, path, row);
                const roll = 2 * Math.PI * time / 27 + phases[7] + 1.7 * s;
                const bulge = 0.42 + 0.58 * Math.sin(3.4 * s - 2 * Math.PI * time / 9.7 + phases[8]) ** 2;
                const w = wide * bulge * (1 - 0.55 * s * s), c = Math.cos(roll), d = Math.sin(roll);
                path[row + 6] = 0.55 * w * c; path[row + 7] = 0.85 * w * c; path[row + 8] = w * d;
                path[row + 9] = -0.3 * w * d; path[row + 10] = -0.3 * w * d; path[row + 11] = 0.4 * w * c;
            }
            return path;
        }

        // A falcon flies in from the side, through the middle of the flock and
        // on, and is gone only once it is out of sight.
        function hunt () {
            untilHunt -= air.STEP;
            if (!falcon && untilHunt <= 0) {
                const side = random() < 0.5 ? -1 : 1;
                falcon = { x: side * (half() + 20), y: air.HIGH + 8, z: 10, vx: -side * 20, vy: 0, vz: 0, age: 0, leaving: false };
            }
            if (!falcon) return;
            falcon.age += air.STEP;
            falcon.before = [falcon.x, falcon.y, falcon.z];
            const middle = flock.centre();
            if (Math.hypot(middle[0] - falcon.x, middle[1] - falcon.y, middle[2] - falcon.z) < 6 || falcon.age > CHASE_SECONDS)
                falcon.leaving = true;
            const aim = falcon.leaving ? [falcon.vx > 0 ? half() + 90 : -half() - 90, air.HIGH + 25, 20] : middle;
            const to = [aim[0] - falcon.x, aim[1] - falcon.y, aim[2] - falcon.z], d = Math.hypot(...to) + 1e-3;
            ['vx', 'vy', 'vz'].forEach((k, i) => { falcon[k] += (24 * to[i] / d - falcon[k]) * 1.6 * air.STEP; });
            falcon.x += falcon.vx * air.STEP; falcon.y += falcon.vy * air.STEP; falcon.z += falcon.vz * air.STEP;
            const near = air.EYE / (air.EYE - falcon.z);
            if (falcon.leaving && (Math.abs(falcon.x) * near > half() + 4 || (falcon.y - air.MIDDLE) * near > air.MIDDLE + 4)) {
                falcon = null;
                untilHunt = REST_SECONDS * (0.6 + 0.8 * random());
            }
        }

        function fly (hunting) {
            time += air.STEP;
            if (hunting) hunt();
            const falcons = [];
            if (falcon) falcons.push(falcon);
            if (scare) falcons.push(scare);
            flock.step(layPath(), falcons);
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
            onPauseEnter () { scare = null; },
            onContextRestored () { clearPending = true; },
            runTimedStep: elapsed => retiming(() => step(Math.min(MAX_DT, Math.max(0, elapsed)))),
        });

        // Puts every bird in its place at the present time, already in flight.
        function gather () {
            if (!flock) flock = air.createFlock(SLIDERS.flock_size[1] * BIRDS, random);
            time -= WARM_STEPS * air.STEP;
            flock.setCount(0);
            flock.setCount(settings.flock_size * BIRDS, layPath());
            for (let i = 0; i < WARM_STEPS; i++) fly(false);
        }

        function step (dt) {
            // The page learns the screen's shape with its first picture, so a flock
            // set for another shape is set again right after it.
            const first = !flock;
            if (first || (stale && (unseen || settings.flow_vitality === 0))) gather();
            unseen = first;
            stale = false;
            if (flock.count !== settings.flock_size * BIRDS) flock.setCount(settings.flock_size * BIRDS, layPath());
            awake = Math.max(0, awake - dt);
            if (scare && (scare.left -= dt) <= 0) scare = null;
            debt += dt * settings.flow_vitality / 40;
            let steps = Math.min(MAX_STEPS, Math.floor(debt / air.STEP + 1e-6));
            debt = Math.max(0, Math.min(air.STEP, debt - steps * air.STEP));
            while (steps-- > 0) fly(true);
            const frame = { dt, clear: clearPending, flock, blend: debt / air.STEP, falcon, time: time + debt, settings };
            clearPending = false;
            return frame;
        }

        function applyUserProperties (properties) {
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, name => {
                if (name === 'initial_seed') reset = true;
                // A flock at speed 0 cannot fly to its new shape, so it is set anew.
                if (name === 'cohesion' || name === 'flock_size') stale = true;
                if (name === 'mouse_mode') scare = null;
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (reset) reseed();
            return { reset };
        }

        // The pointer is a falcon at every depth, so it scares what it covers.
        function frighten (x, y, seconds, clicked) {
            scare = { clicked, x: (x - 0.5) * 2 * half(), y: y * air.VIEW, sight: true, left: seconds };
            if (settings.flow_vitality > 0) awake = WAKE_SECONDS;
        }

        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            const heeded = sample && !lifecycle.effectivePaused() && settings.mouse_mode !== 'off'
                && (sample.down || settings.mouse_mode === 'hover-drag');
            // A click's scare runs its time, also after the button is let go.
            const lasting = scare && scare.clicked ? scare.left : 0;
            if (!heeded) {
                if (!lasting) scare = null;
                resting = null;
                return;
            }
            // A pointer that rests frightens only for a moment.
            if (resting && resting.x === sample.x && resting.y === sample.y) return;
            resting = { x: sample.x, y: sample.y };
            frighten(sample.x, sample.y, Math.max(0.6, lasting), lasting > 0);
        }

        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            frighten(x, y, 1.2, true);
            return true;
        }

        function setAspect (value) {
            if (!Number.isFinite(value) || value <= 0) return;
            aspect = value;
            if (Math.abs(value / flownAspect - 1) < 0.005) return;
            flownAspect = value;
            stale = true;
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                settings: Object.assign({}, settings),
                profile: POWER_PROFILES[settings.power_mode],
                seed,
                aspect,
                time,
                birds: flock ? flock.count : 0,
                falcon: falcon && Object.assign({}, falcon),
                scare: scare && Object.assign({}, scare),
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

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, BIRDS, MAX_STEPS };
});

// Thunderhead: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the storm clock, the keyframe schedule and the discharges; the
// renderer only draws what a frame object describes.
//
// Ray-marching the cloud is far too costly to repeat at display rate, and the
// cloud changes slowly, so the renderer marches one still image, a keyframe,
// over KEY_SECONDS and glides between the last two. `key` in a frame gives the
// storm times of those two images, the one being built, and the progress.
//
//   tick(ms) -> null | { dt, clear, hour, key: { from, to, next, phase, swap },
//                        flashes, ripples, pan, time }

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'), require('./weather.js'), require('./sky.js'));
    else {
        const ns = root.Thunderhead = root.Thunderhead || {};
        ns.controller = factory(root.WallpaperControllerCore, ns.weather, ns.sky);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core, weather, sky) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['natural', 'aurora', 'rose-dusk', 'amber-ember', 'moonlit-silver'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        time_of_day: ['follow-clock', 'night', 'dawn', 'day', 'dusk'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { flow_vitality: [0, 100], lightning_frequency: [0, 100] };
    const DEFAULTS = {
        color_palette: 'natural',
        initial_seed: '',
        flow_vitality: 40,
        mouse_mode: 'hover-drag',
        time_of_day: 'follow-clock',
        lightning_frequency: 50,
        power_mode: 'balanced',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };

    // keyShort: rows of the cloud image along the shorter side; keySeconds: how
    // long one image takes to build; litScale: lightning image size against it.
    // calmFps: the cap while only clouds and water move; lightning, ripples and
    // the pointer raise it to fpsCap at once.
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1, keyShort: 540, keySeconds: 2.4, litScale: 0.5 },
        balanced: { fpsCap: 60, calmFps: 30, maxDpr: 1.5, keyShort: 810, keySeconds: 1.8, litScale: 0.5 },
        high: { fpsCap: 60, maxDpr: 2, keyShort: 1200, keySeconds: 1.8, litScale: 0.5 },
    };

    const VIEW = { horizon: 0.17, fov: 0.72, eye: 0.35 };
    const MAX_DT = 1 / 20;
    const FLASH_SLOTS = 2;
    const LEAD = 0.13;         // seconds to light the cloud image before a flash shows
    const CLICK_LEAD = 0.07;
    // Every wave and twinkle runs at a multiple of 0.01 rad/s, so the clock can
    // wrap here unseen instead of outgrowing the shader's precision in days.
    const WATER_LOOP = 200 * Math.PI;
    const RIPPLES = 8;
    const RIPPLE_LIFE = 7;

    // Storm seconds per real second. Small values are kept usable: 5 is a
    // barely perceptible drift, 40 a slow time lapse, 0 stands still.
    function stormRate (vitality) {
        return vitality <= 0 ? 0 : 6 * Math.pow(vitality / 50, 1.3);
    }

    // Mean seconds between automatic strikes; Infinity turns them off.
    function strikeInterval (frequency) {
        return frequency <= 0 ? Infinity : 7 * Math.pow(50 / frequency, 1.1);
    }

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const now = (options && options.now) || (() => new Date());
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6;
        let seed, storm, random, clearPending;
        let key, stormTime, waterTime;
        let charge, threshold, flashes, strikeId;
        let ripples, pan, panTarget, last;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            storm = weather.createWeather(seed);
            random = core.seededRandom(core.hashSeed('strikes:' + seed));
            clearPending = true;
            stormTime = storm.start;
            waterTime = 0;
            key = { from: stormTime, to: stormTime, next: stormTime, phase: 0 };
            charge = 0;
            threshold = 0.25 + 0.3 * random();
            flashes = [];
            strikeId = 0;
            ripples = [];
            pan = panTarget = 0;
            last = null;
        }

        function frameCap () {
            const { fpsCap, calmFps } = POWER_PROFILES[settings.power_mode];
            const lively = flashes.length || ripples.length || Math.abs(panTarget - pan) > 0.02;
            return calmFps && !lively ? calmFps : fpsCap;
        }

        // Runs `change` and re-times the frame gate if it altered the cap.
        function retiming (change) {
            const before = frameCap();
            const result = change();
            if (frameCap() !== before) lifecycle.retimeGate();
            return result;
        }

        const lifecycle = core.createLifecycle({
            getProfileFpsCap: frameCap,
            onPauseEnter () { last = null; },
            onContextRestored () {
                // The GPU images are gone; rebuild them where the storm stands.
                clearPending = true;
                key = { from: stormTime, to: stormTime, next: stormTime, phase: 0 };
                flashes = [];
            },
            runTimedStep: elapsed => retiming(() => step(Math.min(MAX_DT, Math.max(0, elapsed)))),
        });

        // A strike is queued into a free slot and lit in the cloud image during
        // its lead time, so the flash itself costs one texture read.
        function launch (cell, request, lead) {
            if (flashes.length >= FLASH_SLOTS) return false;
            const used = flashes.map(f => f.slot);
            let slot = 0;
            while (used.includes(slot)) slot++;
            flashes.push({ id: ++strikeId, slot, age: -lead, lead, event: weather.strike(random, cell, request) });
            return true;
        }

        function autoStrike (dt) {
            const interval = strikeInterval(settings.lightning_frequency);
            if (interval === Infinity) return;
            charge += dt / interval;
            if (charge < threshold || flashes.length) return;
            const cells = storm.cellsAt(stormTime).cells.filter(cell => cell.charge > 0.05);
            charge = 0;
            threshold = 0.35 - Math.log(1 - 0.92 * random()) * 0.65;
            if (!cells.length) return;
            let pick = random() * cells.reduce((sum, cell) => sum + cell.charge, 0);
            const cell = cells.find(c => (pick -= c.charge) <= 0) || cells[0];
            const ground = cell.z < 45 && cell.rain > 0.2 && random() < 0.42;
            launch(cell, { ground }, LEAD);
        }

        function step (dt) {
            const profile = POWER_PROFILES[settings.power_mode];
            const rate = stormRate(settings.flow_vitality);
            let swap = 0;
            if (clearPending) key.next = key.to + rate * profile.keySeconds;
            key.phase += dt / profile.keySeconds;
            if (key.phase >= 1) {
                key = { from: key.to, to: key.next, next: key.next + rate * profile.keySeconds, phase: key.phase - 1 };
                swap = 1;
            }
            stormTime = key.from + (key.to - key.from) * key.phase;
            waterTime = (waterTime + dt) % WATER_LOOP;

            for (const flash of flashes) flash.age += dt;
            flashes = flashes.filter(flash => flash.age < flash.event.duration);
            autoStrike(dt);

            ripples = ripples.filter(r => (r.age += dt) < RIPPLE_LIFE);
            pan += (panTarget - pan) * (1 - Math.exp(-dt / 0.9));

            const frame = {
                dt,
                clear: clearPending,
                hour: sky.hourFor(settings.time_of_day, now()),
                time: waterTime,
                key: Object.assign({ swap }, key),
                pan,
                ripples,
                flashes: flashes.map(flash => Object.assign({
                    id: flash.id,
                    slot: flash.slot,
                    // 0..1 while the cloud is being lit, 1 once it may show.
                    ready: Math.min(1, (flash.age + flash.lead) / (flash.lead * 0.8)),
                    event: flash.event,
                }, weather.glow(flash.event, flash.age))),
            };
            clearPending = false;
            return frame;
        }

        function applyUserProperties (properties) {
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, (name, value) => {
                if (name === 'initial_seed') reset = true;
                if (name === 'mouse_mode') { last = null; if (value !== 'hover-drag') panTarget = 0; }
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (reset) reseed();
            return { reset };
        }

        // Screen position on the sea, in the display shader's water units.
        function waterAt (x, y) {
            const below = VIEW.horizon - y;
            if (below <= 0.004) return null;
            const depth = 1.2 / (below + 0.0015);
            return [(x - 0.5) * aspect * depth, depth];
        }

        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            if (!sample || lifecycle.effectivePaused()) { last = null; return; }
            const { x, y, down } = sample;
            const allowed = settings.mouse_mode === 'hover-drag' || (settings.mouse_mode === 'drag-only' && down);
            if (settings.mouse_mode === 'hover-drag') panTarget = Math.min(1, Math.max(-1, 2 * x - 1));
            if (!allowed) { last = null; return; }
            const moved = last ? Math.hypot((x - last.x) * aspect, y - last.y) : Infinity;
            if (moved < 0.03) return;
            last = { x, y };
            const at = waterAt(x, y);
            if (at) addRipple(at, down ? 1 : 0.55);
        }

        function addRipple (at, strength) {
            if (ripples.length >= RIPPLES) ripples.shift();
            ripples.push({ x: at[0], z: at[1], age: 0, strength });
        }

        // A primary press calls a strike to that point of the storm: inside the
        // cloud above the base, or down to the sea below it.
        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            const scale = 2 * Math.tan(VIEW.fov / 2);
            const tx = (x - 0.5) * scale * aspect;
            const ty = (y - VIEW.horizon) * scale;
            const at = cell => [tx * cell.z, VIEW.eye + ty * cell.z];
            const cells = storm.cellsAt(stormTime).cells.filter(cell => cell.radius > 1.2);
            if (!cells.length) return false;
            const miss = cell => {
                const [px, py] = at(cell);
                return Math.max(0, Math.abs(px - cell.x) / cell.radius - 0.8) + Math.max(0, py - cell.top) / 4 + cell.z / 400;
            };
            const cell = cells.reduce((best, c) => miss(c) < miss(best) ? c : best);
            const aim = at(cell);
            const reach = cell.radius * 0.8;
            const ground = aim[1] < weather.BASE + 0.3;
            aim[0] = Math.min(cell.x + reach, Math.max(cell.x - reach, aim[0]));
            return launch(cell, { aim, ground }, CLICK_LEAD);
        }

        function setAspect (value) {
            if (Number.isFinite(value) && value > 0) aspect = value;
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                settings: Object.assign({}, settings),
                profile: POWER_PROFILES[settings.power_mode],
                seed,
                stormTime,
                aspect,
                flashes: flashes.length,
                ripples: ripples.length,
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
            cellsAt: time => storm.cellsAt(time),
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, VIEW, RIPPLES, FLASH_SLOTS, WATER_LOOP, stormRate, strikeInterval };
});

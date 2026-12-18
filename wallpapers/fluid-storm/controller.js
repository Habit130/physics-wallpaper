/*
 * Fluid Storm: Simulation State Controller.
 *
 * Pure JavaScript with no WebGL or DOM, so it runs unchanged in the page and in
 * Node's built-in test runner. It owns the forced-dissipative turbulence regime
 * and its selectable dye sources; the shared GPU solver only carries out what
 * it returns.
 *
 * Attached under `window.FluidFlow.controller` in the browser so the package
 * can reuse byte-identical copies of the shared engine modules (`gl.js`,
 * `host-bridge.js`, `palettes.js`, `renderers.js`, `silk-dye.js`, `solver.js`)
 * inside its isolated page without a build step.
 *
 * Dye sources (`dye_source`):
 *   soft-drops       sparse, wide, soft, dye-only drops scaled for turbulence
 *   drops-lightning  soft drops plus automatic and click-triggered branched
 *                    lightning discharges (default)
 *   lightning-only   lightning discharges and pointer strokes only; no
 *                    automatic background drops
 *
 * Lightning Frequency (`lightning_frequency`, 0-100, default 50) sets the
 * automatic strike cadence on its own clock: 50 keeps the reference cadence
 * (first strike after 1-3 s, then every 4-9 s), 100 doubles it, 25 halves it
 * and 0 stops automatic strikes. Flow Vitality never changes it, and it never
 * changes the flow, the drops or click-triggered strikes.
 *
 * Interface (createController({ entropy }), entropy defaulting to Math.random
 * and used only to draw a fresh seed when initial_seed is empty):
 *   applyUserProperties(properties) -> { reset }
 *       Changing initial_seed or dye_source restarts the evolution; every other
 *       setting changes in place, power_mode and lightning_frequency included. Bad values are clamped
 *       or ignored.
 *   applyGeneralProperties(properties) -> { hostFps, effectiveFps }
 *   setPaused(paused), setDocumentHidden(hidden), setContextLost(lost)
 *   contextRestored() -> recovered
 *   setAspect(aspect)
 *   click(x, y) queues a primary press when lightning is active and mouse_mode
 *       is not 'off'.
 *   pointer({ x, y, down }) or pointer(null)
 *   tick(nowMs) -> { clear, field, splats, [strikes], [following], dt } or null
 *       When lightning is active the solver advances on a fixed 60 Hz grid so
 *       a seed replays identically across frame rates and power caps, returning
 *       null between grid points and any extra steps in following[].
 *   step(dt) -> { clear, field, splats, [strikes] }
 *   getState() -> { settings, seed, regime, profile, hostFps, effectiveFps,
 *                   paused, hostPaused, documentHidden, contextLost }
 */

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else
        (root.FluidFlow = root.FluidFlow || {}).controller = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const TURBULENCE_ID = 'turbulence';

    const PROPERTY_OPTIONS = {
        color_palette: ['rose-dusk', 'aurora', 'abyssal', 'amber-ember', 'moonlit-silver'],
        dye_source: ['soft-drops', 'drops-lightning', 'lightning-only'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };

    const DEFAULTS = {
        color_palette: 'rose-dusk',
        dye_source: 'drops-lightning',
        lightning_frequency: 50,
        initial_seed: '',
        flow_vitality: 45,
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
    };

    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, dyeResolution: 512, pressureIterations: 12, bloomResolution: 128, bloomIterations: 4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, dyeResolution: 768, pressureIterations: 16, bloomResolution: 192, bloomIterations: 6 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, dyeResolution: 1024, pressureIterations: 20, bloomResolution: 256, bloomIterations: 8 },
    };

    // Settings whose change restarts the evolution; every other one applies in place.
    const RESTARTING = ['initial_seed', 'dye_source'];

    const DROPS = {
        rate: 0.9,
        sigma: 0.14,
        peak: 0.45,
        ramp: 0.32,
        margin: 0.15,
        startup: 4,
    };

    const POINTER = {
        hover: { force: 2600, dye: 0.875, maxDye: 0.021, radius: 0.2 },
        drag: { force: 6500, dye: 2.45, maxDye: 0.0875, radius: 0.28 },
        maxJump: 0.15,
        maxQueued: 8,
    };

    // Band-limited stochastic forcing of 20 Fourier stream-function modes whose
    // complex amplitudes follow independent Ornstein-Uhlenbeck processes on a
    // fixed knot grid, so forcing depends only on field time.
    const TURBULENCE = {
        modes: 20,
        wavenumber: 2.5,
        spread: 0.15,
        force: 900,
        memory: 1.5,
        knot: 0.05,
        margin: 0.2,
        dye: 2,
    };

    const SLIDERS = ['flow_vitality', 'lightning_frequency'];

    const DEFAULT_VITALITY = DEFAULTS.flow_vitality;
    const DEFAULT_LIGHTNING_FREQUENCY = DEFAULTS.lightning_frequency;
    const MAX_STEP = 0.1;
    const TICK_MAX_DT = 1 / 30;
    const LIGHTNING_STEP = 1 / 60;
    const TWO_PI = Math.PI * 2;

    // 32-bit FNV-1a hash of a seed string.
    function hashSeed (text) {
        let hash = 2166136261;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return hash >>> 0;
    }

    // mulberry32: a small, fast, seedable generator of floats in [0, 1).
    function seededRandom (seed) {
        let state = seed >>> 0;
        return function () {
            state = (state + 0x6D2B79F5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function fold (value) {
        const m = ((value % 2) + 2) % 2;
        return m > 1 ? 2 - m : m;
    }

    function clamp01 (value) {
        return Math.min(1, Math.max(0, value));
    }

    function smoothstep (edge0, edge1, value) {
        const t = clamp01((value - edge0) / (edge1 - edge0));
        return t * t * (3 - 2 * t);
    }

    function normalizeSetting (name, raw) {
        if (SLIDERS.indexOf(name) >= 0) {
            if (raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object')
                return undefined;
            const number = Number(raw);
            if (!Number.isFinite(number)) return undefined;
            return Math.round(Math.min(100, Math.max(0, number)));
        }
        if (name === 'initial_seed') {
            if (raw === null || raw === undefined || typeof raw === 'object') return undefined;
            return String(raw).trim();
        }
        const options = PROPERTY_OPTIONS[name];
        if (!options) return undefined;
        const value = String(raw);
        return options.indexOf(value) >= 0 ? value : undefined;
    }

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let W = 1.6;
        let H = 1;
        let rng;
        let dropRng;
        let seed;
        let fieldTime;
        let simTime;
        let pending;
        let clearNext;
        let drops;
        let dropClock;
        let dropNext;
        let recent;
        let hueBase;
        let turbulence;
        let lightning;
        let lastPointer = null;
        let hostFps = null;
        let lastTickMs = null;
        let nextTickDue = null;
        let hostPaused = false;
        let documentHidden = false;
        let contextLost = false;

        function hasDrops () {
            return settings.dye_source !== 'lightning-only';
        }

        function hasLightning () {
            return settings.dye_source !== 'soft-drops';
        }

        function restart () {
            seed = settings.initial_seed || String(Math.floor(entropy() * 4294967296));
            rng = seededRandom(hashSeed(seed));
            dropRng = seededRandom(hashSeed(seed) ^ 0x9E3779B9);
            fieldTime = 0;
            simTime = 0;
            pending = [];
            clearNext = true;
            drops = [];
            dropClock = 0;
            dropNext = 0.5 + dropRng();
            recent = [];
            hueBase = rng();
            turbulence = newTurbulence(seededRandom(hashSeed(seed) ^ 0x85EBCA6B));
            if (hasLightning()) {
                const auto = seededRandom(hashSeed(seed) ^ 0xC2B2AE35);
                const clickRng = seededRandom(hashSeed(seed) ^ 0x27D4EB2F);
                lightning = { auto, click: clickRng, remainder: 0, clock: 0, next: 1 + 2 * auto(), clicks: [] };
            } else {
                lightning = null;
            }
        }

        // ---- Turbulence forcing ----

        function newTurbulence (random) {
            const normal = () => {
                let u = 0;
                while (u === 0) u = random();
                return Math.sqrt(-2 * Math.log(u)) * Math.cos(TWO_PI * random());
            };
            const decay = Math.exp(-TURBULENCE.knot / TURBULENCE.memory);
            const kick = Math.sqrt((1 - decay * decay) / 2);
            const next = z => [decay * z[0] + kick * normal(), decay * z[1] + kick * normal()];
            const modes = [];
            for (let j = 0; j < TURBULENCE.modes; j++) {
                const angle = Math.PI * (j + random()) / TURBULENCE.modes;
                const k = TURBULENCE.wavenumber * (1 + TURBULENCE.spread * (2 * random() - 1));
                const from = [normal() * Math.SQRT1_2, normal() * Math.SQRT1_2];
                modes.push({ kx: k * Math.cos(angle), ky: k * Math.sin(angle), from, to: next(from) });
            }
            return { modes, knot: 0, next };
        }

        function turbulenceModes (e) {
            const state = turbulence;
            while (fieldTime >= (state.knot + 1) * TURBULENCE.knot) {
                state.knot++;
                state.modes.forEach(m => {
                    m.from = m.to;
                    m.to = state.next(m.from);
                });
            }
            if (!(e > 0)) return [];
            const s = clamp01(fieldTime / TURBULENCE.knot - state.knot);
            const scale = TURBULENCE.force * e /
                (TWO_PI * TURBULENCE.wavenumber * Math.sqrt(TURBULENCE.modes / 2));
            return state.modes.map(m => ({
                kx: m.kx,
                ky: m.ky,
                ar: scale * (m.from[0] + s * (m.to[0] - m.from[0])),
                ai: scale * (m.from[1] + s * (m.to[1] - m.from[1])),
            }));
        }

        // ---- Lightning ----

        function boltPath (a, b, depth, random) {
            const points = [a];
            function split (p, q, level) {
                if (!level) {
                    points.push(q);
                    return;
                }
                const bend = (random() - 0.5) * 0.62;
                const mid = [
                    clamp01((p[0] + q[0]) / 2 - bend * (q[1] - p[1]) * H / W),
                    clamp01((p[1] + q[1]) / 2 + bend * (q[0] - p[0]) * W / H),
                ];
                split(p, mid, level - 1);
                split(mid, q, level - 1);
            }
            split(a, b, depth);
            return points;
        }

        function strike (random, origin) {
            const start = origin || [0.08 + 0.84 * random(), 0.08 + 0.84 * random()];
            const across = random() < 0.5 ? 0 : 1;
            const end = start.map((v, i) => {
                if (i !== across) return 0.06 + 0.88 * random();
                return v < 0.5 ? 0.84 + 0.12 * random() : 0.04 + 0.12 * random();
            });
            const trunk = boltPath(start, end, 6, random);
            const paths = [{ points: trunk, gain: 1 }];
            const heading = Math.atan2((end[1] - start[1]) * H, (end[0] - start[0]) * W);
            const forks = 3 + Math.floor(3 * random());
            for (let i = 0; i < forks; i++) {
                const root = trunk[Math.floor(9 + 40 * (i + random()) / forks)];
                const angle = heading + (i % 2 ? 1 : -1) * (0.55 + 0.8 * random());
                const length = 0.14 + 0.25 * random();
                const tip = [clamp01(root[0] + length * Math.cos(angle) / W),
                    clamp01(root[1] + length * Math.sin(angle) / H)];
                paths.push({ points: boltPath(root, tip, 4, random), gain: 0.4 + 0.3 * random() });
            }
            return { source: origin ? 'click' : 'auto', paths, hue: 0.72 + 0.28 * random(), dye: 0.95, push: 95 };
        }

        // Automatic strikes run on their own clock, paced by Lightning
        // Frequency alone, so Flow Vitality never shifts them.
        function strikeRate () {
            return settings.lightning_frequency / DEFAULT_LIGHTNING_FREQUENCY;
        }

        function discharges (dt) {
            const state = lightning;
            const strikes = state.clicks.map(origin => strike(state.click, origin));
            state.clicks.length = 0;
            state.clock += dt * strikeRate();
            if (state.clock >= state.next) {
                strikes.push(strike(state.auto));
                state.next += 4 + 5 * state.auto();
            }
            return strikes;
        }

        // ---- Dye Replenishment ----

        function spawnDrop () {
            const keep = DROPS.margin + DROPS.sigma;
            let best = null;
            let bestDistance = -1;
            for (let k = 0; k < 3; k++) {
                const px = (dropRng() - 0.5) * Math.max(0, W - 2 * keep);
                const py = (dropRng() - 0.5) * Math.max(0, H - 2 * keep);
                let distance = Infinity;
                recent.forEach(r => { distance = Math.min(distance, Math.hypot(px - r[0], py - r[1])); });
                if (distance > bestDistance) {
                    bestDistance = distance;
                    best = [px, py];
                }
            }
            recent.push(best);
            if (recent.length > 3) recent.shift();
            drops.push({
                x: best[0] / W + 0.5,
                y: best[1] / H + 0.5,
                sigma: DROPS.sigma * (0.8 + 0.4 * dropRng()),
                peak: DROPS.peak * TURBULENCE.dye * (0.75 + 0.5 * dropRng()),
                hue: fold(hueBase + 0.45 * (dropRng() - 0.5)),
                age: 0,
            });
        }

        function replenish (splats, dt, rate) {
            dropClock += dt * rate;
            while (rate > 0 && dropClock >= dropNext) {
                dropClock -= dropNext;
                dropNext = 0.5 + dropRng();
                spawnDrop();
            }
            drops = drops.filter(drop => {
                const before = smoothstep(0, DROPS.ramp, drop.age);
                drop.age += dt;
                const after = smoothstep(0, DROPS.ramp, drop.age);
                if (after > before) {
                    splats.push({
                        source: 'drop', x: drop.x, y: drop.y, dx: 0, dy: 0,
                        dye: drop.peak * (after - before), hue: drop.hue, sigma: drop.sigma,
                    });
                }
                return drop.age < DROPS.ramp;
            });
        }

        // ---- pointer ----

        function pointerSigma (radius) {
            const r = radius / 100;
            return W >= H ? Math.sqrt(r * W / H) : Math.sqrt(r) * H / W;
        }

        function click (x, y) {
            if (!lightning || effectivePaused() || settings.mouse_mode === 'off') return;
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            if (lightning.clicks.length < POINTER.maxQueued)
                lightning.clicks.push([clamp01(x), clamp01(y)]);
        }

        function pointer (sample) {
            if (effectivePaused() || !sample) {
                lastPointer = null;
                return;
            }
            const x = clamp01(Number(sample.x));
            const y = clamp01(Number(sample.y));
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            const previous = lastPointer;
            lastPointer = { x, y };
            if (!previous) return;
            const dx = x - previous.x;
            const dy = y - previous.y;
            const travel = Math.hypot(dx, dy);
            if (travel === 0 || travel > POINTER.maxJump) return;

            const mouse = settings.mouse_mode;
            const dragging = !!sample.down;
            if (mouse === 'off' || (!dragging && mouse !== 'hover-drag')) return;
            const kind = dragging ? POINTER.drag : POINTER.hover;
            pending.push({
                source: 'pointer',
                x, y,
                dx: dx * kind.force,
                dy: dy * kind.force,
                dye: Math.min(kind.maxDye, travel * kind.dye),
                hue: fold(hueBase + simTime * 0.01),
                sigma: pointerSigma(kind.radius),
            });
            if (pending.length > POINTER.maxQueued)
                pending.splice(0, pending.length - POINTER.maxQueued);
        }

        function energy () {
            return settings.flow_vitality / DEFAULT_VITALITY;
        }

        function tempo () {
            return 0.4 + 0.6 * energy();
        }

        function step (dt) {
            if (effectivePaused())
                return { clear: false, field: { margin: TURBULENCE.margin, primitives: [], regime: TURBULENCE_ID, modes: [] }, splats: [] };
            dt = Math.min(MAX_STEP, Math.max(0, Number(dt) || 0));
            const splats = pending;
            pending = [];
            const clear = clearNext;
            clearNext = false;
            if (clear && settings.flow_vitality > 0 && hasDrops())
                for (let i = 0; i < DROPS.startup; i++) spawnDrop();

            simTime += dt;
            fieldTime += dt * tempo();
            hueBase = fold(hueBase + dt * 0.004);
            const e = energy();
            const modes = turbulenceModes(e);
            const dropRate = hasDrops() && e > 0 ? DROPS.rate * smoothstep(0, 0.25, e) : 0;
            replenish(splats, dt, dropRate);
            const frame = { clear, field: { margin: TURBULENCE.margin, primitives: [], regime: TURBULENCE_ID, modes }, splats };
            if (lightning) frame.strikes = discharges(dt);
            return frame;
        }

        function setAspect (aspect) {
            aspect = Number(aspect);
            if (!Number.isFinite(aspect) || aspect <= 0) return;
            aspect = Math.min(5, Math.max(0.2, aspect));
            W = aspect >= 1 ? aspect : 1;
            H = aspect >= 1 ? 1 : 1 / aspect;
        }

        function applyUserProperties (properties) {
            let reset = false;
            if (!properties || typeof properties !== 'object') return { reset };
            for (const name of Object.keys(DEFAULTS)) {
                if (!Object.prototype.hasOwnProperty.call(properties, name)) continue;
                const entry = properties[name];
                const raw = entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
                const value = normalizeSetting(name, raw);
                if (value === undefined || value === settings[name]) continue;
                settings[name] = value;
                if (RESTARTING.indexOf(name) >= 0) reset = true;
                if (name === 'power_mode') retimeGate();
            }
            if (reset) restart();
            return { reset };
        }

        function effectivePaused () {
            return hostPaused || documentHidden || contextLost;
        }

        function syncPause (wasPaused) {
            const isPaused = effectivePaused();
            if (isPaused && !wasPaused) {
                lastPointer = null;
                pending = [];
                if (lightning) lightning.clicks.length = 0;
            }
            if (!isPaused && wasPaused) resetGate();
            return isPaused;
        }

        function setPaused (paused) {
            const was = effectivePaused();
            hostPaused = !!paused;
            return syncPause(was);
        }

        function setDocumentHidden (hidden) {
            const was = effectivePaused();
            documentHidden = !!hidden;
            return syncPause(was);
        }

        function setContextLost (lost) {
            const was = effectivePaused();
            contextLost = !!lost;
            return syncPause(was);
        }

        function contextRestored () {
            if (!contextLost) return false;
            const was = effectivePaused();
            contextLost = false;
            clearNext = true;
            syncPause(was);
            return true;
        }

        function effectiveFps () {
            const caps = [POWER_PROFILES[settings.power_mode].fpsCap, hostFps]
                .filter(cap => typeof cap === 'number' && Number.isFinite(cap) && cap > 0);
            return caps.length ? Math.min.apply(null, caps) : null;
        }

        function applyGeneralProperties (properties) {
            const before = hostFps;
            if (properties && typeof properties === 'object' &&
                    Object.prototype.hasOwnProperty.call(properties, 'fps')) {
                let raw = properties.fps;
                if (raw !== null && typeof raw === 'object' && 'value' in raw) raw = raw.value;
                if (raw === null || raw === false) hostFps = null;
                else if (typeof raw === 'number' || typeof raw === 'string') {
                    const fps = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
                    if (Number.isFinite(fps) && fps > 0) hostFps = fps;
                    else if (fps === 0) hostFps = null;
                }
            }
            const resolved = { hostFps, effectiveFps: effectiveFps() };
            if (resolved.hostFps !== before) retimeGate();
            return resolved;
        }

        function resetGate () {
            lastTickMs = null;
            nextTickDue = null;
        }

        function retimeGate () {
            if (lastTickMs === null) return;
            const fps = effectiveFps();
            const anchor = lightning ? lastTickMs - 1000 * lightning.remainder : lastTickMs;
            nextTickDue = fps ? anchor + 1000 / fps : null;
        }

        function timedStep (elapsed, interval = 0) {
            if (!lightning) {
                const dt = Math.min(TICK_MAX_DT, elapsed);
                return Object.assign(step(dt), { dt });
            }
            if (clearNext || elapsed === 0) return Object.assign(step(0), { dt: 0 });
            const limit = Math.min(1, interval / 1000) + MAX_STEP;
            lightning.remainder += Math.min(limit, elapsed);
            let first = null;
            while (lightning.remainder + 0.002 >= LIGHTNING_STEP) {
                lightning.remainder -= LIGHTNING_STEP;
                const frame = Object.assign(step(LIGHTNING_STEP), { dt: LIGHTNING_STEP });
                if (!first) first = frame;
                else {
                    if (!first.following) first.following = [];
                    first.following.push(frame);
                }
            }
            return first;
        }

        function tick (nowMs) {
            if (effectivePaused()) return null;
            const now = Number(nowMs);
            if (!Number.isFinite(now)) return null;
            const fps = effectiveFps();
            const interval = fps ? 1000 / fps : 0;
            if (lastTickMs === null || now < lastTickMs) {
                lastTickMs = now;
                nextTickDue = interval ? now + interval : null;
                return timedStep(0);
            }
            const elapsed = now - lastTickMs;
            if (!interval) {
                lastTickMs = now;
                return timedStep(elapsed / 1000);
            }
            if (nextTickDue === null) nextTickDue = lastTickMs + interval;
            const tolerance = Math.max(2, Math.min(4, interval * 0.12));
            if (now < nextTickDue - tolerance) return null;
            const frame = timedStep(elapsed / 1000, interval);
            lastTickMs = now;
            nextTickDue += interval;
            if (nextTickDue <= now - tolerance) nextTickDue = now + interval;
            return frame;
        }

        function getState () {
            return {
                settings: Object.assign({}, settings),
                seed,
                regime: TURBULENCE_ID,
                profile: Object.assign({}, POWER_PROFILES[settings.power_mode]),
                hostFps,
                effectiveFps: effectiveFps(),
                paused: effectivePaused(),
                hostPaused,
                documentHidden,
                contextLost,
            };
        }

        restart();
        return { applyUserProperties, applyGeneralProperties, setPaused, setDocumentHidden, setContextLost,
            contextRestored, setAspect, pointer, click, step, tick, getState };
    }

    return { createController, PROPERTY_OPTIONS, DEFAULTS, POWER_PROFILES };
});

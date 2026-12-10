/*
 * Fluid Drift: Simulation State Controller.
 *
 * Pure JavaScript with no WebGL or DOM, so it runs unchanged in the page and in
 * Node's built-in test runner. It decides everything that happens to the
 * persistent two-pigment marbling medium and the fluid that carries it; the GPU
 * solver and medium only carry out what it returns.
 *
 * Colour belongs to two conserved, immiscible pigments (A = rose, B = the
 * second colour) that never fade. Autonomous life is a Driving Field: a
 * smooth, divergence-free, full-screen body force (the curl of an analytic
 * stream function) that follows one of four cyclic disturbance patterns and
 * crossfades between them without ever clearing the medium.
 *
 * Interface (createController({ entropy }), entropy defaulting to Math.random
 * and used only to draw a fresh seed when initial_seed is empty):
 *   applyUserProperties(properties) -> { reset }
 *       Takes Wallpaper Engine's payload ({ name: { value } }, full or partial).
 *       Only a changed initial_seed restarts (re-lays the pigments, resets the
 *       field clock and the growth controller). flow_pattern crossfades over
 *       20 s, except before the first step, when the seed's evolution simply
 *       starts on it; every other setting applies in place. Bad values are clamped to
 *       the manifest ranges (SLIDERS) or ignored. power_mode changes in
 *       place too and re-times the pacing gate.
 *   applyGeneralProperties(properties) -> { hostFps, effectiveFps }
 *       Takes the host's general payload. A positive finite fps sets the host
 *       frame-rate cap; 0/false/null clears it; anything else is ignored.
 *       effectiveFps is the lower active cap of the Power Mode fpsCap and
 *       the host cap, or null when neither caps.
 *   setPaused(paused), setDocumentHidden(hidden), setContextLost(lost)
 *       -> paused (the effective pause state). The effective pause is the
 *       OR of the three sources; entering it drops queued pointer splats
 *       and the last pointer sample, leaving it resets the pacing gate.
 *       Visible Flow Vitality 0 is not a pause source.
 *   contextRestored() -> recovered
 *       After a setContextLost(true): clears that source, asks the next
 *       stepped frame to clear and re-lay the rebuilt marbling medium once
 *       from the seeded layout, and resets the pacing gate. Settings, seed,
 *       pattern and evolution clocks carry on. A no-op without a loss.
 *   setAspect(aspect)
 *       The simulation's width / height; never restarts. Default 1.6.
 *   pointer({ x, y, down }) or pointer(null)
 *       One pointer sample in texture coordinates (0..1, y up) with the
 *       primary button state, or null when the pointer leaves. The move since
 *       the last sample stirs the fluid as mouse_mode allows, at the next step.
 *   measure([a, b])
 *       The latest mean coverage of pigment A and B over the screen (0..1),
 *       read back from the medium whenever a reading completes. It steers
 *       growth and the re-seed safety net, and nothing else: no reading, and
 *       no pointer stroke, ever changes the seeded field, layout or rotation.
 *   tick(nowMs) -> { clear, layout, field, splats, medium, dt } or null
 *       The page loop's pacing gate. Returns a step only when a frame is due
 *       at nowMs under the effective FPS (with a small vsync tolerance, so
 *       jittered 60 Hz / 120 Hz callbacks keep their cadence) and no pause
 *       source is active; dt is the time since the last stepped frame,
 *       clamped to 1/30 s, and 0 on the first tick after a gate reset.
 *   step(dt) -> { clear, layout, field, splats, medium }
 *       Advances simulated time by dt seconds (at most 0.1). While paused it
 *       is a no-op returning an empty field and consuming nothing.
 *       clear   true on the first step after a (re)start: empty the velocity
 *               and lay the pigments out afresh.
 *       layout  on that step { offsets: [[ax, ay], [bx, by]] }, the seeded
 *               noise offsets of each pigment's initial layout; else null.
 *       field   the Driving Field, a new object every step:
 *               { margin, primitives }. The force is
 *                   velocity += curl(E * psi) * dt,   curl psi = (dpsi/dy, -dpsi/dx)
 *               in texels per second, with psi the sum of the primitives in
 *               physical coordinates p (shorter axis = 1, origin at the
 *               centre; X, Y are texture coordinates 0..1) and E the product
 *               of a quintic smootherstep (C2, zero slope) over `margin`
 *               (shorter-axis units) from each wall. Primitives (at most 24,
 *               none at Flow Vitality 0), each { kind, amplitude, ... }:
 *                 gauss { x, y, size }    amplitude exp(-|p - (x, y)|^2 / size^2)
 *                 mode  { m, n }          amplitude sin(m pi X) sin(n pi Y) W
 *               where W = sin(pi X) sin(pi Y) keeps cell modes calm at walls.
 *               Vitality and crossfade weights are folded into the amplitudes.
 *       splats  pointer impulses { source: 'pointer', x, y, dx, dy, sigma }:
 *               velocity (dx, dy) in a gaussian exp(-|d|^2 / sigma^2) round
 *               (x, y), d in shorter-axis units. They carry no pigment.
 *       medium  { cohesion: [gA, gB], targets: [tA, tB], growth: [lA, lB], drops }
 *               cohesion  phase-separation rate of each pigment, 1/s
 *               targets   the mean coverage each pigment is held at
 *               growth    each pigment's signed growth rate, 1/s, from a
 *                         proportional-integral controller on the readings
 *               drops     re-seed drops { pigment: 0 | 1, x, y, radius, rate }:
 *                         pour `rate` (1/s) of that pigment into open water in
 *                         a gaussian of `radius` (shorter-axis units) round
 *                         (x, y)
 *   getState() -> { settings, seed, pattern, nextPattern, profile, hostFps,
 *                   effectiveFps, paused, hostPaused, documentHidden,
 *                   contextLost }
 *       pattern is the disturbance pattern now running and nextPattern the one
 *       a crossfade is bringing in, if any. profile is a copy of the active
 *       Power Mode budgets (POWER_PROFILES); paused is the effective pause
 *       state.
 *
 * POWER_PROFILES (exported) holds the per-mode budgets the page applies:
 * { fpsCap, maxDpr, simResolution, pressureIterations, phaseScale, phaseMin,
 *   phaseMax, preferFloatPhase, readSeconds }, with fpsCap/maxDpr null in
 *   High. phaseScale/phaseMin/phaseMax size the phase grid (shorter side,
 *   texels); preferFloatPhase asks for RGBA32F phase storage (RGBA16F
 *   otherwise); readSeconds is the mass-readback interval.
 *
 * Every pseudo-random choice comes from generators seeded by initial_seed (or
 * by a fresh seed when it is empty): one for the patterns and the rotation
 * order, one for the initial layout and one for re-seed drop placement, so a
 * seed replays the same layout, field and sweep timing for the same sequence
 * of steps. Rates are incommensurate multiples of one base rate, so no
 * pattern loops.
 */

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else
        (root.FluidDrift = root.FluidDrift || {}).controller = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const PATTERNS = [
        'twin-vortex-reversal',
        'tidal-shear-drift',
        'breeze-sweeps',
        'multi-cell-breathing',
    ];

    const PROPERTY_OPTIONS = {
        color_palette: ['rose-lavender', 'rose-champagne', 'aurora', 'ember', 'moonlit'],
        flow_pattern: ['random-cycle'].concat(PATTERNS),
        auto_rotate: ['off', '10m', '30m'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };

    // Integer sliders and the range each is clamped to.
    const SLIDERS = {
        flow_vitality: [0, 100],
        coverage_density: [20, 85],
        pigment_mix: [20, 80],
        viscosity_contrast: [0, 100],
    };

    const DEFAULTS = {
        color_palette: 'rose-lavender',
        flow_pattern: 'random-cycle',
        initial_seed: '',
        flow_vitality: 45,
        auto_rotate: '10m',
        mouse_mode: 'hover-drag',
        coverage_density: 52,
        pigment_mix: 50,
        viscosity_contrast: 60,
        power_mode: 'balanced',
    };

    // Power Mode resource budgets, applied live by the page without a
    // restart. fpsCap and maxDpr are null when the profile imposes no cap
    // (High: native refresh rate and full device pixel ratio). High's phase
    // grid, float preference and readback interval are the pre-Stage-3 values.
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, pressureIterations: 12, phaseScale: 0.42, phaseMin: 320, phaseMax: 640, preferFloatPhase: false, readSeconds: 0.4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, pressureIterations: 16, phaseScale: 0.50, phaseMin: 400, phaseMax: 768, preferFloatPhase: false, readSeconds: 0.3 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, pressureIterations: 20, phaseScale: 0.55, phaseMin: 448, phaseMax: 960, preferFloatPhase: true, readSeconds: 0.2 },
    };

    // The one setting whose change restarts; every other one applies in place.
    const RESTARTING = ['initial_seed'];

    // Driving Field tuning at the default vitality (45), as accepted on the
    // ticket #18 prototype.
    const FIELD = {
        strength: 30,            // texels/s^2 per unit peak speed of psi (shorter axis = 128 texels)
        margin: 0.12,            // boundary envelope width, shorter-axis units
        background: 0.3,         // weight of the shared cell modes under every pattern
        maxPrimitives: 24,
    };
    // Pointer impulses: velocity per unit of pointer travel (texture
    // coordinates) and gaussian width sigma in shorter-axis units, handed to
    // the solver unchanged. The pointer never adds pigment.
    const POINTER = {
        hover: { force: 2600, sigma: 0.057 },
        drag: { force: 6500, sigma: 0.07 },
        maxJump: 0.15,           // a longer hop (pointer re-entering) is not a stroke
        maxQueued: 8,
    };
    // The marbling medium (ticket #18, Candidate B).
    const MEDIUM = {
        cohesion: 5.6,           // phase-separation rate g, 1/s (7 x 2 x 0.40)
        softer: 0.3,             // gA = g (1 - 0.3 c): the rose pigment
        stiffer: 0.6,            // gB = g (1 + 0.6 c): the more cohesive second pigment
        gain: 6,                 // growth = clamp(6 e + 1.5 I, +-2.5), e = target - mean
        integral: 1.5,
        maxGrowth: 2.5,
        maxIntegral: 0.6,
        starved: 0.35,           // a pigment under 35% of its target ...
        starvedSeconds: 1.5,     // ... for this long is re-seeded by one drop
        dropSeconds: 2.5,        // rate 1.6 sin(pi age / 2.5)
        dropRate: 1.6,
        dropRadius: [0.06, 0.25],
    };
    const FADE_SECONDS = 20;     // a pattern change crossfades over this time
    const ROTATE_SECONDS = { off: Infinity, '10m': 600, '30m': 1800 };
    const DEFAULT_VITALITY = DEFAULTS.flow_vitality;
    const MAX_STEP = 0.1;        // longest step taken at once, in seconds
    const TICK_MAX_DT = 1 / 30;  // longest step the pacing gate hands out, in seconds
    const TWO_PI = Math.PI * 2;
    const W0 = TWO_PI / 40;      // base angular rate, radians per field-second
    // Incommensurate rate ratios.
    const RATIO = { golden: 0.6180339887, sqrt2: 1.4142135624, sqrt3: 0.5773502692,
        k: 0.7861513778, e: 0.3678794412, p: 0.3183098862 };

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

    function clamp01 (value) {
        return Math.min(1, Math.max(0, value));
    }

    function smoothstep (edge0, edge1, value) {
        const t = clamp01((value - edge0) / (edge1 - edge0));
        return t * t * (3 - 2 * t);
    }

    const sign = rng => (rng() < 0.5 ? -1 : 1);
    const phases = (rng, n) => Array.from({ length: n }, () => rng() * TWO_PI);

    // ---- primitives, each normalised so its peak speed is `speed` ----

    function gauss (x, y, size, speed) {
        // peak |grad| of exp(-r^2/s^2) is sqrt(2/e) / s = 0.8578 / s
        return { kind: 'gauss', amplitude: speed * size / 0.8578, x, y, size };
    }

    function mode (m, n, speed, W, H) {
        return { kind: 'mode', amplitude: speed / (Math.PI * Math.hypot(m / W, n / H)), m, n };
    }

    function scaled (primitives, k) {
        return primitives.map(p => Object.assign({}, p, { amplitude: p.amplitude * k }));
    }

    // Dirichlet cell modes sized for the screen aspect, each breathing at its
    // own incommensurate rate (a Taylor-Green / Fourier mix). Layout rows are
    // [n, dm, weight, rate]: n half-waves across the shorter axis, about n x
    // aspect + dm along the longer one.
    function nodeSet (rng, layout) {
        return layout.map(([n, dm, weight, rate]) => ({ n, dm, weight, rate, phase: rng() * TWO_PI }));
    }

    function nodePrimitives (set, t, W, H, total) {
        const landscape = W >= H;
        const ratio = landscape ? W / H : H / W;
        let sum = 0;
        set.forEach(s => { sum += s.weight * s.weight; });
        const normal = 1.2 / Math.sqrt(sum || 1);
        return set.map(s => {
            const long = Math.max(1, Math.round(s.n * ratio + s.dm));
            const m = landscape ? long : s.n;
            const n = landscape ? s.n : long;
            return mode(m, n, total * normal * s.weight * Math.sin(W0 * s.rate * t + s.phase), W, H);
        });
    }

    // ---- patterns: build(rng) -> (t, W, H) -> primitives at unit gain ----
    //
    // t is field time, which only moves forward. Each builder draws all of its
    // random choices from the generator it is given.
    const PATTERN_BUILDERS = {
        // Two co-rotating lobes on a wobbling ellipse, mirrored through the
        // centre. Their shared sense follows sign(r) |r|^0.6 of a slow sine, so
        // the circulation unwinds and reverses; a (1, 2) counter-mode keeps the
        // fluid moving through each reversal.
        'twin-vortex-reversal': rng => {
            const spin = sign(rng);
            const ph = phases(rng, 5);
            return (t, W, H) => {
                const angle = ph[0] + spin * (0.8 * W0 * t + 0.5 * Math.sin(W0 * RATIO.golden * t + ph[1]));
                const r = Math.sin(W0 * RATIO.sqrt3 * t + ph[2]);
                const sense = Math.sign(r) * Math.pow(Math.abs(r), 0.6);
                const cx = 0.2 * W * Math.cos(angle);
                const cy = 0.16 * H * Math.sin(angle);
                return [
                    gauss(cx, cy, 0.18, 1.3 * sense * (1 + 0.2 * Math.sin(W0 * RATIO.k * t + ph[3]))),
                    gauss(-cx, -cy, 0.18, 1.3 * sense * (1 + 0.2 * Math.sin(W0 * 0.9 * t + ph[4]))),
                    mode(1, 2, 0.35 * Math.cos(W0 * RATIO.sqrt3 * t + ph[2]), W, H),
                ];
            };
        },
        // Shear bands along the longer axis in quadrature push-pull, so they
        // drift apart and relax back (axes swap in portrait).
        'tidal-shear-drift': rng => {
            const ph = phases(rng, 4);
            return (t, W, H) => {
                const landscape = W >= H;
                const L = Math.max(1, Math.round(0.6 * Math.max(W, H)));
                const band = (n, speed) => (landscape ? mode(L, n, speed, W, H) : mode(n, L, speed, W, H));
                return [
                    band(2, 1.1 * Math.sin(0.7 * W0 * t + ph[0]) * (1 + 0.25 * Math.sin(W0 * RATIO.e * t + ph[2]))),
                    band(3, 0.8 * Math.cos(0.7 * RATIO.sqrt2 * W0 * t + ph[1])),
                    band(4, 0.45 * Math.sin(W0 * RATIO.p * t + ph[3])),
                ];
            };
        },
        // Calm cells punctuated by intermittent invisible sweeps: a travelling
        // jet (an opposite-sign lobe pair) along a bowed chord through the
        // centre at a random angle. The first starts 2-6 s in; each lasts
        // 6-11 s, then 3-11 s pass before the next.
        'breeze-sweeps': rng => {
            const calm = nodeSet(rng, [[1, 0, 0.8, RATIO.k], [2, 0, 0.5, RATIO.golden]]);
            const sweepRng = seededRandom(Math.floor(rng() * 4294967296));
            let sweep = null;
            function schedule (start) {
                sweep = {
                    start,
                    length: 6 + 5 * sweepRng(),
                    angle: sweepRng() * TWO_PI,
                    bow: (sweepRng() - 0.5) * 0.9,
                    strength: 1.4 + 0.6 * sweepRng(),
                };
            }
            schedule(2 + 4 * sweepRng());
            return (t, W, H) => {
                while (t >= sweep.start + sweep.length)
                    schedule(sweep.start + sweep.length + 3 + 8 * sweepRng());
                const primitives = nodePrimitives(calm, t, W, H, 0.35);
                if (t < sweep.start) return primitives;
                const s = (t - sweep.start) / sweep.length;
                const half = 0.5 * 0.425 * Math.hypot(W, H);   // the path spans 0.425 x the diagonal
                const ux = Math.cos(sweep.angle);
                const uy = Math.sin(sweep.angle);
                const along = (2 * s - 1) * half;
                const across = sweep.bow * Math.sin(Math.PI * s);
                const cx = ux * along - uy * across;
                const cy = uy * along + ux * across;
                const speed = sweep.strength * Math.pow(Math.sin(Math.PI * s), 2);
                // A positive lobe turns counter-clockwise, so the pair's
                // shared flow between them runs along the sweep.
                primitives.push(gauss(cx - uy * 0.09, cy + ux * 0.09, 0.13, speed));
                primitives.push(gauss(cx + uy * 0.09, cy - ux * 0.09, 0.13, -speed));
                return primitives;
            };
        },
        // Six cell modes of different scales, each breathing at its own rate,
        // so cells drift, merge and split with no dead corner.
        'multi-cell-breathing': rng => {
            const set = nodeSet(rng, [[1, -1, 0.6, RATIO.golden], [1, 0, 0.7, RATIO.k], [2, 1, 0.6, 1.0],
                [2, 0, 0.6, 1.272], [3, -1, 0.45, 0.927], [3, 1, 0.35, RATIO.sqrt2]]);
            return (t, W, H) => nodePrimitives(set, t, W, H, 1.1);
        },
    };

    // The host value of one property, or undefined if it cannot be used.
    function normalizeSetting (name, raw) {
        const range = SLIDERS[name];
        if (range) {
            if (raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object')
                return undefined;
            const number = Number(raw);
            if (!Number.isFinite(number)) return undefined;
            return Math.round(Math.min(range[1], Math.max(range[0], number)));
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
        let W = 1.6;        // physical width and height, shorter axis = 1
        let H = 1;
        let rng;            // pattern choices and phases, nothing else
        let seed;
        let fieldTime;      // the Driving Field's clock, sped up by vitality
        let flows;          // [{ pattern, primitives, from, to, fade }] blended by weight
        let sinceRotation;  // seconds the current Random Cycle pattern has run
        let background;     // shared cell modes under every pattern
        let clearNext;      // true until the first step after a (re)start or a context recovery
        let neverStepped;   // true until a step actually runs after a (re)start
        let layout;         // the initial layout handed out with that step
        let pending = [];   // pointer splats waiting for the next step
        let reseedRng;      // re-seed drop placement, nothing else
        let coverage;       // the latest measured mean of each pigment, or null
        let integral;       // [IA, IB] of the growth controller
        let starvedFor;     // [A, B] seconds each pigment has been starved
        let drops;          // re-seed drops still pouring in
        let lastPointer = null;
        let hostFps = null;      // the host's global frame-rate cap, or null
        let lastTickMs = null;   // timestamp of the last tick()-stepped frame
        let nextTickDue = null;  // when the next capped frame is due, phase-preserved
        let hostPaused = false;       // setPaused from the host
        let documentHidden = false;   // document.hidden
        let contextLost = false;      // the WebGL context is lost

        function restart () {
            seed = settings.initial_seed || String(Math.floor(entropy() * 4294967296));
            begin();
        }

        // Starts the evolution of the current seed from its beginning.
        function begin () {
            const hash = hashSeed(seed);
            rng = seededRandom(hash);
            const layoutRng = seededRandom(hash ^ 0x85EBCA6B);
            layout = { offsets: [[layoutRng() * 256, layoutRng() * 256], [layoutRng() * 256, layoutRng() * 256]] };
            reseedRng = seededRandom(hash ^ 0x27D4EB2F);
            coverage = null;
            integral = [0, 0];
            starvedFor = [0, 0];
            drops = [];
            fieldTime = 0;
            sinceRotation = 0;
            clearNext = true;
            neverStepped = true;
            background = nodeSet(rng, [[1, 0, 1, RATIO.golden], [2, 0, 0.7, RATIO.k]]);
            let pattern = settings.flow_pattern;
            if (pattern === 'random-cycle')
                pattern = PATTERNS[Math.floor(rng() * PATTERNS.length)];
            flows = [newFlow(pattern, 1, 1)];
        }

        // A running pattern whose weight goes from `from` to `to` over a fade.
        function newFlow (pattern, from, to) {
            return { pattern, primitives: PATTERN_BUILDERS[pattern](rng), from, to, fade: from === to ? FADE_SECONDS : 0 };
        }

        const weightOf = flow => flow.from + (flow.to - flow.from) * smoothstep(0, FADE_SECONDS, flow.fade);
        // The pattern now running or fading in.
        const current = () => flows[flows.length - 1];

        // Crossfades from whatever is blended now to `pattern`, never clearing.
        // A pattern still fading out is faded back in rather than started
        // again, so at most one flow per pattern is ever blended.
        function fadeTo (pattern) {
            let target = null;
            flows.forEach(flow => {
                flow.from = weightOf(flow);
                flow.to = 0;
                flow.fade = 0;
                if (flow.pattern === pattern) target = flow;
            });
            if (target) {
                flows.splice(flows.indexOf(target), 1);
                target.to = 1;
                flows.push(target);
            } else {
                flows.push(newFlow(pattern, 0, 1));
            }
            sinceRotation = 0;
        }

        function fading () {
            return flows.some(flow => flow.fade < FADE_SECONDS);
        }

        function advanceFades (dt) {
            flows.forEach(flow => { flow.fade = Math.min(FADE_SECONDS, flow.fade + dt); });
            flows = flows.filter(flow => flow === current() || flow.fade < FADE_SECONDS || flow.to > 0);
        }

        // Random Cycle: after the interval, fade in another pattern drawn from the seed.
        function rotate (dt) {
            if (settings.flow_pattern !== 'random-cycle' || fading()) return;
            sinceRotation += dt;
            if (sinceRotation < ROTATE_SECONDS[settings.auto_rotate]) return;
            const others = PATTERNS.filter(id => id !== current().pattern);
            fadeTo(others[Math.floor(rng() * others.length)]);
        }

        function pointer (sample) {
            if (effectivePaused()) {
                lastPointer = null;
                return;
            }
            if (!sample) {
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
            pending.push({ source: 'pointer', x, y, dx: dx * kind.force, dy: dy * kind.force, sigma: kind.sigma });
            if (pending.length > POINTER.maxQueued)
                pending.splice(0, pending.length - POINTER.maxQueued);
        }

        // ---- the medium ----

        // The latest mean coverage of the two pigments, as read back from the
        // medium. Out-of-range or malformed readings are ignored.
        function measure (reading) {
            if (!Array.isArray(reading) || reading.length !== 2) return;
            if (!reading.every(value => typeof value === 'number' && value >= 0 && value <= 1)) return;
            coverage = [reading[0], reading[1]];
        }

        function targets () {
            const f = settings.coverage_density / 100;
            const m = settings.pigment_mix / 100;
            return [f * m, f * (1 - m)];
        }

        function cohesion () {
            const c = settings.viscosity_contrast / 100;
            return [MEDIUM.cohesion * (1 - MEDIUM.softer * c), MEDIUM.cohesion * (1 + MEDIUM.stiffer * c)];
        }

        // One proportional-integral step for each pigment, with anti-windup:
        // the integral only grows while the output is unsaturated or the
        // error has turned against it.
        function regulate (dt, target) {
            if (!coverage) return [0, 0];
            return target.map((goal, s) => {
                const error = goal - coverage[s];
                const raw = MEDIUM.gain * error + MEDIUM.integral * integral[s];
                if (Math.abs(raw) < MEDIUM.maxGrowth || Math.sign(error) !== Math.sign(integral[s]))
                    integral[s] = Math.min(MEDIUM.maxIntegral, Math.max(-MEDIUM.maxIntegral, integral[s] + error * dt));
                const output = MEDIUM.gain * error + MEDIUM.integral * integral[s];
                return Math.min(MEDIUM.maxGrowth, Math.max(-MEDIUM.maxGrowth, output));
            });
        }

        // The safety net: a pigment starved for long enough gets one soft
        // gaussian drop into open water, sized for its deficit.
        function reseed (dt, target) {
            drops.forEach(drop => { drop.age += dt; });
            drops = drops.filter(drop => drop.age < MEDIUM.dropSeconds);
            if (!coverage) return;
            target.forEach((goal, s) => {
                // The clock waits while a drop is pouring, so the next drop
                // only follows once the reading has had time to show it.
                if (drops.some(drop => drop.pigment === s)) return;
                const starving = coverage[s] < MEDIUM.starved * goal;
                // dt 0 (a paused step) advances no clock, reset included.
                if (dt > 0) starvedFor[s] = starving ? starvedFor[s] + dt : 0;
                if (starvedFor[s] < MEDIUM.starvedSeconds) return;
                starvedFor[s] = 0;
                const deficit = goal - coverage[s];
                const radius = 0.6 * Math.sqrt(deficit * W * H / Math.PI);
                drops.push({
                    pigment: s,
                    x: 0.2 + 0.6 * reseedRng(),
                    y: 0.2 + 0.6 * reseedRng(),
                    radius: Math.min(MEDIUM.dropRadius[1], Math.max(MEDIUM.dropRadius[0], radius)),
                    age: 0,
                });
            });
        }

        function mediumStep (dt) {
            const target = targets();
            const growth = regulate(dt, target);
            reseed(dt, target);
            return {
                cohesion: cohesion(),
                targets: target,
                growth,
                drops: drops.map(drop => ({
                    pigment: drop.pigment, x: drop.x, y: drop.y, radius: drop.radius,
                    rate: MEDIUM.dropRate * Math.sin(Math.PI * Math.min(1, drop.age / MEDIUM.dropSeconds)),
                })),
            };
        }

        // Field energy and tempo as multiples of their default-vitality values.
        function energy () {
            return settings.flow_vitality / DEFAULT_VITALITY;
        }

        function tempo () {
            return 0.4 + 0.6 * energy();
        }

        function drivingPrimitives (e) {
            let primitives = [];
            flows.forEach(flow => {
                const weight = weightOf(flow);
                // Evaluated even at weight 0, so a pattern's own clock (the
                // breeze sweep schedule) never depends on the blend.
                const own = flow.primitives(fieldTime, W, H);
                if (weight > 0) primitives = primitives.concat(scaled(own, weight));
            });
            primitives = primitives.concat(nodePrimitives(background, fieldTime, W, H, FIELD.background));
            return scaled(primitives.slice(0, FIELD.maxPrimitives), e * FIELD.strength);
        }

        function step (dt) {
            if (effectivePaused())
                return { clear: false, layout: null, field: { margin: FIELD.margin, primitives: [] },
                    splats: [], medium: mediumStep(0) };
            dt = Math.min(MAX_STEP, Math.max(0, Number(dt) || 0));
            const clear = clearNext;
            clearNext = false;
            if (clear) neverStepped = false;
            const splats = pending;
            pending = [];
            fieldTime += dt * tempo();
            advanceFades(dt);
            rotate(dt);
            const e = energy();
            const primitives = e > 0 ? drivingPrimitives(e) : [];
            return {
                clear,
                layout: clear ? layout : null,
                field: { margin: FIELD.margin, primitives },
                splats,
                medium: mediumStep(dt),
            };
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
                if (name === 'auto_rotate') sinceRotation = 0;
                if (name === 'power_mode') retimeGate();
                if (name === 'flow_pattern' && !reset) {
                    // Before the first step nothing has moved yet (the host's
                    // saved settings arrive just after load): start on the
                    // saved pattern rather than fade to it. A pending
                    // recovery clear (contextRestored) is not this: the
                    // evolution has moved, so a pattern edit crossfades.
                    if (neverStepped) begin();
                    else if (value === 'random-cycle') sinceRotation = 0;
                    else if (value !== current().pattern) fadeTo(value);
                }
            }
            if (reset) restart();
            return { reset };
        }

        // The combined pause state: any active source pauses. Entering a
        // pause drops queued pointer splats and the last pointer sample, so
        // no stale drag carries over; leaving the last source resets the
        // pacing gate, so resuming steps with dt 0 and no clock jump.
        // Visible Flow Vitality 0 is none of these sources and never pauses.
        function syncPause (wasPaused) {
            const isPaused = effectivePaused();
            if (isPaused && !wasPaused) {
                lastPointer = null;
                pending = [];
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

        // Recovery from a lost context: the page rebuilds its GPU pipelines
        // and calls this. Settings, seed, pattern and the evolution clocks
        // (field, rotation, growth, starvation) are preserved; only the next
        // stepped frame is asked to clear once, which re-lays the marbling
        // medium from the seeded layout and its current targets, and the
        // pacing gate resets so that frame steps with dt 0. Without a
        // preceding loss this is a no-op.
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

        // The host fps of an applyGeneralProperties payload: a positive finite
        // number sets the cap, 0/false/null (the disabled sentinel) clears
        // it, and anything else — a missing fps, a negative or non-numeric
        // value, a non-object payload — is ignored and keeps the old cap.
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

        // ---- frame pacing: the gate the page loop ticks through ----

        function resetGate () {
            lastTickMs = null;
            nextTickDue = null;
        }

        // A cap change re-times the next frame from the last stepped one.
        function retimeGate () {
            if (lastTickMs === null) return;
            const fps = effectiveFps();
            nextTickDue = fps ? lastTickMs + 1000 / fps : null;
        }

        function effectivePaused () {
            return hostPaused || documentHidden || contextLost;
        }

        // tick(nowMs) -> { clear, layout, field, splats, medium, dt } stepping, or
        // null when the frame is not due yet. The due time advances by one
        // interval from its previous slot (phase preserved) and a frame is due
        // from a small tolerance before its slot, so a vsync callback jittered a
        // millisecond early never drops to half rate; a long stall resyncs
        // the slot instead of bursting catch-up frames. dt is the time
        // since the last stepped frame, clamped to TICK_MAX_DT; the first
        // tick after a reset (start or resume) steps with dt 0.
        // step(dt) remains the plain evolution step underneath.
        function tick (nowMs) {
            if (effectivePaused()) return null;
            const now = Number(nowMs);
            if (!Number.isFinite(now)) return null;
            const fps = effectiveFps();
            const interval = fps ? 1000 / fps : 0;
            if (lastTickMs === null || now < lastTickMs) {
                lastTickMs = now;
                nextTickDue = interval ? now + interval : null;
                return Object.assign(step(0), { dt: 0 });
            }
            const elapsed = now - lastTickMs;
            if (!interval) {
                const dt = Math.min(TICK_MAX_DT, elapsed / 1000);
                lastTickMs = now;
                return Object.assign(step(dt), { dt });
            }
            if (nextTickDue === null) nextTickDue = lastTickMs + interval;
            const tolerance = Math.max(2, Math.min(4, interval * 0.12));
            if (now < nextTickDue - tolerance) return null;
            const dt = Math.min(TICK_MAX_DT, elapsed / 1000);
            const frame = step(dt);
            lastTickMs = now;
            nextTickDue += interval;
            if (nextTickDue <= now - tolerance) nextTickDue = now + interval;
            return Object.assign(frame, { dt });
        }

        function getState () {
            const now = current();
            return {
                settings: Object.assign({}, settings),
                seed,
                pattern: fading() ? flows[0].pattern : now.pattern,
                nextPattern: fading() ? now.pattern : null,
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
            contextRestored, setAspect, pointer, measure, step, tick, getState };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, PATTERNS, DEFAULTS, POWER_PROFILES };
});

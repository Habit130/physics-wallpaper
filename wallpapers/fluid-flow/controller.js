/*
 * Fluid Flow: Simulation State Controller.
 *
 * Pure JavaScript with no WebGL or DOM, so it runs unchanged in the page and in
 * Node's built-in test runner. It owns everything that decides what happens to
 * the fluid; the GPU solver only carries out what it returns.
 *
 * The continuous background has two decoupled parts:
 *   Driving Field       a smooth, divergence-free, full-screen body force (the
 *                       curl of an analytic stream function) that slowly and
 *                       aperiodically evolves; it moves the whole fluid.
 *   Dye Replenishment   sparse, wide, soft, low-peak ink drops that fade in
 *                       over a fraction of a second away from the walls; they
 *                       carry no momentum.
 *
 * Interface (createController({ entropy }), entropy defaulting to Math.random
 * and used only to draw a fresh seed when initial_seed is empty):
 *   applyUserProperties(properties) -> { reset }
 *       Takes Wallpaper Engine's payload ({ name: { value } }, full or partial).
 *       Changing initial_seed or flow_pattern restarts the evolution; every
 *       other setting changes in place, power_mode included. Bad values are
 *       clamped or ignored.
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
 *       stepped frame to clear the rebuilt GPU fields once, and resets the
 *       pacing gate. Settings, seed, preset and evolution clocks carry on;
 *       an unawakened Blank Start stays dormant. A no-op without a loss.
 *   setAspect(aspect)
 *       The simulation's width / height. Fields and drops are laid out in
 *       physical coordinates for it; it never restarts. Default 1.6.
 *   click(x, y) queues a primary press in Lightning when the mouse is enabled.
 *   pointer({ x, y, down }) or pointer(null)
 *       One pointer sample in texture coordinates (0..1, y up) with the
 *       primary button state, or null when the pointer leaves. The move since
 *       the last sample stirs the fluid as mouse_mode allows, at the next step;
 *       in Blank Start the first such stroke wakes the Driving Field.
 *   tick(nowMs) -> { clear, field, splats, dt } or null
 *       The page loop's pacing gate. Returns a step only when a frame is due
 *       at nowMs under the effective FPS (with a small vsync tolerance, so
 *       jittered 60 Hz / 120 Hz callbacks keep their cadence) and no pause
 *       source is active; dt is the time since the last stepped frame,
 *       clamped to 1/30 s, and 0 on the first tick after a gate reset.
 *       Lightning advances the solver on a fixed 60 Hz grid, returning
 *       null between grid points and any additional steps in following[].
 *       Allow a capped interval (up to 1 s) plus 0.1 s of delay.
 *   step(dt) -> { clear, field, splats }
 *       Advances simulated time by dt seconds (at most 0.1). While paused it
 *       is a no-op returning an empty field and consuming nothing.
 *       clear   true on the first step after a (re)start.
 *       field   the Driving Field for this step, a new object every step:
 *               { margin, primitives }. The force is
 *                   velocity += curl(E * psi) * dt,   curl psi = (dpsi/dy, -dpsi/dx)
 *               in texels per second, with psi the sum of the primitives in
 *               physical coordinates p (shorter axis = 1, origin at the
 *               centre; X, Y are texture coordinates 0..1) and E the product
 *               of a quintic smootherstep (C2, zero slope) over `margin`
 *               (shorter-axis units) from each wall. Primitives (at most 24,
 *               none when the field is off), each { kind, amplitude, ... }:
 *                 gauss { x, y, size }    amplitude exp(-|p - (x, y)|^2 / size^2)
 *                 mode  { m, n }          amplitude sin(m pi X) sin(n pi Y) W
 *                 ring  { x, y, radius, width, waves: [a3, p3, a5, p5] }
 *                         amplitude width (tanh((r - R(phi)) / width) - 1),
 *                         R(phi) = radius (1 + a3 sin(3 phi + p3) + a5 sin(5 phi + p5))
 *                 gyre  { e, vertical }   amplitude sin(pi f(2 X')) sin(pi Y') W,
 *                         f(s) = e s^2 + (1 - 2e) s, X' along the long axis
 *                         (Y when vertical), Y' across it
 *               where W = sin(pi X) sin(pi Y) keeps cell modes calm at walls.
 *               Vitality, the Blank Start wake and Random Cycle crossfade
 *               weights are already folded into the amplitudes.
 *               In the Turbulence pattern the field instead carries
 *               regime: 'turbulence', no primitives and modes, at most 20
 *               { kx, ky, ar, ai } (none when the field is off), with
 *                   psi = sum ar cos(2 pi k.p) - ai sin(2 pi k.p)
 *               (k in cycles per shorter-axis unit, no cell window) under
 *               the same envelope and curl. The regime also asks the
 *               solver for forced-dissipative dynamics: low linear drag,
 *               explicit viscosity, no vorticity confinement.
 *       splats  { source: 'pointer' | 'drop', x, y, dx, dy, dye, hue, sigma }:
 *               a velocity impulse (dx, dy) and an amount of dye with its
 *               gradient coordinate hue (0..1), in a gaussian
 *               exp(-|d|^2 / sigma^2) round (x, y), d in shorter-axis units.
 *               Drops never carry velocity.
 *       strikes Lightning only. Each branched discharge couples dye with a
 *               one-shot push along the same paths. The sole exception to
 *               dye-only automatic injection. Each path has a gain and a
 *               list of [x, y] points in texture coordinates.
 *   getState() -> { settings, seed, preset, nextPreset, dormant, profile,
 *                   hostFps, effectiveFps, paused, hostPaused,
 *                   documentHidden, contextLost }
 *       preset is the pattern now running ('turbulence' in Turbulence, null
 *       in Blank Start) and
 *       nextPreset the one a Random Cycle rotation is fading in, if any.
 *       profile is a copy of the active Power Mode budgets (POWER_PROFILES);
 *       paused is the effective pause state.
 *
 * POWER_PROFILES (exported) holds the per-mode budgets the page applies:
 * { fpsCap, maxDpr, simResolution, dyeResolution, pressureIterations,
 *   bloomResolution, bloomIterations }, with fpsCap/maxDpr null in High.
 *
 * Every pseudo-random choice comes from generators seeded by initial_seed (or
 * by a fresh seed when it is empty), so a seed replays the same evolution of
 * both the Driving Field and the drops.
 *
 * Turbulence is not one of the cyclic presets: Random Cycle never picks it,
 * and choosing it restarts like any other pattern change. Its forcing comes
 * from its own seeded generator and depends only on field time, so a seed
 * replays it at any frame rate.
 *
 * Structures follow forced two-dimensional flow: Gaussian vortex lobes,
 * Kolmogorov-style shear and Karman-like streets, Taylor-Green cell modes and
 * the time-dependent double gyre (Shadden, Lekien and Marsden 2005). Rates are
 * incommensurate multiples of one base rate, so no preset loops.
 */

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else
        (root.FluidFlow = root.FluidFlow || {}).controller = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const PRESETS = [
        'twin-vortex-orbit',
        'counter-rotating-vortex-street',
        'orbital-ring-current',
        'gentle-figure-8-drift',
        'soft-multi-node-drift',
    ];

    // Forced turbulence: a pattern of its own, outside the cyclic presets, so
    // Random Cycle never rotates into or out of its dynamics.
    const TURBULENCE_ID = 'turbulence';
    const LIGHTNING_ID = 'lightning';

    const PROPERTY_OPTIONS = {
        color_palette: ['rose-dusk', 'aurora', 'abyssal', 'amber-ember', 'moonlit-silver'],
        flow_pattern: ['random-cycle', 'blank-start'].concat(PRESETS, [TURBULENCE_ID, LIGHTNING_ID]),
        auto_rotate: ['off', '10m', '30m'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        power_mode: ['eco', 'balanced', 'high'],
    };

    const DEFAULTS = {
        color_palette: 'rose-dusk',
        flow_pattern: 'random-cycle',
        initial_seed: '',
        flow_vitality: 45,
        auto_rotate: '10m',
        mouse_mode: 'hover-drag',
        power_mode: 'balanced',
    };

    // Power Mode resource budgets, applied live by the page without a
    // restart. fpsCap and maxDpr are null when the profile imposes no cap
    // (High: native refresh rate and full device pixel ratio).
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, dyeResolution: 512, pressureIterations: 12, bloomResolution: 128, bloomIterations: 4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, dyeResolution: 768, pressureIterations: 16, bloomResolution: 192, bloomIterations: 6 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, dyeResolution: 1024, pressureIterations: 20, bloomResolution: 256, bloomIterations: 8 },
    };

    // Settings whose change restarts the evolution; every other one applies in place.
    const RESTARTING = ['initial_seed', 'flow_pattern'];

    // Driving Field tuning at the default vitality (45), validated by habit on
    // the side-by-side prototype (ticket #12).
    const FIELD = {
        strength: 30,            // texels/s^2 per unit peak speed of psi (shorter axis = 128 texels)
        margin: 0.12,            // boundary envelope width, shorter-axis units
        background: 0.4,         // weight of the shared low-wavenumber cell modes under every flow
        gains: {
            'twin-vortex-orbit': 1.3,
            'counter-rotating-vortex-street': 1,
            'orbital-ring-current': 1.3,
            'gentle-figure-8-drift': 1,
            'soft-multi-node-drift': 1,
        },
        maxPrimitives: 24,
    };
    // Dye Replenishment: sparse soft drops, dye only.
    const DROPS = {
        rate: 0.9,               // drops per second at full rate (vitality ~11 and up)
        sigma: 0.14,             // gaussian width, shorter-axis units (x 0.8..1.2)
        peak: 0.45,              // dye density at the centre (x 0.75..1.25)
        ramp: 0.32,              // seconds each drop fades in over
        margin: 0.15,            // centres keep this + sigma from every wall
        startup: 4,              // drops on the first step after a (re)start, when vitality > 0
    };
    // Pointer impulses: velocity per unit of pointer travel (texture coordinates),
    // dye per unit of travel (capped per sample) and splat radius (upstream
    // SPLAT_RADIUS units). Dye is 0.35 x the point-emitter era's, since dye now
    // lives about four times longer.
    const POINTER = {
        hover: { force: 2600, dye: 0.875, maxDye: 0.021, radius: 0.2 },
        drag: { force: 6500, dye: 2.45, maxDye: 0.0875, radius: 0.28 },
        maxJump: 0.15,           // a longer hop (pointer re-entering) is not a stroke
        maxQueued: 8,
    };
    // Turbulence forcing at the default vitality, validated by habit on the
    // Turbulence Lab prototype: band-limited stochastic forcing of `modes`
    // Fourier stream-function modes at about `wavenumber` cycles per shorter
    // side (x 0.85..1.15, directions spread over a half circle), whose complex
    // amplitudes follow independent Ornstein-Uhlenbeck processes with
    // correlation time `memory` field-seconds. The processes advance on a fixed
    // grid of `knot` field-seconds and are interpolated between knots, so the
    // forcing depends only on field time, not on the frame rate.
    const TURBULENCE = {
        modes: 20,
        wavenumber: 2.5,
        spread: 0.15,
        force: 900,              // RMS forcing, texels/s^2
        memory: 1.5,             // OU correlation time, field-seconds
        knot: 0.05,              // OU update interval, field-seconds
        // Boundary envelope width, shorter-axis units. Fourier psi does not
        // vanish at the walls, so the envelope's own gradient forces a band
        // along them; at the presets' 0.12 that band peaked above the
        // interior (wall jets), at 0.2 it stays about as strong as the
        // interior at peak and two thirds of it in RMS.
        margin: 0.2,
        // Drop peak gain. Turbulence tears drops into thin filaments that
        // read about 2.5x darker than the presets' dye on screen; twice the
        // dye brings its mean brightness level with them (Silk Dye's
        // exposure and bloom are nonlinear: 3x overshoots).
        dye: 2,
    };
    const WAKE_SECONDS = 8;      // Blank Start ramps the field and drops up over this time
    const FADE_SECONDS = 45;     // a Random Cycle rotation crossfades over this time
    const ROTATE_SECONDS = { off: Infinity, '10m': 600, '30m': 1800 };
    const DEFAULT_VITALITY = DEFAULTS.flow_vitality;
    const MAX_STEP = 0.1;        // longest step taken at once, in seconds
    const TICK_MAX_DT = 1 / 30;  // longest step the pacing gate hands out, in seconds
    const LIGHTNING_STEP = 1 / 60;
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

    // Folds any number into 0..1 and back, so a drifting hue never jumps.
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

    const sign = rng => (rng() < 0.5 ? -1 : 1);

    // ---- primitives, each normalised so its peak speed is `speed` ----

    function gauss (x, y, size, speed) {
        // peak |grad| of exp(-r^2/s^2) is sqrt(2/e) / s = 0.8578 / s
        return { kind: 'gauss', amplitude: speed * size / 0.8578, x, y, size };
    }

    function mode (m, n, speed, W, H) {
        return { kind: 'mode', amplitude: speed / (Math.PI * Math.hypot(m / W, n / H)), m, n };
    }

    function ring (x, y, radius, width, speed, waves) {
        return { kind: 'ring', amplitude: speed, x, y, radius, width, waves };
    }

    function gyre (e, vertical, speed, W, H) {
        const along = vertical ? H : W;
        const across = vertical ? W : H;
        return { kind: 'gyre', amplitude: speed / (Math.PI * Math.max(2 / along, 1 / across)), e, vertical };
    }

    function scaled (primitives, k) {
        return primitives.map(p => Object.assign({}, p, { amplitude: p.amplitude * k }));
    }

    // Dirichlet cell modes sized for the screen aspect, each breathing at its
    // own incommensurate rate (a Taylor-Green / Fourier mix).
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

    // ---- presets: build(rng) -> (t, W, H) -> primitives at unit gain ----
    const PRESET_BUILDERS = {
        // Two same-sign lobes orbiting the centre on a breathing, wobbling
        // ellipse, over a slowly reversing (1, 2) cross-shear mode.
        'twin-vortex-orbit': rng => {
            const spin = sign(rng);
            const start = rng() * TWO_PI;
            const ph = [0, 1, 2, 3, 4].map(() => rng() * TWO_PI);
            return (t, W, H) => {
                const angle = start + spin * (W0 * t + 0.6 * Math.sin(W0 * RATIO.golden * t + ph[0]));
                const breathe = 1 + 0.18 * Math.sin(W0 * RATIO.sqrt2 * t + ph[1]);
                const cx = 0.19 * W * breathe * Math.cos(angle);
                const cy = 0.15 * H * breathe * Math.sin(angle);
                const s1 = spin * (1 + 0.25 * Math.sin(W0 * RATIO.k * t + ph[2]));
                const s2 = spin * (1 + 0.25 * Math.sin(W0 * 0.9 * t + ph[3]));
                return [
                    gauss(cx, cy, 0.17, s1),
                    gauss(-cx, -cy, 0.17, s2),
                    mode(1, 2, 0.25 * Math.sin(W0 * 0.53 * t + ph[4]), W, H),
                ];
            };
        },
        // Two staggered rows of opposite-sign lobes travelling along the long
        // axis, faded in and out at the ends so the wrap never shows, over a
        // centre-line shear jet.
        'counter-rotating-vortex-street': rng => {
            const dir = sign(rng);
            const offset = rng();
            const ph = [0, 1, 2, 3].map(() => rng() * TWO_PI);
            return (t, W, H) => {
                const landscape = W >= H;
                const L = landscape ? W : H;
                const S = landscape ? H : W;
                const N = Math.min(6, Math.max(3, Math.round(L / 0.42)));
                const travel = offset + dir * (t / 70 + 0.05 * Math.sin(W0 * RATIO.golden * t + ph[0]));
                const gap = 0.16 * S * (1 + 0.15 * Math.sin(W0 * RATIO.sqrt2 * t + ph[1]));
                const primitives = [];
                for (const row of [1, -1]) {
                    for (let i = 0; i < N; i++) {
                        let u = (i + (row > 0 ? 0 : 0.5)) / N + travel;
                        u -= Math.floor(u);
                        const fade = smoothstep(0, 0.22, u) * smoothstep(1, 0.78, u);
                        const a = (u - 0.5) * (L - 0.1);
                        const b = row * gap + 0.03 * Math.sin(W0 * 1.7 * t + i * 2.1 + ph[2]);
                        const speed = row * dir * 0.9 * fade;
                        primitives.push(landscape ? gauss(a, b, 0.13, speed) : gauss(b, a, 0.13, speed));
                    }
                }
                const jet = -dir * 0.4 * (1 + 0.3 * Math.sin(W0 * RATIO.k * t + ph[3]));
                primitives.push(landscape ? mode(1, 2, jet, W, H) : mode(2, 1, jet, W, H));
                return primitives;
            };
        },
        // An annular current whose radius carries 3- and 5-fold waves drifting
        // in opposite senses, with two weak counter-eddies on the long-axis
        // flanks so the sides keep moving.
        'orbital-ring-current': rng => {
            const spin = sign(rng);
            const ph = [0, 1, 2, 3, 4, 5].map(() => rng() * TWO_PI);
            return (t, W, H) => {
                const landscape = W >= H;
                const cx = 0.04 * W * Math.sin(W0 * 0.41 * t + ph[0]);
                const cy = 0.04 * H * Math.sin(W0 * 0.57 * t + ph[1]);
                const waves = [
                    0.1 + 0.05 * Math.sin(W0 * RATIO.e * t + ph[2]), ph[3] + spin * W0 * RATIO.golden * t,
                    0.05, ph[4] - spin * W0 * 1.3 * t,
                ];
                const flank = 0.36 * (landscape ? W : H);
                const eddy = -spin * 0.45 * (0.7 + 0.3 * Math.sin(W0 * RATIO.p * t + ph[5]));
                return [
                    ring(cx, cy, 0.28, 0.09, spin, waves),
                    landscape ? gauss(flank, 0, 0.14, eddy) : gauss(0, flank, 0.14, eddy),
                    landscape ? gauss(-flank, 0, 0.14, eddy * 0.85) : gauss(0, -flank, 0.14, eddy * 0.85),
                ];
            };
        },
        // A time-dependent double gyre: the separatrix swings and fluid
        // trades between the two lobes in a figure eight.
        'gentle-figure-8-drift': rng => {
            const spin = sign(rng);
            const ph = [0, 1, 2].map(() => rng() * TWO_PI);
            return (t, W, H) => {
                const e = 0.25 + 0.1 * Math.sin(W0 * RATIO.e * t + ph[0]);
                const swing = Math.sin(W0 * 1.35 * t + 0.4 * Math.sin(W0 * RATIO.p * t + ph[1]));
                const speed = spin * (1 + 0.2 * Math.sin(W0 * RATIO.k * t + ph[2]));
                return [gyre(e * swing, H > W, speed, W, H)];
            };
        },
        // Five cell modes of different scales, each breathing at its own
        // rate, so cells drift, merge and split.
        'soft-multi-node-drift': rng => {
            const set = nodeSet(rng, [[1, -1, 0.7, RATIO.golden], [1, 0, 0.8, RATIO.k],
                [2, 1, 0.6, 1.0], [2, 0, 0.6, 1.272], [3, -1, 0.4, 0.927]]);
            return (t, W, H) => nodePrimitives(set, t, W, H, 1);
        },
    };

    // Blank Start after its first stroke at (sx, sy) heading (ux, uy), in
    // physical coordinates: a vortex placed so its flow at the spark runs
    // along the stroke, drifting gently, and a mirrored partner that grows
    // over the first half minute.
    function sparkBuilder (rng, sx, sy, ux, uy, W, H, t0) {
        const turn = sign(rng);
        const size = 0.22;
        const offset = size / Math.SQRT2;   // the lobe's fastest radius
        // A positive lobe turns counter-clockwise (velocity = (dpsi/dy,
        // -dpsi/dx)), so for turn = 1 its centre sits on the stroke's left.
        const limX = Math.max(0, W / 2 - 0.3);
        const limY = Math.max(0, H / 2 - 0.3);
        const cx0 = Math.min(limX, Math.max(-limX, sx - turn * offset * uy));
        const cy0 = Math.min(limY, Math.max(-limY, sy + turn * offset * ux));
        const ph = [rng() * TWO_PI, rng() * TWO_PI, rng() * TWO_PI];
        return t => {
            const age = t - t0;
            const cx = cx0 + 0.08 * (Math.sin(W0 * 0.53 * age + ph[0]) - Math.sin(ph[0]));
            const cy = cy0 + 0.08 * (Math.sin(W0 * 0.71 * age + ph[1]) - Math.sin(ph[1]));
            const partner = 0.55 * smoothstep(0, 30, age) * (1 + 0.2 * Math.sin(W0 * RATIO.golden * age + ph[2]));
            return [
                gauss(cx, cy, size, turn),
                gauss(-cx * 0.9, -cy * 0.9, 0.18, -turn * partner),
            ];
        };
    }

    // The host value of one property, or undefined if it cannot be used.
    function normalizeSetting (name, raw) {
        if (name === 'flow_vitality') {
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
        let W = 1.6;        // physical width and height, shorter axis = 1
        let H = 1;
        let rng;            // field, preset and rotation choices
        let dropRng;        // drop placement, size and colour
        let seed;
        let fieldTime;      // the Driving Field's clock, sped up by vitality
        let simTime;
        let flow;           // { preset, primitives(t, W, H) } now driving, or null
        let incoming;       // the flow a rotation is fading in, or null
        let fade;           // seconds into that crossfade
        let sinceRotation;  // seconds the current Random Cycle preset has run
        let background;     // shared cell modes under every flow
        let dormant;        // Blank Start before its first stroke
        let wake;           // seconds since Blank Start woke, or Infinity
        let pending;        // pointer splats waiting for the next step
        let clearNext;      // true until the first step after a (re)start
        let drops;          // drops still fading in
        let dropClock;      // drop-rate time since the last drop
        let dropNext;       // drop-rate time until the next one
        let recent;         // the last few drop centres, kept apart from new ones
        let hueBase;
        let turbulence;     // the Turbulence forcing processes, or null
        let lightning;      // independent automatic and click streams, or null
        let lastPointer = null;
        let hostFps = null;      // the host's global frame-rate cap, or null
        let lastTickMs = null;   // timestamp of the last tick()-stepped frame
        let nextTickDue = null;  // when the next capped frame is due, phase-preserved
        let hostPaused = false;       // setPaused from the host
        let documentHidden = false;   // document.hidden
        let contextLost = false;      // the WebGL context is lost

        function newFlow (preset) {
            return { preset, primitives: PRESET_BUILDERS[preset](rng) };
        }

        function restart () {
            seed = settings.initial_seed || String(Math.floor(entropy() * 4294967296));
            rng = seededRandom(hashSeed(seed));
            dropRng = seededRandom(hashSeed(seed) ^ 0x9E3779B9);
            fieldTime = 0;
            simTime = 0;
            pending = [];
            clearNext = true;
            wake = Infinity;
            incoming = null;
            fade = 0;
            sinceRotation = 0;
            drops = [];
            dropClock = 0;
            dropNext = 0.5 + dropRng();
            recent = [];
            hueBase = rng();
            background = nodeSet(rng, [[1, 1, 0.8, RATIO.sqrt3], [2, 0, 0.6, RATIO.e], [1, 0, 0.7, RATIO.p]]);
            turbulence = null;
            lightning = null;
            dormant = settings.flow_pattern === 'blank-start';
            if (dormant) {
                flow = null;
                return;
            }
            if (settings.flow_pattern === TURBULENCE_ID || settings.flow_pattern === LIGHTNING_ID) {
                // Its own generator, so the other patterns' draws are untouched.
                turbulence = newTurbulence(seededRandom(hashSeed(seed) ^ 0x85EBCA6B));
                if (settings.flow_pattern === LIGHTNING_ID) {
                    const auto = seededRandom(hashSeed(seed) ^ 0xC2B2AE35);
                    const click = seededRandom(hashSeed(seed) ^ 0x27D4EB2F);
                    lightning = { auto, click, remainder: 0, clock: 0, next: 1 + 2 * auto(), clicks: [] };
                }
                flow = { preset: settings.flow_pattern, primitives: null };
                return;
            }
            let preset = settings.flow_pattern;
            if (preset === 'random-cycle')
                preset = PRESETS[Math.floor(rng() * PRESETS.length)];
            flow = newFlow(preset);
        }

        function ignite (x, y, dx, dy) {
            dormant = false;
            wake = 0;
            let ux = dx * W;
            let uy = dy * H;
            const length = Math.hypot(ux, uy) || 1;
            ux /= length;
            uy /= length;
            flow = { preset: null, primitives: sparkBuilder(rng, (x - 0.5) * W, (y - 0.5) * H, ux, uy, W, H, fieldTime) };
        }

        // ---- Turbulence forcing ----

        // Each mode's amplitude is a unit complex OU process (each part of
        // variance 1/2, stationary from the start), held at knots n and n + 1
        // of the knot grid.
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

        // Advances the processes to fieldTime and returns the forcing modes,
        // { kx, ky, ar, ai } in cycles per shorter-axis unit, at RMS forcing
        // TURBULENCE.force x energy (none at energy 0).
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
            // A mode's force is 2 pi |k| |a|, so this per-mode psi scale gives
            // the sum of the modes the RMS forcing TURBULENCE.force.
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

        // Random midpoint displacement. Offset perpendicular to each segment
        // in physical units, recursively adding finer kinks. A fixed depth
        // bounds work and keeps the number of random draws independent of size.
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
            // Aim across the canvas from the origin, including corner clicks.
            const start = origin || [0.08 + 0.84 * random(), 0.08 + 0.84 * random()];
            // Cross at least one axis. Let the other vary freely to avoid
            // concentrating the strikes along the two diagonals.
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

        // Absolute deadlines in integrated vitality time. Keep the fractional
        // overshoot and draw only at events, never per rendered frame.
        function discharges (dt, e) {
            const state = lightning;
            const strikes = state.clicks.map(origin => strike(state.click, origin));
            state.clicks.length = 0;
            state.clock += dt * e;
            if (state.clock >= state.next) {
                strikes.push(strike(state.auto));
                state.next += 4 + 5 * state.auto();  // 4..9 s at default vitality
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
                peak: DROPS.peak * (turbulence ? TURBULENCE.dye : 1) * (0.75 + 0.5 * dropRng()),
                hue: fold(hueBase + 0.45 * (dropRng() - 0.5)),
                age: 0,
            });
        }

        // Starts drops at `rate` per second and adds each ramping drop's dye
        // for this step: peak * (S(age + dt) - S(age)), S = smoothstep over the ramp.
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

        // The pointer's splat radius (upstream units) as a shorter-axis sigma,
        // giving exactly the point-emitter era's stroke size at any aspect.
        // solver.js's splat() turns sigma back into the upstream shader
        // metric: change both together.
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
            if (dormant) ignite(x, y, dx, dy);
        }

        // Field energy and tempo as multiples of their default-vitality values.
        function energy () {
            return settings.flow_vitality / DEFAULT_VITALITY;
        }

        function tempo () {
            return 0.4 + 0.6 * energy();
        }

        // Random Cycle: after the interval, fade in another preset drawn from the seed.
        function rotate (dt) {
            if (settings.flow_pattern !== 'random-cycle' || !flow) return;
            if (incoming) {
                fade += dt;
                if (fade >= FADE_SECONDS) {
                    flow = incoming;
                    incoming = null;
                    sinceRotation = 0;
                }
                return;
            }
            sinceRotation += dt;
            if (sinceRotation < ROTATE_SECONDS[settings.auto_rotate]) return;
            const others = PRESETS.filter(id => id !== flow.preset);
            incoming = newFlow(others[Math.floor(rng() * others.length)]);
            fade = 0;
        }

        function drivingPrimitives (weight) {
            const gainOf = f => (f.preset ? FIELD.gains[f.preset] : 1);
            const blend = incoming ? smoothstep(0, FADE_SECONDS, fade) : 0;
            let primitives = [];
            if (blend < 1)
                primitives = primitives.concat(scaled(flow.primitives(fieldTime, W, H), (1 - blend) * gainOf(flow)));
            if (blend > 0)
                primitives = primitives.concat(scaled(incoming.primitives(fieldTime, W, H), blend * gainOf(incoming)));
            primitives = primitives.concat(nodePrimitives(background, fieldTime, W, H, FIELD.background));
            return scaled(primitives.slice(0, FIELD.maxPrimitives), weight * FIELD.strength);
        }

        function step (dt) {
            if (effectivePaused())
                return { clear: false, field: { margin: FIELD.margin, primitives: [] }, splats: [] };
            dt = Math.min(MAX_STEP, Math.max(0, Number(dt) || 0));
            const splats = pending;
            pending = [];
            const clear = clearNext;
            clearNext = false;
            // Startup drops wait for the first step, so they are placed for
            // the aspect the page has set by then.
            if (clear && flow && settings.flow_vitality > 0)
                for (let i = 0; i < DROPS.startup; i++) spawnDrop();

            simTime += dt;
            fieldTime += dt * tempo();
            hueBase = fold(hueBase + dt * 0.004);
            if (wake !== Infinity) wake += dt;
            rotate(dt);
            const awake = smoothstep(0, WAKE_SECONDS, wake);
            const e = energy();
            if (turbulence) {
                const modes = turbulenceModes(e);
                replenish(splats, dt, e > 0 ? DROPS.rate * smoothstep(0, 0.25, e) : 0);
                const frame = { clear, field: { margin: TURBULENCE.margin, primitives: [], regime: TURBULENCE_ID, modes }, splats };
                if (lightning) frame.strikes = discharges(dt, e);
                return frame;
            }
            let primitives = [];
            if (flow && awake > 0 && e > 0) {
                primitives = drivingPrimitives(e * awake);
                // Full drop rate from vitality ~11 up: vitality sets energy, not brightness.
                replenish(splats, dt, DROPS.rate * awake * smoothstep(0, 0.25, e));
            } else {
                replenish(splats, dt, 0);   // let drops already fading in finish
            }
            return { clear, field: { margin: FIELD.margin, primitives }, splats };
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
            }
            if (reset) restart();
            return { reset };
        }

        // The combined pause state: any active source pauses. Entering a
        // pause drops queued pointer splats and the last pointer sample, so
        // no stale drag carries over; leaving the last source resets the
        // pacing gate, so resuming steps with dt 0 and no clock jump.
        // Visible Flow Vitality 0 is none of these sources and never pauses.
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

        // Recovery from a lost context: the page rebuilds its GPU pipelines
        // and calls this. Settings, seed, preset and the evolution clocks
        // are preserved; only the next stepped frame is asked to clear the
        // (freshly rebuilt) GPU fields once, and the pacing gate resets so
        // that frame steps with dt 0. An unawakened Blank Start stays
        // dormant through it. Without a preceding loss this is a no-op.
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
            // An uncapped callback may have accumulated only a fraction of
            // a Lightning step. Anchor the new cap to the last solver step.
            const anchor = lightning ? lastTickMs - 1000 * lightning.remainder : lastTickMs;
            nextTickDue = fps ? anchor + 1000 / fps : null;
        }

        // Turbulent advection amplifies even tiny frame-time differences.
        // For Lightning keep the entire simulation on one grid, independent
        // of display cadence and power caps. Only render the last state.
        function timedStep (elapsed, interval = 0) {
            if (!lightning) {
                const dt = Math.min(TICK_MAX_DT, elapsed);
                return Object.assign(step(dt), { dt });
            }
            if (clearNext || elapsed === 0) return Object.assign(step(0), { dt: 0 });
            // Intentional host pacing is not a stall. Allow an interval plus
            // scheduling slack, bounding catch-up even for tiny fractional caps.
            const limit = Math.min(1, interval / 1000) + MAX_STEP;
            lightning.remainder += Math.min(limit, elapsed);
            let first = null;
            // Mirror the pacing gate's 2 ms tolerance so small vsync jitter
            // does not alternate a missed frame with a double step.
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

        // tick(nowMs) -> { clear, field, splats, dt } stepping, or null when
        // the frame is not due yet. The due time advances by one interval
        // from its previous slot (phase preserved) and a frame is due from
        // a small tolerance before its slot, so a vsync callback jittered a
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
                preset: flow ? flow.preset : null,
                nextPreset: incoming ? incoming.preset : null,
                dormant,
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

    return { createController, PROPERTY_OPTIONS, PRESETS, DEFAULTS, POWER_PROFILES };
});

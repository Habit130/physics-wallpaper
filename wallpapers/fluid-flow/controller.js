/*
 * Fluid Flow: Simulation State Controller.
 *
 * Pure JavaScript with no WebGL or DOM, so it runs unchanged in the page and in
 * Node's built-in test runner. It owns everything that decides what happens to
 * the fluid; the GPU solver only carries out the splats it returns.
 *
 * Interface (createController({ entropy }), entropy defaulting to Math.random
 * and used only to draw a fresh seed when initial_seed is empty):
 *   applyUserProperties(properties) -> { reset }
 *       Takes Wallpaper Engine's payload ({ name: { value } }, full or partial).
 *       Changing initial_seed or flow_pattern restarts the evolution; every
 *       other setting changes in place. Bad values are clamped or ignored.
 *   pointer({ x, y, down }) or pointer(null)
 *       One pointer sample in texture coordinates (0..1, y up) with the
 *       primary button state, or null when the pointer leaves. The move since
 *       the last sample stirs the fluid as mouse_mode allows, at the next step;
 *       in Blank Start the first such stroke ignites the autonomous flow.
 *   step(dt) -> { clear, splats }
 *       Advances simulated time by dt seconds (at most 0.1). clear is true on
 *       the first step after a (re)start. Each splat is { source: 'auto' |
 *       'pointer', x, y, dx, dy, dye, hue, radius }: a velocity impulse
 *       (dx, dy), an amount of dye and its gradient coordinate hue (0..1),
 *       centred at (x, y).
 *   getState() -> { settings, seed, preset, nextPreset, dormant }
 *       preset is the cyclic preset now running (null in Blank Start) and
 *       nextPreset the one a Random Cycle rotation is fading in, if any.
 *
 * Every pseudo-random choice comes from a generator seeded by initial_seed (or
 * by a fresh seed when it is empty) and is drawn only at a restart, a preset
 * rotation or the Blank Start ignition, so a seed replays the same evolution.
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

    const PROPERTY_OPTIONS = {
        visual_mode: ['silk-dye'],
        color_palette: ['rose-dusk', 'aurora', 'abyssal', 'amber-ember', 'moonlit-silver'],
        flow_pattern: ['random-cycle', 'blank-start'].concat(PRESETS),
        auto_rotate: ['off', '10m', '30m'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
    };

    const DEFAULTS = {
        visual_mode: 'silk-dye',
        color_palette: 'rose-dusk',
        flow_pattern: 'random-cycle',
        initial_seed: '',
        flow_vitality: 45,
        auto_rotate: '10m',
        mouse_mode: 'hover-drag',
    };

    // Settings whose change restarts the evolution; every other one applies in place.
    const RESTARTING = ['initial_seed', 'flow_pattern'];

    // Tuning of the autonomous flow at the default vitality (45). Velocities are
    // in the solver's units (simulation texels per second), dye in density units.
    const TUNING = {
        orbitSeconds: 40,        // one trip round a preset's path
        force: 260,              // velocity added per second by a full-strength emitter
        dye: 2.4,                // dye added per second by a full-strength emitter
        radius: 0.32,            // emitter splat radius (upstream SPLAT_RADIUS units)
        burstForce: 520,         // velocity of each startup burst splat
        burstDye: 1.1,
        burstRadius: 0.45,
    };
    // Pointer impulses: velocity per unit of pointer travel (texture coordinates),
    // dye per unit of travel (capped per sample) and splat radius.
    const POINTER = {
        hover: { force: 2600, dye: 2.5, maxDye: 0.06, radius: 0.2 },
        drag: { force: 6500, dye: 7, maxDye: 0.25, radius: 0.28 },
        maxJump: 0.15,           // a longer hop (pointer re-entering) is not a stroke
        maxQueued: 8,
    };
    const WAKE_SECONDS = 8;      // Blank Start ramps up to full forcing over this time
    const FADE_SECONDS = 45;     // a Random Cycle rotation crossfades over this time
    const ROTATE_SECONDS = { off: Infinity, '10m': 600, '30m': 1800 };
    const DEFAULT_VITALITY = DEFAULTS.flow_vitality;
    const MAX_STEP = 0.1;        // longest step taken at once, in seconds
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

    // An emitter follows a closed Lissajous path
    //   x = cx + ax sin(fx phase + px),  y = cy + ay sin(fy phase + py)
    // and pushes the fluid along its direction of travel, turned by `turn`
    // radians plus a slow wobble. fx and fy are whole numbers, so every path
    // closes and the flow keeps circulating rather than wandering off.
    function emitter (rng, spec) {
        return {
            cx: spec.cx, cy: spec.cy, ax: spec.ax, ay: spec.ay,
            fx: spec.fx, fy: spec.fy, px: spec.px, py: spec.py,
            turn: spec.turn || 0,
            wobble: spec.wobble === undefined ? 0.25 : spec.wobble,
            wobbleRate: 0.5 + rng(),
            wobblePhase: rng() * TWO_PI,
            hue: spec.hue,
            hueRate: 0.2 + 0.3 * rng(),
            huePhase: rng() * TWO_PI,
            strength: spec.strength === undefined ? 1 : spec.strength,
            radius: TUNING.radius * (spec.size || 1),
        };
    }

    function emitterAt (e, phase) {
        const ox = e.fx * phase + e.px;
        const oy = e.fy * phase + e.py;
        const tx = e.ax * e.fx * Math.cos(ox);
        const ty = e.ay * e.fy * Math.cos(oy);
        const length = Math.hypot(tx, ty) || 1;
        const angle = e.turn + e.wobble * Math.sin(e.wobbleRate * phase + e.wobblePhase);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const ux = tx / length;
        const uy = ty / length;
        return {
            x: clamp01(e.cx + e.ax * Math.sin(ox)),
            y: clamp01(e.cy + e.ay * Math.sin(oy)),
            ux: ux * c - uy * s,
            uy: ux * s + uy * c,
            hue: fold(e.hue + 0.14 * Math.sin(e.hueRate * phase + e.huePhase)),
        };
    }

    // An orbit round (cx, cy): spin 1 runs counter-clockwise, -1 clockwise.
    function orbit (rng, cx, cy, rx, ry, start, spin, extra) {
        return emitter(rng, Object.assign({
            cx, cy, ax: rx, ay: ry, fx: spin, fy: spin, px: start + Math.PI / 2, py: start,
        }, extra));
    }

    const sign = rng => (rng() < 0.5 ? -1 : 1);

    // Each builder lays out a preset's emitters, varied by the seeded generator.
    const PRESET_BUILDERS = {
        // Two emitters on opposite sides of one orbit, each curling inward, so
        // two vortices chase each other round the centre.
        'twin-vortex-orbit': rng => {
            const spin = sign(rng);
            const start = rng() * TWO_PI;
            const hue = rng();
            const r = 0.2 + 0.05 * rng();
            return [0, 1].map(i => orbit(rng, 0.5, 0.5, r * 1.25, r, start + i * Math.PI, spin,
                { turn: spin * 0.9, hue: fold(hue + i * 0.45) }));
        },
        // Two rows sweeping side to side, pushing along their sweep and curling
        // in opposite senses, shedding alternate vortices like a wake.
        'counter-rotating-vortex-street': rng => {
            const start = rng() * TWO_PI;
            const hue = rng();
            const gap = 0.1 + 0.05 * rng();
            return [1, -1].map((side, i) => emitter(rng, {
                cx: 0.5, cy: 0.5 + side * gap, ax: 0.3, ay: 0.04,
                fx: 1, fy: 3, px: start + i * 0.6, py: rng() * TWO_PI,
                turn: side * 1.1, hue: fold(hue + i * 0.35), strength: 0.9,
            }));
        },
        // Three emitters spaced round a ring, all pushing along it: a slow
        // circular current with eddies shed at its edges.
        'orbital-ring-current': rng => {
            const spin = sign(rng);
            const start = rng() * TWO_PI;
            const hue = rng();
            const r = 0.24 + 0.04 * rng();
            return [0, 1, 2].map(i => orbit(rng, 0.5, 0.5, r * 1.3, r, start + i * TWO_PI / 3, spin,
                { turn: spin * 0.15, hue: fold(hue + i * 0.3), strength: 0.75 }));
        },
        // One leading emitter tracing a figure eight, with a fainter partner
        // half a lap behind.
        'gentle-figure-8-drift': rng => {
            const start = rng() * TWO_PI;
            const hue = rng();
            const flip = sign(rng);
            return [0, 1].map(i => emitter(rng, {
                cx: 0.5, cy: 0.5, ax: 0.32, ay: 0.2 * flip, fx: 1, fy: 2,
                px: start + i * Math.PI, py: 2 * (start + i * Math.PI),
                hue: fold(hue + i * 0.4), strength: i === 0 ? 1 : 0.6,
            }));
        },
        // Four nodes, each drifting on its own small loop and pushing in a
        // slowly turning direction, so neighbouring eddies meet and merge.
        'soft-multi-node-drift': rng => {
            const hue = rng();
            const nodes = [[0.3, 0.33], [0.7, 0.33], [0.3, 0.67], [0.7, 0.67]];
            return nodes.map(([cx, cy], i) => emitter(rng, {
                cx: cx + 0.04 * (rng() - 0.5), cy: cy + 0.04 * (rng() - 0.5),
                ax: 0.07 + 0.04 * rng(), ay: 0.05 + 0.03 * rng(),
                fx: 1 + Math.floor(rng() * 2), fy: 1 + Math.floor(rng() * 2),
                px: rng() * TWO_PI, py: rng() * TWO_PI,
                turn: sign(rng) * (0.6 + 0.6 * rng()), wobble: 0.6,
                hue: fold(hue + i * 0.25), strength: 0.6, size: 0.9,
            }));
        },
    };

    // Blank Start's flow after ignition: an orbit that passes through the spark
    // (x, y) heading along its stroke (dx, dy) at the current phase, and a
    // fainter partner on the far side of the orbit.
    function sparkEmitters (rng, phase, x, y, dx, dy) {
        const spin = sign(rng);
        const length = Math.hypot(dx, dy) || 1;
        const theta = Math.atan2(-spin * dx / length, spin * dy / length);
        const rx = 0.2;
        const ry = 0.16;
        const cx = Math.min(1 - rx - 0.04, Math.max(rx + 0.04, x - rx * Math.cos(theta)));
        const cy = Math.min(1 - ry - 0.04, Math.max(ry + 0.04, y - ry * Math.sin(theta)));
        const start = theta - spin * phase;
        const hue = rng();
        return [
            orbit(rng, cx, cy, rx, ry, start, spin, { hue, wobble: 0.2 }),
            orbit(rng, cx, cy, rx, ry, start + Math.PI, spin,
                { turn: spin * 0.6, hue: fold(hue + 0.4), strength: 0.55 }),
        ];
    }

    // The startup burst: a few splats near the preset's paths, in random directions.
    function burst (rng, emitters) {
        const count = 3 + Math.floor(rng() * 3);
        const splats = [];
        for (let i = 0; i < count; i++) {
            const e = emitters[Math.floor(rng() * emitters.length)];
            const at = emitterAt(e, rng() * TWO_PI);
            const angle = rng() * TWO_PI;
            const force = TUNING.burstForce * (0.5 + 0.5 * rng());
            splats.push({
                source: 'auto',
                x: clamp01(at.x + 0.08 * (rng() - 0.5)),
                y: clamp01(at.y + 0.08 * (rng() - 0.5)),
                dx: Math.cos(angle) * force,
                dy: Math.sin(angle) * force,
                dye: TUNING.burstDye * (0.6 + 0.4 * rng()),
                hue: rng(),
                radius: TUNING.burstRadius,
            });
        }
        return splats;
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
        let rng;
        let seed;
        let phase;          // shared path phase, in radians
        let flow;           // { preset, emitters } now driving the fluid, or null
        let incoming;       // the flow a rotation is fading in, or null
        let fade;           // seconds into that crossfade
        let sinceRotation;  // seconds the current Random Cycle preset has run
        let dormant;        // Blank Start before its first stroke
        let wake;           // seconds since Blank Start ignited, or Infinity
        let pending;        // splats waiting for the next step
        let clearNext;
        let lastPointer = null;

        function restart () {
            seed = settings.initial_seed || String(Math.floor(entropy() * 4294967296));
            rng = seededRandom(hashSeed(seed));
            phase = 0;
            pending = [];
            clearNext = true;
            wake = Infinity;
            incoming = null;
            fade = 0;
            sinceRotation = 0;
            dormant = settings.flow_pattern === 'blank-start';
            if (dormant) {
                flow = null;
                return;
            }
            let preset = settings.flow_pattern;
            if (preset === 'random-cycle')
                preset = PRESETS[Math.floor(rng() * PRESETS.length)];
            const emitters = PRESET_BUILDERS[preset](rng);
            flow = { preset, emitters };
            const startBurst = burst(rng, emitters);
            if (settings.flow_vitality > 0) pending = startBurst;
        }

        function ignite (x, y, dx, dy) {
            dormant = false;
            wake = 0;
            flow = { preset: null, emitters: sparkEmitters(rng, phase, x, y, dx, dy) };
        }

        function pointer (sample) {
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

            const mode = settings.mouse_mode;
            const dragging = !!sample.down;
            if (mode === 'off' || (!dragging && mode !== 'hover-drag')) return;
            const kind = dragging ? POINTER.drag : POINTER.hover;
            pending.push({
                source: 'pointer',
                x, y,
                dx: dx * kind.force,
                dy: dy * kind.force,
                dye: Math.min(kind.maxDye, travel * kind.dye),
                hue: fold(phase / TWO_PI * 0.37),
                radius: kind.radius,
            });
            if (pending.length > POINTER.maxQueued)
                pending.splice(0, pending.length - POINTER.maxQueued);
            if (dormant) ignite(x, y, dx, dy);
        }

        // Forcing energy and tempo as multiples of their default-vitality values.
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
            const preset = others[Math.floor(rng() * others.length)];
            incoming = { preset, emitters: PRESET_BUILDERS[preset](rng) };
            fade = 0;
        }

        // Forcing grows with vitality, dye more slowly, so higher vitality reads
        // as livelier motion rather than a brighter, fuller screen.
        function emit (splats, emitters, weight, dt) {
            const force = TUNING.force * energy() * weight * dt;
            const dye = TUNING.dye * Math.sqrt(energy()) * weight * dt;
            for (const e of emitters) {
                const at = emitterAt(e, phase);
                splats.push({
                    source: 'auto',
                    x: at.x,
                    y: at.y,
                    dx: at.ux * force * e.strength,
                    dy: at.uy * force * e.strength,
                    dye: dye * e.strength,
                    hue: at.hue,
                    radius: e.radius,
                });
            }
        }

        function step (dt) {
            dt = Math.min(MAX_STEP, Math.max(0, Number(dt) || 0));
            const splats = pending;
            pending = [];
            const clear = clearNext;
            clearNext = false;

            phase += TWO_PI / TUNING.orbitSeconds * tempo() * dt;
            if (wake !== Infinity) wake += dt;
            rotate(dt);
            const weight = smoothstep(0, WAKE_SECONDS, wake);
            if (flow && weight > 0 && energy() > 0) {
                const blend = incoming ? smoothstep(0, FADE_SECONDS, fade) : 0;
                if (blend < 1) emit(splats, flow.emitters, weight * (1 - blend), dt);
                if (blend > 0) emit(splats, incoming.emitters, weight * blend, dt);
            }
            return { clear, splats };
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
            }
            if (reset) restart();
            return { reset };
        }

        function getState () {
            return {
                settings: Object.assign({}, settings),
                seed,
                preset: flow ? flow.preset : null,
                nextPreset: incoming ? incoming.preset : null,
                dormant,
            };
        }

        restart();
        return { applyUserProperties, pointer, step, getState };
    }

    return { createController, PROPERTY_OPTIONS, PRESETS, DEFAULTS };
});

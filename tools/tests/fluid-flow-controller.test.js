'use strict';

// Behaviour of the Fluid Flow Simulation State Controller, through its public
// interface only: step(dt) -> { clear, field, splats }, pointer, setAspect,
// applyUserProperties and getState.
// Run: node --test tools/tests/fluid-flow-controller.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-flow');
const { createController, PROPERTY_OPTIONS } = require(path.join(PACKAGE, 'controller.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'project.json'), 'utf8'));
const MANIFEST_PROPERTIES = manifest.general.properties;

// ---- the Driving Field descriptor, evaluated as solver.js's force pass does ----
//
// A reading of the descriptor contract documented in controller.js, mirroring
// the GLSL line for line: psi in physical coordinates (shorter axis 1, origin
// at the centre), Dirichlet cell modes and the gyre windowed by
// sin(pi X) sin(pi Y), the sum multiplied by the quintic four-edge envelope,
// and the forcing (texels/s^2) = (d psi/dy, -d psi/dx) by central differences.

const PI = Math.PI;

function dimsOf (aspect) {
    return aspect >= 1 ? [aspect, 1] : [1, 1 / aspect];
}

function edge (d, margin) {
    const t = Math.min(1, Math.max(0, d / margin));
    return t * t * t * (t * (t * 6 - 15) + 10);
}

function psiAt (field, u, v, dims) {
    const px = (u - 0.5) * dims[0];
    const py = (v - 0.5) * dims[1];
    const win = Math.sin(PI * u) * Math.sin(PI * v);
    let total = 0;
    for (const p of field.primitives) {
        let value;
        if (p.kind === 'gauss') {
            value = Math.exp(-((px - p.x) ** 2 + (py - p.y) ** 2) / (p.size * p.size));
        } else if (p.kind === 'mode') {
            value = Math.sin(p.m * PI * u) * Math.sin(p.n * PI * v) * win;
        } else if (p.kind === 'ring') {
            const dx = px - p.x;
            const dy = py - p.y;
            const r = Math.hypot(dx, dy);
            const angle = r > 1e-4 ? Math.atan2(dy, dx) : 0;
            const [a3, p3, a5, p5] = p.waves;
            const radius = p.radius * (1 + a3 * Math.sin(3 * angle + p3) + a5 * Math.sin(5 * angle + p5));
            value = p.width * (Math.tanh((r - radius) / p.width) - 1);
        } else if (p.kind === 'gyre') {
            const X = p.vertical ? v : u;
            const Y = p.vertical ? u : v;
            const x2 = 2 * X;
            const f = p.e * x2 * x2 + (1 - 2 * p.e) * x2;
            value = Math.sin(PI * f) * Math.sin(PI * Y) * win;
        } else {
            throw new Error('unknown primitive kind ' + p.kind);
        }
        total += p.amplitude * value;
    }
    const wallX = Math.min(u, 1 - u) * dims[0];
    const wallY = Math.min(v, 1 - v) * dims[1];
    return total * edge(wallX, field.margin) * edge(wallY, field.margin);
}

// Forcing at texture coordinates (u, v), in texels per second squared.
function forcing (field, u, v, aspect = 1.6) {
    const dims = dimsOf(aspect);
    const eps = 1 / 256;
    const du = eps / dims[0];
    const dv = eps / dims[1];
    const dpdx = (psiAt(field, u + du, v, dims) - psiAt(field, u - du, v, dims)) / (2 * eps);
    const dpdy = (psiAt(field, u, v + dv, dims) - psiAt(field, u, v - dv, dims)) / (2 * eps);
    return [dpdy, -dpdx];
}

// The forcing sampled on an interior grid, flattened [fx0, fy0, fx1, fy1, ...].
function sampleGrid (field, aspect = 1.6, n = 12) {
    const out = [];
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++)
            out.push(...forcing(field, (i + 0.5) / n, (j + 0.5) / n, aspect));
    return out;
}

const norm = values => Math.sqrt(values.reduce((sum, x) => sum + x * x, 0));
const meanSpeed = (field, aspect) => norm(sampleGrid(field, aspect)) / 12;

function correlation (a, b) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot / ((norm(a) * norm(b)) || 1);
}

// ---- manifest parity and applyUserProperties ----

test('every manifest default is the controller default', () => {
    const settings = createController().getState().settings;
    for (const [name, property] of Object.entries(MANIFEST_PROPERTIES))
        assert.deepEqual(settings[name], property.value, name);
    assert.deepEqual(Object.keys(settings).sort(), Object.keys(MANIFEST_PROPERTIES).sort());
});

test('the manifest declares exactly the six Silk Dye controls, with no visual_mode', () => {
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES), [
        'color_palette', 'flow_pattern', 'initial_seed', 'flow_vitality', 'auto_rotate', 'mouse_mode',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].text), [
        'Color Palette', 'Startup / Flow Pattern', 'Initial Seed', 'Flow Vitality', 'Auto-Rotate Interval', 'Mouse Interaction',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].order), [0, 1, 2, 3, 4, 5]);
    assert.ok(!('visual_mode' in MANIFEST_PROPERTIES));
    assert.ok(!('visual_mode' in PROPERTY_OPTIONS));
    assert.ok(!('visual_mode' in createController().getState().settings));
});

test('every manifest combo offers exactly the values the controller accepts', () => {
    for (const [name, property] of Object.entries(MANIFEST_PROPERTIES)) {
        if (property.type !== 'combo') continue;
        assert.deepEqual(property.options.map(option => option.value), PROPERTY_OPTIONS[name], name);
    }
});

// Wallpaper Engine's payload shape: { name: { value } }.
function props (values) {
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }]));
}

const MANIFEST_DEFAULTS = Object.fromEntries(
    Object.entries(MANIFEST_PROPERTIES).map(([name, property]) => [name, property.value]));

test('the first full delivery of the defaults does not restart', () => {
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(props(MANIFEST_DEFAULTS)), { reset: false });
});

test('a partial delivery changes only the properties it names', () => {
    const controller = createController();
    controller.applyUserProperties(props({ color_palette: 'aurora' }));
    controller.applyUserProperties(props({ mouse_mode: 'drag-only' }));
    assert.deepEqual(controller.getState().settings,
        Object.assign({}, MANIFEST_DEFAULTS, { color_palette: 'aurora', mouse_mode: 'drag-only' }));
});

test('changing initial_seed or flow_pattern restarts the evolution', () => {
    for (const change of [{ initial_seed: 'dusk' }, { flow_pattern: 'blank-start' }]) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props(change)), { reset: true }, JSON.stringify(change));
    }
});

test('changing any other setting updates in place without a restart', () => {
    const changes = [
        ['color_palette', 'moonlit-silver'],
        ['flow_vitality', 80], ['auto_rotate', '30m'], ['mouse_mode', 'off'],
    ];
    for (const [name, value] of changes) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props({ [name]: value })), { reset: false }, name);
        assert.equal(controller.getState().settings[name], value, name);
    }
});

test('flow_vitality is clamped to 0..100 and rounded; non-numbers are ignored', () => {
    const cases = [[150, 100], [-3, 0], [45.6, 46], [12.4, 12], ['60', 60], ['abc', 60], [NaN, 60], [null, 60]];
    const controller = createController();
    for (const [input, expected] of cases) {
        controller.applyUserProperties(props({ flow_vitality: input }));
        assert.equal(controller.getState().settings.flow_vitality, expected, String(input));
    }
});

test('an unknown combo value or property is ignored', () => {
    const controller = createController();
    controller.applyUserProperties(props({
        color_palette: 'neon', flow_pattern: 'spiral', surprise: 1,
    }));
    assert.deepEqual(controller.getState().settings, MANIFEST_DEFAULTS);
});

test('a legacy visual_mode payload is silently ignored and never restarts or alters the settings', () => {
    for (const mode of ['particle-trails', 'liquid-ripples', 'silk-dye', 'neon-smoke', '', null, 3]) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props({ visual_mode: mode })), { reset: false }, String(mode));
        assert.deepEqual(controller.getState().settings, MANIFEST_DEFAULTS, String(mode));
    }
    // A legacy value arriving alongside a real change must not block it.
    const controller = createController();
    assert.deepEqual(
        controller.applyUserProperties(props({ visual_mode: 'particle-trails', color_palette: 'aurora' })),
        { reset: false });
    assert.equal(controller.getState().settings.color_palette, 'aurora');
    assert.ok(!('visual_mode' in controller.getState().settings));
});

test('initial_seed is read as trimmed text', () => {
    const controller = createController();
    controller.applyUserProperties(props({ initial_seed: '  dusk  ' }));
    assert.equal(controller.getState().settings.initial_seed, 'dusk');
    assert.deepEqual(controller.applyUserProperties(props({ initial_seed: 'dusk' })), { reset: false });
});

// ---- running the controller ----

const PRESETS = PROPERTY_OPTIONS.flow_pattern.filter(id => id !== 'random-cycle' && id !== 'blank-start');

// Steps a controller for `seconds` of simulated time and returns every frame.
function run (controller, seconds, dt = 1 / 60) {
    const frames = [];
    for (let i = 0, n = Math.round(seconds / dt); i < n; i++)
        frames.push(controller.step(dt));
    return frames;
}

function started (settings, options) {
    const controller = createController(options);
    controller.applyUserProperties(props(settings));
    return controller;
}

const autoSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source !== 'pointer'));
const pointerSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source === 'pointer'));
const active = field => field.primitives.length > 0 && meanSpeed(field) > 0;

test('each step returns { clear, field, splats } with a finite Driving Field descriptor', () => {
    const controller = started({ initial_seed: 'dusk' });
    for (const frame of run(controller, 3)) {
        assert.deepEqual(Object.keys(frame).sort(), ['clear', 'field', 'splats']);
        assert.ok(Array.isArray(frame.splats));
        assert.ok(frame.field.margin > 0 && frame.field.margin < 0.5);
        assert.ok(frame.field.primitives.length > 0 && frame.field.primitives.length <= 24);
        for (const p of frame.field.primitives) {
            for (const [key, value] of Object.entries(p)) {
                if (key === 'kind') assert.ok(['gauss', 'mode', 'ring', 'gyre'].includes(value));
                else if (key === 'waves') assert.ok(value.length === 4 && value.every(Number.isFinite));
                else if (key !== 'vertical') assert.ok(Number.isFinite(value), key);
            }
        }
    }
});

test('only the first step after a start clears the fluid', () => {
    const controller = started({ initial_seed: 'dusk' });
    const frames = run(controller, 2);
    assert.equal(frames[0].clear, true);
    assert.ok(frames.slice(1).every(frame => frame.clear === false));
    controller.applyUserProperties(props({ flow_pattern: 'orbital-ring-current' }));
    assert.equal(controller.step(1 / 60).clear, true);
});

test('autonomous splats never push the fluid: momentum comes only from the Driving Field', () => {
    for (const pattern of PRESETS.concat(['random-cycle'])) {
        const frames = run(started({ flow_pattern: pattern, initial_seed: 'dusk', flow_vitality: 100 }), 120, 0.05);
        const auto = autoSplats(frames);
        assert.ok(auto.length > 0, pattern + ' replenishes dye');
        assert.ok(auto.every(splat => splat.dx === 0 && splat.dy === 0), pattern);
        assert.ok(frames.every(frame => active(frame.field)), pattern + ' keeps the field on');
    }
});

test('the same seed replays the same Driving Field and dye drops', () => {
    const a = started({ initial_seed: 'dusk' });
    const b = started({ initial_seed: 'dusk' });
    assert.equal(a.getState().preset, b.getState().preset);
    assert.deepEqual(run(a, 30), run(b, 30));
});

test('different seeds give different evolutions', () => {
    const a = run(started({ initial_seed: 'dusk', flow_pattern: 'orbital-ring-current' }), 10);
    const b = run(started({ initial_seed: 'dawn', flow_pattern: 'orbital-ring-current' }), 10);
    assert.notDeepEqual(a.map(frame => frame.field), b.map(frame => frame.field));
    assert.notDeepEqual(autoSplats(a), autoSplats(b));
});

test('restarting with the same seed replays the evolution from the start', () => {
    const controller = started({ initial_seed: 'dusk' });
    const first = run(controller, 10);
    controller.applyUserProperties(props({ initial_seed: 'other' }));
    controller.applyUserProperties(props({ initial_seed: 'dusk' }));
    assert.deepEqual(run(controller, 10), first);
});

test('Random Cycle starts on each of the five presets across seeds', () => {
    const chosen = new Set();
    for (let i = 0; i < 60; i++)
        chosen.add(started({ initial_seed: 'seed-' + i }).getState().preset);
    assert.deepEqual([...chosen].sort(), [...PRESETS].sort());
});

test('an empty seed draws a fresh seed from the entropy source at every start', () => {
    const values = [0.11, 0.62, 0.93];
    const controller = createController({ entropy: () => values.shift() });
    const first = run(controller, 10);
    controller.applyUserProperties(props({ flow_pattern: 'orbital-ring-current' }));
    controller.applyUserProperties(props({ flow_pattern: 'random-cycle' }));
    const second = run(controller, 10);
    assert.notDeepEqual(second, first);
    assert.notEqual(controller.getState().seed, '');
});

test('two launches with an empty seed differ', () => {
    const a = run(createController(), 10);
    const b = run(createController(), 10);
    assert.notDeepEqual(a, b);
});

// The forcing pattern of one preset at simulated time `t`, same seed.
function snapshot (preset, t, seed = 'dusk', aspect = 1.6) {
    const controller = started({ flow_pattern: preset, initial_seed: seed });
    controller.setAspect(aspect);
    let frame = null;
    for (let i = 0, n = Math.round(t / 0.1); i < n; i++) frame = controller.step(0.1);
    return sampleGrid(frame.field, aspect);
}

test('the five presets drive distinct large-scale flow structures', () => {
    for (const seed of ['dusk', 'dawn']) {
        for (const t of [5, 60]) {
            const patterns = PRESETS.map(preset => snapshot(preset, t, seed));
            for (let i = 0; i < patterns.length; i++)
                for (let j = i + 1; j < patterns.length; j++)
                    assert.ok(Math.abs(correlation(patterns[i], patterns[j])) < 0.8,
                        `${PRESETS[i]} vs ${PRESETS[j]} (seed ${seed}, t ${t})`);
        }
    }
});

const relativeDistance = (a, b) => norm(a.map((x, i) => x - b[i])) / (Math.max(norm(a), norm(b)) || 1);

test('every preset keeps evolving and never settles into a loop', () => {
    for (const preset of PRESETS) {
        const controller = started({ flow_pattern: preset, initial_seed: 'dusk' });
        const samples = [];   // every 2.5 s over 15 minutes
        for (let i = 0; i < 360; i++) {
            const frames = run(controller, 2.5, 0.1);
            samples.push(sampleGrid(frames[frames.length - 1].field));
        }
        for (let i = 2; i < samples.length; i += 2)
            assert.ok(relativeDistance(samples[i], samples[i - 2]) > 0.01, preset + ' keeps changing');
        // A loop with any period from 20 s to 5 minutes would bring the field
        // back to itself at that lag; on average it stays far from it.
        for (let lag = 8; lag <= 120; lag++) {
            let sum = 0;
            for (let i = 0; i + lag < samples.length; i++) sum += relativeDistance(samples[i], samples[i + lag]);
            const mean = sum / (samples.length - lag);
            assert.ok(mean > 0.2, `${preset} repeats every ${lag * 2.5} s (mean distance ${mean.toFixed(3)})`);
        }
    }
});

test('every preset reaches the whole interior: no dead regions over two minutes', () => {
    // With the solver's velocity drag of 0.5/s, forcing of 2 texels/s^2 holds
    // a drift of 4 texels/s, twice the prototype's "still" line.
    for (const preset of PRESETS) {
        const controller = started({ flow_pattern: preset, initial_seed: 'dusk' });
        const n = 10;
        const peak = new Array(n * n).fill(0);
        for (let s = 0; s < 120; s += 2) {
            const frames = run(controller, 2, 0.1);
            const field = frames[frames.length - 1].field;
            // Interior points, clear of the boundary envelope.
            for (let j = 0; j < n; j++)
                for (let i = 0; i < n; i++) {
                    const u = 0.12 + 0.76 * (i + 0.5) / n;
                    const v = 0.17 + 0.66 * (j + 0.5) / n;
                    peak[j * n + i] = Math.max(peak[j * n + i], Math.hypot(...forcing(field, u, v)));
                }
        }
        assert.ok(Math.min(...peak) > 2, `${preset}: weakest point peaks at ${Math.min(...peak).toFixed(2)} texels/s^2`);
    }
});

test('the forcing calms smoothly toward every wall, with no wall jets', () => {
    for (const preset of PRESETS) {
        const controller = started({ flow_pattern: preset, initial_seed: 'dusk' });
        let interior = 0;   // peak forcing away from the walls so far
        let band = 0;       // peak forcing inside the envelope band so far
        for (let s = 0; s < 300; s += 10) {
            const field = run(controller, 10, 0.1).pop().field;
            for (let i = 1; i < 40; i++)
                for (let j = 1; j < 10; j++)
                    interior = Math.max(interior, Math.hypot(...forcing(field, 0.15 + 0.7 * i / 40, 0.2 + 0.6 * j / 10)));
            let wall = 0;
            for (let k = 0; k <= 40; k++) {
                const q = k / 40;
                for (const [u, v] of [[q, 0.004], [q, 0.996], [0.0025, q], [0.9975, q]])
                    wall = Math.max(wall, Math.hypot(...forcing(field, u, v)));
                // Inside the 0.12 envelope band (shorter axis = height at 16:10).
                for (const d of [0.02, 0.05, 0.08, 0.11])
                    for (const [u, v] of [[q, d], [q, 1 - d], [d / 1.6, q], [1 - d / 1.6, q]])
                        band = Math.max(band, Math.hypot(...forcing(field, u, v)));
            }
            assert.ok(wall < 0.01 * interior, `${preset} at the wall: ${wall.toFixed(3)} of ${interior.toFixed(1)}`);
        }
        assert.ok(band < interior, `${preset} wall band peaks at ${band.toFixed(1)}, interior at ${interior.toFixed(1)}`);
    }
});

test('Flow Vitality 0 stops the Driving Field and dye drops, while the pointer still stirs', () => {
    for (const pattern of PRESETS.concat(['random-cycle'])) {
        const frames = run(started({ flow_pattern: pattern, flow_vitality: 0, initial_seed: 'dusk' }), 60);
        assert.equal(autoSplats(frames).length, 0, pattern);
        assert.ok(frames.every(frame => frame.field.primitives.length === 0), pattern);
    }
    const blank = started({ flow_pattern: 'blank-start', flow_vitality: 0, initial_seed: 'dusk' });
    blank.pointer({ x: 0.4, y: 0.5 });
    blank.pointer({ x: 0.42, y: 0.5 });
    const frames = run(blank, 60);
    const pointer = pointerSplats(frames);
    assert.ok(pointer.length > 0 && pointer[0].dx > 0 && pointer[0].dye > 0);
    assert.equal(autoSplats(frames).length, 0);
    assert.ok(frames.every(frame => frame.field.primitives.length === 0));
});

test('lowering Flow Vitality to 0 mid-run stops the field at once and drops within half a second', () => {
    const controller = started({ flow_pattern: 'twin-vortex-orbit', initial_seed: 'dusk' });
    run(controller, 10);
    controller.applyUserProperties(props({ flow_vitality: 0 }));
    const frames = run(controller, 10);
    assert.ok(frames.every(frame => frame.field.primitives.length === 0));
    assert.equal(autoSplats(frames.slice(30)).length, 0);
    assert.ok(frames.every(frame => !frame.clear));
});

test('more Flow Vitality means a stronger, faster-evolving field without more dye', () => {
    const measure = vitality => {
        const controller = started({ flow_pattern: 'soft-multi-node-drift', flow_vitality: vitality, initial_seed: 'dusk' });
        const frames = run(controller, 120, 0.05);
        const fields = frames.filter((_, i) => i % 20 === 0).map(frame => frame.field);
        const energy = fields.reduce((sum, field) => sum + meanSpeed(field), 0) / fields.length;
        const grids = fields.map(field => sampleGrid(field));
        let change = 0;
        for (let i = 1; i < grids.length; i++) change += 1 - correlation(grids[i], grids[i - 1]);
        const dye = autoSplats(frames).reduce((sum, splat) => sum + splat.dye, 0);
        return { energy, change, dye };
    };
    const low = measure(20);
    const mid = measure(45);
    const high = measure(90);
    assert.ok(low.energy < mid.energy && mid.energy < high.energy, 'energy');
    assert.ok(low.change < mid.change && mid.change < high.change, 'tempo');
    assert.ok(high.dye < 1.2 * mid.dye, 'dye does not wash out the screen');
});

// ---- Dye Replenishment ----

// Groups drop splats into drops by centre, in order of first appearance.
function dropsOf (frames, dt) {
    const drops = new Map();
    frames.forEach((frame, index) => {
        for (const splat of frame.splats) {
            if (splat.source !== 'drop') continue;
            const key = splat.x + ',' + splat.y;
            if (!drops.has(key)) drops.set(key, { x: splat.x, y: splat.y, sigma: splat.sigma, hue: splat.hue, parts: [], first: index, last: index });
            const drop = drops.get(key);
            drop.parts.push(splat.dye);
            drop.last = index;
        }
    });
    return [...drops.values()].map(drop => Object.assign(drop, {
        total: drop.parts.reduce((sum, dye) => sum + dye, 0),
        seconds: (drop.last - drop.first + 1) * dt,
    }));
}

test('a preset start opens with a few soft startup drops and no push', () => {
    const first = started({ initial_seed: 'dusk' }).step(1 / 60);
    const drops = first.splats.filter(splat => splat.source === 'drop');
    assert.equal(drops.length, 4);
    assert.ok(drops.every(splat => splat.dx === 0 && splat.dy === 0 && splat.dye > 0));
});

test('drops are sparse: about one a second, never piling up', () => {
    for (const vitality of [20, 45, 100]) {
        const frames = run(started({ flow_pattern: 'twin-vortex-orbit', flow_vitality: vitality, initial_seed: 'dusk' }), 300);
        const drops = dropsOf(frames, 1 / 60);
        const perSecond = (drops.length - 4) / 300;
        assert.ok(perSecond > 0.6 && perSecond < 1.2, `vitality ${vitality}: ${perSecond.toFixed(2)} drops/s`);
        const concurrent = Math.max(...frames.map(frame => frame.splats.filter(splat => splat.source === 'drop').length));
        assert.ok(concurrent <= 5, `vitality ${vitality}: ${concurrent} drops at once`);
    }
});

test('each drop is wide, low and fades in smoothly over about a third of a second', () => {
    for (const dt of [1 / 60, 1 / 120]) {
        const frames = run(started({ flow_pattern: 'soft-multi-node-drift', initial_seed: 'dusk' }), 120, dt);
        const drops = dropsOf(frames, dt).slice(4, -2);   // whole ramps only
        assert.ok(drops.length > 50);
        for (const drop of drops) {
            assert.ok(drop.seconds >= 0.25 && drop.seconds <= 0.4, `ramp ${drop.seconds.toFixed(3)} s`);
            assert.ok(drop.total >= 0.3 && drop.total <= 0.6, `peak ${drop.total.toFixed(3)}`);
            assert.ok(Math.max(...drop.parts) <= 0.12 * drop.total * (dt * 60), 'no sudden pop');
            assert.ok(drop.parts[0] < 0.25 * Math.max(...drop.parts), 'starts gently');
            assert.ok(drop.sigma >= 0.11 && drop.sigma <= 0.17, `sigma ${drop.sigma}`);
            assert.ok(drop.hue >= 0 && drop.hue <= 1);
        }
    }
});

test('drops land away from the walls, sized the same in landscape and portrait', () => {
    for (const aspect of [1.6, 16 / 9, 1, 10 / 16, 9 / 16]) {
        const controller = started({ flow_pattern: 'gentle-figure-8-drift', initial_seed: 'dusk' });
        controller.setAspect(aspect);
        const drops = dropsOf(run(controller, 180), 1 / 60).slice(4);
        const [W, H] = dimsOf(aspect);
        for (const drop of drops) {
            // Wall distance in shorter-axis units, at least 0.15 + 0.14.
            const wall = Math.min(drop.x * W, (1 - drop.x) * W, drop.y * H, (1 - drop.y) * H);
            assert.ok(wall >= 0.29 - 1e-9, `aspect ${aspect.toFixed(2)}: ${wall.toFixed(3)} from a wall`);
            assert.ok(drop.sigma >= 0.11 && drop.sigma <= 0.17, `aspect ${aspect.toFixed(2)}: sigma ${drop.sigma}`);
        }
        // Spread over the free interior, not one spot.
        const xs = drops.map(drop => drop.x * W);
        const ys = drops.map(drop => drop.y * H);
        assert.ok(Math.max(...xs) - Math.min(...xs) > 0.6 * (W - 0.58), `aspect ${aspect.toFixed(2)} spreads across`);
        assert.ok(Math.max(...ys) - Math.min(...ys) > 0.6 * (H - 0.58), `aspect ${aspect.toFixed(2)} spreads up and down`);
    }
});

test('startup drops follow the aspect set before the first step, as on a first launch', () => {
    for (const aspect of [9 / 16, 10 / 16, 2.4]) {
        for (let i = 0; i < 40; i++) {
            // The page builds the controller first and learns the aspect after.
            const controller = createController({ entropy: () => (i + 0.5) / 40 });
            controller.setAspect(aspect);
            const startup = controller.step(1 / 60).splats.filter(splat => splat.source === 'drop');
            assert.equal(startup.length, 4);
            const [W, H] = dimsOf(aspect);
            for (const drop of startup) {
                const wall = Math.min(drop.x * W, (1 - drop.x) * W, drop.y * H, (1 - drop.y) * H);
                assert.ok(wall >= 0.29 - 1e-9, `aspect ${aspect.toFixed(2)}: ${wall.toFixed(3)} from a wall`);
            }
        }
    }
});

test('startup drops follow the vitality in force at the first step', () => {
    // The host may deliver a restart and a vitality change in separate payloads.
    const stopped = started({ flow_pattern: 'twin-vortex-orbit', initial_seed: 'dusk' });
    stopped.applyUserProperties(props({ flow_vitality: 0 }));
    const quiet = stopped.step(1 / 60);
    assert.equal(quiet.clear, true);
    assert.equal(autoSplats([quiet]).length, 0);
    assert.equal(quiet.field.primitives.length, 0);

    const woken = started({ flow_pattern: 'twin-vortex-orbit', flow_vitality: 0, initial_seed: 'dusk' });
    woken.applyUserProperties(props({ flow_vitality: 45 }));
    const first = woken.step(1 / 60);
    assert.equal(first.splats.filter(splat => splat.source === 'drop').length, 4);
    assert.ok(active(first.field));
});

test('changing the aspect keeps the evolution running without a restart', () => {
    const controller = started({ initial_seed: 'dusk' });
    run(controller, 5);
    controller.setAspect(9 / 16);
    const frames = run(controller, 5);
    assert.ok(frames.every(frame => !frame.clear && active(frame.field)));
    assert.ok(frames.every(frame => frame.field.primitives.every(p => Object.values(p).every(v => typeof v !== 'number' || Number.isFinite(v)))));
});

// ---- Blank Start ----

// Moves the pointer through `points` ([x, y] pairs) with the button up or down.
function stroke (controller, points, down = false) {
    for (const [x, y] of points) controller.pointer({ x, y, down });
}

const speed = splat => Math.hypot(splat.dx, splat.dy);

test('Blank Start stays dark and dormant until the first pointer stroke', () => {
    const controller = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    const frames = run(controller, 120);
    assert.equal(frames[0].clear, true);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0);
    assert.ok(frames.every(frame => frame.field.primitives.length === 0));
    assert.equal(controller.getState().dormant, true);
});

test('the first stroke wakes a gentle full-screen field that flows along it', () => {
    for (const [from, to] of [[[0.3, 0.4], [0.33, 0.41]], [[0.6, 0.6], [0.59, 0.57]], [[0.5, 0.45], [0.5, 0.48]]]) {
        for (const seed of ['dusk', 'dawn', 'ember']) {
            const controller = started({ flow_pattern: 'blank-start', initial_seed: seed });
            run(controller, 5);
            stroke(controller, [from, to]);
            const first = controller.step(1 / 60);
            assert.ok(first.splats.some(splat => splat.source === 'pointer'));
            assert.equal(controller.getState().dormant, false);

            const frames = run(controller, 12);
            const fields = frames.map(frame => frame.field);
            const at = fields.map(field => forcing(field, to[0], to[1]));
            const direction = [(to[0] - from[0]) * 1.6, to[1] - from[1]];
            const [fx, fy] = at[120];
            const along = (fx * direction[0] + fy * direction[1]) / (Math.hypot(fx, fy) * Math.hypot(...direction));
            assert.ok(along > 0.7, `seed ${seed}: forcing at the spark heads along the stroke (cos ${along.toFixed(2)})`);

            const strength = fields.map(field => meanSpeed(field));
            const full = Math.max(...strength);
            assert.ok(strength[30] < full * 0.2, 'wakes gradually');
            for (let i = 1; i < strength.length; i++)
                assert.ok(Math.abs(strength[i] - strength[i - 1]) <= full * 0.03, 'without jumps');
            // Full-screen: the field reaches far from the spark too.
            const far = [1 - to[0], 1 - to[1]].map(c => Math.min(0.8, Math.max(0.2, c)));
            assert.ok(Math.hypot(...forcing(fields[fields.length - 1], far[0], far[1])) > 0, 'reaches the far side');
            assert.ok(dropsOf(frames, 1 / 60).length > 0, 'replenishes dye once awake');
        }
    }
});

test('Blank Start with the mouse Off stays dark and silent whatever the pointer does', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    stroke(controller, [[0.3, 0.4], [0.35, 0.45], [0.4, 0.5]]);
    stroke(controller, [[0.4, 0.5], [0.45, 0.55], [0.5, 0.6]], true);
    const frames = run(controller, 120);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0);
    assert.ok(frames.every(frame => frame.field.primitives.length === 0));
    assert.equal(controller.getState().dormant, true);
});

test('turning the mouse back on lets a stroke wake Blank Start', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    run(controller, 2);
    controller.applyUserProperties(props({ mouse_mode: 'hover-drag' }));
    stroke(controller, [[0.5, 0.5], [0.52, 0.5]]);
    const frames = run(controller, 10);
    assert.equal(controller.getState().dormant, false);
    assert.ok(active(frames[frames.length - 1].field));
});

test('in Blank Start with Drag Only a hover does not wake the flow and a drag does', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'drag-only', initial_seed: 'dusk' });
    stroke(controller, [[0.4, 0.5], [0.43, 0.5], [0.46, 0.5]]);
    const frames = run(controller, 10);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0);
    assert.equal(controller.getState().dormant, true);
    stroke(controller, [[0.46, 0.5], [0.49, 0.5]], true);
    run(controller, 1);
    assert.equal(controller.getState().dormant, false);
});

test('the same seed and stroke replay the same Blank Start evolution', () => {
    const play = () => {
        const controller = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
        run(controller, 3);
        stroke(controller, [[0.3, 0.4], [0.33, 0.41]]);
        return run(controller, 20);
    };
    assert.deepEqual(play(), play());
});

test('switching Blank Start with the mouse Off to a cyclic preset starts the flow', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    run(controller, 5);
    assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: 'soft-multi-node-drift' })), { reset: true });
    const frames = run(controller, 5);
    assert.equal(controller.getState().dormant, false);
    assert.ok(frames.every(frame => active(frame.field)));
});

// ---- the pointer ----

// The pointer impulses one hover stroke and one drag stroke produce under a mouse mode.
function strokes (mouseMode) {
    const controller = started({ flow_pattern: 'orbital-ring-current', mouse_mode: mouseMode, initial_seed: 'dusk' });
    run(controller, 1);
    stroke(controller, [[0.4, 0.5], [0.42, 0.5], [0.44, 0.5]]);
    const hover = pointerSplats([controller.step(1 / 60)]);
    stroke(controller, [[0.44, 0.5], [0.46, 0.5], [0.48, 0.5]], true);
    const drag = pointerSplats([controller.step(1 / 60)]);
    return { hover, drag };
}

test('Hover + Drag stirs gently on hover and harder on drag', () => {
    const { hover, drag } = strokes('hover-drag');
    assert.ok(hover.length > 0 && drag.length > 0);
    assert.ok(Math.min(...drag.map(speed)) > 1.5 * Math.max(...hover.map(speed)));
    assert.ok(hover.every(splat => splat.dx > 0 && Math.abs(splat.dy) < 1e-9), 'along the stroke');
    assert.ok(Math.min(...drag.map(splat => splat.sigma)) > Math.max(...hover.map(splat => splat.sigma)), 'drag is wider');
});

test('Drag Only ignores hover and stirs on drag', () => {
    const { hover, drag } = strokes('drag-only');
    assert.equal(hover.length, 0);
    assert.ok(drag.length > 0);
});

test('Off ignores hover and drag', () => {
    const { hover, drag } = strokes('off');
    assert.equal(hover.length + drag.length, 0);
});

test('a long pointer hop, as on re-entering the desktop, is not a stroke', () => {
    const controller = started({ flow_pattern: 'orbital-ring-current', initial_seed: 'dusk' });
    stroke(controller, [[0.1, 0.1], [0.9, 0.9]]);
    assert.equal(pointerSplats([controller.step(1 / 60)]).length, 0);
});

test('pointer dye stays light beside long-lived dye, so stirring never blows out', () => {
    const controller = started({ flow_pattern: 'orbital-ring-current', initial_seed: 'dusk' });
    run(controller, 1);
    // A fast one-second drag across the screen, sampled at 60 Hz.
    const path = Array.from({ length: 61 }, (_, i) => [0.2 + 0.6 * i / 60, 0.3 + 0.4 * i / 60]);
    const dragged = [];
    for (const point of path) {
        controller.pointer({ x: point[0], y: point[1], down: true });
        dragged.push(controller.step(1 / 60));
    }
    const drag = pointerSplats(dragged);
    assert.ok(drag.length >= 59);
    assert.ok(drag.every(splat => splat.dye > 0 && splat.dye <= 0.09), 'per drag sample');
    const hovered = [];
    for (const point of path.slice().reverse()) {
        controller.pointer({ x: point[0], y: point[1], down: false });
        hovered.push(controller.step(1 / 60));
    }
    const hover = pointerSplats(hovered);
    assert.ok(hover.every(splat => splat.dye > 0 && splat.dye <= 0.025), 'per hover sample');
    // A whole second of dragging lays down less dye than about a dozen drops.
    const dragTotal = drag.reduce((sum, splat) => sum + splat.dye, 0);
    assert.ok(dragTotal < 12 * 0.45, `one second of dragging: ${dragTotal.toFixed(2)}`);
});

test('a pointer splat keeps the point-emitter era stroke size at any aspect', () => {
    // Upstream metric: exp(-(dx^2 aspect^2 + dy^2) / (radius / 100 x max(aspect, 1)))
    // in texture coordinates, with radius 0.2 on hover.
    for (const aspect of [1.6, 1, 9 / 16]) {
        const controller = started({ flow_pattern: 'orbital-ring-current', initial_seed: 'dusk' });
        controller.setAspect(aspect);
        stroke(controller, [[0.4, 0.5], [0.42, 0.5]]);
        const [splat] = pointerSplats([controller.step(1 / 60)]);
        const [W, H] = dimsOf(aspect);
        const shorter = Math.min(W, H) === W ? 'x' : 'y';
        // One texture unit along y is H shorter-axis units; along x, W.
        const du = 0.01;
        const ours = Math.exp(-((du * (shorter === 'x' ? 1 : W / H) * Math.min(W, H)) ** 2) / splat.sigma ** 2);
        const upstream = Math.exp(-((du * aspect) ** 2) / (0.2 / 100 * Math.max(aspect, 1)));
        assert.ok(Math.abs(ours - upstream) < 1e-9, `aspect ${aspect}`);
    }
});

// ---- Random Cycle and live settings ----

const MINUTE = 60;

test('Random Cycle crossfades to another preset at the chosen interval without clearing', () => {
    for (const [interval, minutes] of [['10m', 10], ['30m', 30]]) {
        const controller = started({ initial_seed: 'dusk', auto_rotate: interval });
        const first = controller.getState().preset;
        run(controller, (minutes - 0.5) * MINUTE, 0.1);
        assert.equal(controller.getState().preset, first, interval + ' holds until the interval');
        assert.equal(controller.getState().nextPreset, null);

        const frames = run(controller, 2 * MINUTE, 0.1);
        assert.ok(frames.every(frame => !frame.clear), interval + ' never clears');
        const state = controller.getState();
        assert.notEqual(state.preset, first, interval + ' moved on');
        assert.ok(PRESETS.includes(state.preset));
        assert.equal(state.nextPreset, null, interval + ' crossfade finished');

        // The field glides from one structure to the other: small steps, and
        // it keeps driving the fluid all the way through.
        const grids = frames.map(frame => sampleGrid(frame.field));
        const strength = grids.map(grid => norm(grid));
        const most = Math.max(...strength);
        for (let i = 1; i < grids.length; i++)
            assert.ok(norm(grids[i].map((x, k) => x - grids[i - 1][k])) <= most * 0.05, interval + ' fades smoothly');
        assert.ok(Math.min(...strength) > most * 0.2, interval + ' keeps flowing through the fade');
    }
});

test('during a crossfade both presets drive the fluid', () => {
    const controller = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    const before = controller.step(0.1).field.primitives.length;
    run(controller, 10 * MINUTE + 15, 0.1);
    const state = controller.getState();
    assert.ok(state.nextPreset && state.nextPreset !== state.preset);
    assert.ok(controller.step(0.1).field.primitives.length > before);
});

test('the rotation order follows the seed', () => {
    const order = seed => {
        const controller = started({ initial_seed: seed, auto_rotate: '10m' });
        const seen = [controller.getState().preset];
        for (let i = 0; i < 4; i++) {
            run(controller, 11 * MINUTE, 0.1);
            seen.push(controller.getState().preset);
        }
        return seen;
    };
    assert.deepEqual(order('dusk'), order('dusk'));
});

test('Auto-Rotate Off, a fixed preset or Blank Start never rotate', () => {
    const cases = [
        { initial_seed: 'dusk', auto_rotate: 'off' },
        { initial_seed: 'dusk', flow_pattern: 'gentle-figure-8-drift', auto_rotate: '10m' },
    ];
    for (const settings of cases) {
        const controller = started(settings);
        const first = controller.getState().preset;
        for (let i = 0; i < 7; i++) {
            run(controller, 5 * MINUTE, 0.1);
            assert.equal(controller.getState().preset, first, JSON.stringify(settings));
            assert.equal(controller.getState().nextPreset, null);
        }
    }
    const blank = started({ flow_pattern: 'blank-start', auto_rotate: '10m', initial_seed: 'dusk' });
    stroke(blank, [[0.4, 0.5], [0.42, 0.5]]);
    run(blank, 25 * MINUTE, 0.1);
    assert.equal(blank.getState().nextPreset, null);
});

test('live setting changes leave the running evolution untouched', () => {
    const reference = started({ initial_seed: 'dusk' });
    run(reference, 20);
    const expected = run(reference, 20);
    const changes = [
        ['visual_mode', 'particle-trails'], ['visual_mode', 'liquid-ripples'], ['color_palette', 'abyssal'],
        ['auto_rotate', '30m'], ['mouse_mode', 'drag-only'],
    ];
    // The legacy visual_mode entries only prove the running evolution is untouched;
    // that the value itself is ignored lives with the applyUserProperties tests above.
    for (const [name, value] of changes) {
        const controller = started({ initial_seed: 'dusk' });
        run(controller, 20);
        controller.applyUserProperties(props({ [name]: value }));
        assert.deepEqual(run(controller, 20), expected, name);
    }
});

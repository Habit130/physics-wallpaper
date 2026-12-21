'use strict';

// Behaviour of the Fluid Storm Simulation State Controller (forced-dissipative
// turbulence regime and selectable dye sources), through its public interface.
// Run: node --test tools/tests/fluid-storm-controller.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-storm');
const FLOW_PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-flow');
const { createController, PROPERTY_OPTIONS, POWER_PROFILES } = require(path.join(PACKAGE, 'controller.js'));
const { createController: createFlowController, PRESETS: FLOW_PRESETS } = require(path.join(FLOW_PACKAGE, 'controller.js'));
const { createHostBridge } = require(path.join(PACKAGE, 'host-bridge.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'project.json'), 'utf8'));
const MANIFEST_PROPERTIES = manifest.general.properties;

const PI = Math.PI;
const TURBULENCE = { dye_source: 'soft-drops', initial_seed: 'dusk' };
const LIGHTNING = { dye_source: 'drops-lightning', initial_seed: 'dusk' };
const LIGHTNING_ONLY = { dye_source: 'lightning-only', initial_seed: 'dusk' };
const TURBULENCE_RMS = 900;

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
        if (p.kind === 'gauss') total += p.amplitude * Math.exp(-((px - p.x) ** 2 + (py - p.y) ** 2) / (p.size * p.size));
        else if (p.kind === 'mode') total += p.amplitude * Math.sin(p.m * PI * u) * Math.sin(p.n * PI * v) * win;
        else if (p.kind === 'ring') {
            const dx = px - p.x;
            const dy = py - p.y;
            const r = Math.hypot(dx, dy);
            const phi = Math.atan2(dy, dx);
            const [a3, p3, a5, p5] = p.waves;
            const R = p.radius * (1 + a3 * Math.sin(3 * phi + p3) + a5 * Math.sin(5 * phi + p5));
            total += p.amplitude * p.width * (Math.tanh((r - R) / p.width) - 1);
        } else if (p.kind === 'gyre') {
            const X = p.vertical ? v : u;
            const Y = p.vertical ? u : v;
            const s = 2 * X;
            total += p.amplitude * Math.sin(PI * (p.e * s * s + (1 - 2 * p.e) * s)) * Math.sin(PI * Y) * win;
        }
    }
    for (const m of field.modes || []) {
        const phase = 2 * PI * (m.kx * px + m.ky * py);
        total += m.ar * Math.cos(phase) - m.ai * Math.sin(phase);
    }
    const wallX = Math.min(u, 1 - u) * dims[0];
    const wallY = Math.min(v, 1 - v) * dims[1];
    return total * edge(wallX, field.margin) * edge(wallY, field.margin);
}

function forcing (field, u, v, aspect = 1.6) {
    const dims = dimsOf(aspect);
    const eps = 1 / 256;
    const du = eps / dims[0];
    const dv = eps / dims[1];
    const dpdx = (psiAt(field, u + du, v, dims) - psiAt(field, u - du, v, dims)) / (2 * eps);
    const dpdy = (psiAt(field, u, v + dv, dims) - psiAt(field, u, v - dv, dims)) / (2 * eps);
    return [dpdy, -dpdx];
}

function sampleGrid (field, aspect = 1.6, n = 12) {
    const out = [];
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++)
            out.push(...forcing(field, (i + 0.5) / n, (j + 0.5) / n, aspect));
    return out;
}

function interiorMeanSquare (field, aspect = 1.6, n = 12) {
    let sum = 0;
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const [fx, fy] = forcing(field, 0.1 + 0.8 * (i + 0.5) / n, 0.15 + 0.7 * (j + 0.5) / n, aspect);
            sum += fx * fx + fy * fy;
        }
    return sum / (n * n);
}

const norm = values => Math.sqrt(values.reduce((sum, x) => sum + x * x, 0));
const relativeDistance = (a, b) => norm(a.map((x, i) => x - b[i])) / (Math.max(norm(a), norm(b)) || 1);

function correlation (a, b) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot / ((norm(a) * norm(b)) || 1);
}

function props (values) {
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }]));
}

const MANIFEST_DEFAULTS = Object.fromEntries(
    Object.entries(MANIFEST_PROPERTIES).map(([name, property]) => [name, property.value]));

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

function stroke (controller, points, down = false) {
    controller.pointer(null);
    for (const [x, y] of points) controller.pointer({ x, y, down });
}

const autoSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source !== 'pointer'));
const pointerSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source === 'pointer'));
const strikesOf = frames => frames.flatMap(frame => frame.strikes || []);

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

function tickStream (controller, timestamps) {
    const stepped = [];
    for (const now of timestamps) {
        const frame = controller.tick(now);
        if (frame) stepped.push(Object.assign({ now }, frame));
    }
    return stepped;
}

const streamAt = (hz, seconds) => Array.from({ length: Math.round(hz * seconds) + 1 }, (_, i) => i * 1000 / hz);
const JITTER = [1.2, -1.1, 0.6, -1.4, 0.9, -0.7, 1.4, -1.2, 0.3, -0.4];
const jittered = (hz, seconds) =>
    streamAt(hz, seconds).map((now, i) => now + (i === 0 ? 0 : JITTER[i % JITTER.length]));

// ---- manifest parity and applyUserProperties ----

test('every manifest default and combo option matches the Fluid Storm controller', () => {
    const settings = createController().getState().settings;
    for (const [name, property] of Object.entries(MANIFEST_PROPERTIES)) {
        assert.deepEqual(settings[name], property.value, name);
        if (property.type === 'combo')
            assert.deepEqual(property.options.map(option => option.value), PROPERTY_OPTIONS[name], name);
    }
    assert.deepEqual(Object.keys(settings).sort(), Object.keys(MANIFEST_PROPERTIES).sort());
});

test('the manifest declares exactly the seven Fluid Storm controls in taxonomy order', () => {
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES), [
        'color_palette', 'dye_source', 'lightning_frequency', 'initial_seed', 'flow_vitality', 'mouse_mode', 'power_mode',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].text), [
        'Color Palette', 'Dye Source', 'Lightning Frequency', 'Initial Seed', 'Flow Vitality', 'Mouse Interaction', 'Power Mode',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].order), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(PROPERTY_OPTIONS.dye_source, ['soft-drops', 'drops-lightning', 'lightning-only']);
    assert.equal(MANIFEST_PROPERTIES.dye_source.value, 'drops-lightning');
    const frequency = MANIFEST_PROPERTIES.lightning_frequency;
    assert.deepEqual([frequency.type, frequency.min, frequency.max, frequency.step, frequency.value], ['slider', 0, 100, 1, 50]);
    assert.equal(frequency.condition, "dye_source.value != 'soft-drops'");
});

test('the shared engine modules stay byte-identical to Fluid Flow', () => {
    for (const file of ['gl.js', 'host-bridge.js', 'palettes.js', 'renderers.js', 'silk-dye.js', 'solver.js']) {
        assert.deepEqual(
            fs.readFileSync(path.join(PACKAGE, file)),
            fs.readFileSync(path.join(FLOW_PACKAGE, file)),
            file,
        );
    }
});

test('changing initial_seed or dye_source restarts; every other setting updates in place', () => {
    for (const change of [{ initial_seed: 'dusk' }, { dye_source: 'soft-drops' }, { dye_source: 'lightning-only' }]) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props(change)), { reset: true }, JSON.stringify(change));
    }
    for (const [name, value] of [['color_palette', 'aurora'], ['lightning_frequency', 80], ['flow_vitality', 70], ['mouse_mode', 'off'], ['power_mode', 'eco']]) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props({ [name]: value })), { reset: false }, name);
        assert.equal(controller.getState().settings[name], value, name);
    }
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: 'lightning', dye_source: 'unknown', visual_mode: 'silk-dye' })), { reset: false });
    assert.deepEqual(controller.getState().settings, MANIFEST_DEFAULTS);
    for (const [raw, expected] of [[-20, 0], [150, 100], [33.6, 34], ['70', 70], ['', 50], [null, 50], [true, 50], ['fast', 50]]) {
        const c = createController();
        c.applyUserProperties(props({ lightning_frequency: raw }));
        assert.equal(c.getState().settings.lightning_frequency, expected, JSON.stringify(raw));
    }
});

test('the Power Mode profiles match Fluid Flow and host bridge replays buffered deliveries', () => {
    assert.deepEqual(POWER_PROFILES, {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, dyeResolution: 512, pressureIterations: 12, bloomResolution: 128, bloomIterations: 4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, dyeResolution: 768, pressureIterations: 16, bloomResolution: 192, bloomIterations: 6 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, dyeResolution: 1024, pressureIterations: 20, bloomResolution: 256, bloomIterations: 8 },
    });
    const bridge = createHostBridge();
    bridge.listener.applyUserProperties(props({ dye_source: 'lightning-only', color_palette: 'aurora' }));
    bridge.listener.applyGeneralProperties({ fps: 30 });
    bridge.listener.setPaused(true);
    const controller = createController();
    bridge.connect({
        applyUserProperties: p => controller.applyUserProperties(p),
        applyGeneralProperties: p => controller.applyGeneralProperties(p),
        setPaused: p => controller.setPaused(p),
    });
    const state = controller.getState();
    assert.equal(state.settings.dye_source, 'lightning-only');
    assert.equal(state.settings.color_palette, 'aurora');
    assert.equal(state.effectiveFps, 30);
    assert.equal(state.paused, true);
});

// ---- Turbulence: band-limited stochastic forcing ----

test('each Soft Drops step carries the turbulence regime, up to 20 finite Fourier modes, and no strikes', () => {
    const controller = started(TURBULENCE);
    assert.equal(controller.getState().regime, 'turbulence');
    const frames = run(controller, 5);
    assert.equal(frames[0].clear, true);
    assert.ok(frames.slice(1).every(frame => !frame.clear));
    for (const frame of frames) {
        assert.deepEqual(Object.keys(frame).sort(), ['clear', 'field', 'splats']);
        assert.equal(frame.field.regime, 'turbulence');
        assert.deepEqual(frame.field.primitives, []);
        assert.ok(frame.field.margin > 0 && frame.field.margin < 0.5);
        assert.ok(frame.field.modes.length > 0 && frame.field.modes.length <= 20);
        for (const m of frame.field.modes) {
            assert.deepEqual(Object.keys(m).sort(), ['ai', 'ar', 'kx', 'ky']);
            assert.ok(Object.values(m).every(Number.isFinite));
        }
    }
});

test('the same seed replays the Turbulence forcing; different seeds diverge', () => {
    assert.deepEqual(run(started(TURBULENCE), 20), run(started(TURBULENCE), 20));
    const a = run(started(TURBULENCE), 5).pop().field;
    const b = run(started({ dye_source: 'soft-drops', initial_seed: 'dawn' }), 5).pop().field;
    assert.ok(Math.abs(correlation(sampleGrid(a), sampleGrid(b))) < 0.5);
    const fresh = [0.11, 0.62];
    const first = run(started({ dye_source: 'soft-drops' }, { entropy: () => fresh.shift() }), 5);
    const second = run(started({ dye_source: 'soft-drops' }, { entropy: () => 0.93 }), 5);
    assert.notDeepEqual(first, second);
});

test('the Turbulence forcing depends on field time only, not on the frame rate', () => {
    const at = dt => run(started(TURBULENCE), 30, dt).pop().field.modes;
    const reference = at(1 / 120);
    for (const dt of [1 / 60, 1 / 30, 0.1]) {
        const modes = at(dt);
        modes.forEach((m, i) => {
            assert.ok(Math.abs(m.ar - reference[i].ar) < 1e-6 && Math.abs(m.ai - reference[i].ai) < 1e-6, `dt ${dt}`);
        });
    }
});

test('the Turbulence forcing holds its RMS strength, at one length scale', () => {
    const controller = started(TURBULENCE);
    let sum = 0;
    let count = 0;
    for (let s = 0; s < 600; s += 1) {
        const field = run(controller, 1, 0.1).pop().field;
        sum += interiorMeanSquare(field);
        count++;
        for (const m of field.modes) {
            const k = Math.hypot(m.kx, m.ky);
            assert.ok(k > 2.1 && k < 2.9, `wavenumber ${k.toFixed(2)} cycles per shorter side`);
        }
    }
    const rms = Math.sqrt(sum / count);
    assert.ok(rms > 0.8 * TURBULENCE_RMS && rms < 1.2 * TURBULENCE_RMS, `RMS forcing ${rms.toFixed(0)} texels/s^2`);
});

test('the Turbulence forcing decorrelates over a few seconds and never loops', () => {
    const controller = started(TURBULENCE);
    const samples = [];
    for (let i = 0; i < 1800; i++) samples.push(sampleGrid(run(controller, 0.5, 0.1).pop().field));
    const meanCorrelation = lag => {
        let sum = 0;
        for (let i = 0; i + lag < samples.length; i++) sum += correlation(samples[i], samples[i + lag]);
        return sum / (samples.length - lag);
    };
    const short = meanCorrelation(1);
    const long = meanCorrelation(16);
    assert.ok(short > 0.6, `0.5 s apart: correlation ${short.toFixed(2)}`);
    assert.ok(Math.abs(long) < 0.2, `8 s apart: correlation ${long.toFixed(2)}`);
    for (let i = 1; i < samples.length; i++)
        assert.ok(relativeDistance(samples[i], samples[i - 1]) > 0.01, 'keeps changing');
    for (let lag = 40; lag <= 600; lag += 4) {
        let sum = 0;
        for (let i = 0; i + lag < samples.length; i++) sum += relativeDistance(samples[i], samples[i + lag]);
        const mean = sum / (samples.length - lag);
        assert.ok(mean > 0.5, `repeats every ${lag / 2} s (mean distance ${mean.toFixed(3)})`);
    }
});

test('Turbulence differs from every calm Fluid Flow preset', () => {
    const snap = (controller, t) => {
        let frame = null;
        for (let i = 0, n = Math.round(t / 0.1); i < n; i++) frame = controller.step(0.1);
        return sampleGrid(frame.field, 1.6);
    };
    for (const seed of ['dusk', 'dawn']) {
        for (const t of [5, 60]) {
            const turbulent = snap(started({ dye_source: 'soft-drops', initial_seed: seed }), t);
            for (const preset of FLOW_PRESETS) {
                const calm = createFlowController();
                calm.applyUserProperties(props({ flow_pattern: preset, initial_seed: seed }));
                assert.ok(Math.abs(correlation(turbulent, snap(calm, t))) < 0.8, `${preset} (seed ${seed}, t ${t})`);
            }
        }
    }
});

test('the Turbulence forcing reaches the whole interior and calms toward every wall, in landscape and portrait', () => {
    for (const aspect of [1.6, 0.5625]) {
        const controller = started(TURBULENCE);
        controller.setAspect(aspect);
        const dims = dimsOf(aspect);
        const n = 10;
        const peak = new Array(n * n).fill(0);
        let interior = 0;
        let wall = 0;
        let band = 0;
        let bandSquare = 0;
        let bandCount = 0;
        let innerSquare = 0;
        let innerCount = 0;
        for (let s = 0; s < 120; s += 2) {
            const field = run(controller, 2, 0.1).pop().field;
            for (let j = 0; j < n; j++)
                for (let i = 0; i < n; i++) {
                    const u = 0.12 + 0.76 * (i + 0.5) / n;
                    const v = 0.12 + 0.76 * (j + 0.5) / n;
                    const f = Math.hypot(...forcing(field, u, v, aspect));
                    peak[j * n + i] = Math.max(peak[j * n + i], f);
                    interior = Math.max(interior, f);
                    if (u > 0.2 / dims[0] && u < 1 - 0.2 / dims[0] && v > 0.2 / dims[1] && v < 1 - 0.2 / dims[1]) {
                        innerSquare += f * f;
                        innerCount++;
                    }
                }
            for (let k = 0; k <= 40; k++) {
                const q = k / 40;
                const nearU = 0.004 / dims[0];
                const nearV = 0.004 / dims[1];
                for (const [u, v] of [[q, nearV], [q, 1 - nearV], [nearU, q], [1 - nearU, q]])
                    wall = Math.max(wall, Math.hypot(...forcing(field, u, v, aspect)));
                for (const d of [0.03, 0.07, 0.1, 0.13, 0.17])
                    for (const [u, v] of [[q, d / dims[1]], [q, 1 - d / dims[1]], [d / dims[0], q], [1 - d / dims[0], q]]) {
                        const f = Math.hypot(...forcing(field, u, v, aspect));
                        band = Math.max(band, f);
                        bandSquare += f * f;
                        bandCount++;
                    }
            }
        }
        assert.ok(Math.min(...peak) > 200, `aspect ${aspect}: weakest point peaks at ${Math.min(...peak).toFixed(0)}`);
        assert.ok(wall < 0.01 * interior, `aspect ${aspect}: wall ${wall.toFixed(2)} of ${interior.toFixed(0)}`);
        assert.ok(band < 1.25 * interior, `aspect ${aspect}: band ${band.toFixed(0)}, interior ${interior.toFixed(0)}`);
        const ratio = Math.sqrt((bandSquare / bandCount) / (innerSquare / innerCount));
        assert.ok(ratio < 0.8, `aspect ${aspect}: band RMS ${ratio.toFixed(2)} of the interior's`);
    }
});

test('Soft Drops keeps sparse soft dye drops with no push, and the pointer stirs normally', () => {
    const controller = started(TURBULENCE);
    const frames = run(controller, 60);
    const drops = autoSplats(frames);
    assert.ok(drops.length > 0 && drops.every(splat => splat.source === 'drop' && splat.dx === 0 && splat.dy === 0));
    const starts = dropsOf(frames, 1 / 60).length;
    assert.ok(starts > 40 && starts < 75, `${starts} drops in a minute`);
    stroke(controller, [[0.4, 0.5], [0.42, 0.5]], true);
    const pointer = pointerSplats(run(controller, 0.1));
    assert.ok(pointer.length === 1 && pointer[0].dx > 0 && pointer[0].dye > 0);
});

test('Flow Vitality 0 stops the Turbulence forcing and drops while the pointer still stirs; more vitality forces harder and faster', () => {
    const still = started(Object.assign({ flow_vitality: 0 }, TURBULENCE));
    const frames = run(still, 30);
    assert.ok(frames.every(frame => frame.field.regime === 'turbulence' && frame.field.modes.length === 0));
    assert.equal(autoSplats(frames).length, 0);
    stroke(still, [[0.4, 0.5], [0.42, 0.5]]);
    assert.equal(pointerSplats(run(still, 0.1)).length, 1);

    const measure = vitality => {
        const controller = started(Object.assign({}, TURBULENCE, { flow_vitality: vitality }));
        const frames = run(controller, 240, 0.05);
        const fields = frames.filter((_, i) => i % 10 === 0).map(frame => frame.field);
        const energy = Math.sqrt(fields.reduce((sum, field) => sum + interiorMeanSquare(field), 0) / fields.length);
        const grids = fields.map(field => sampleGrid(field));
        let change = 0;
        for (let i = 1; i < grids.length; i++) change += 1 - correlation(grids[i], grids[i - 1]);
        const dye = autoSplats(frames).reduce((sum, splat) => sum + splat.dye, 0);
        return { energy, change, dye };
    };
    const low = measure(20);
    const mid = measure(45);
    const high = measure(90);
    assert.ok(low.energy < mid.energy && mid.energy < high.energy, 'strength');
    assert.ok(low.change < mid.change && mid.change < high.change, 'tempo');
    assert.ok(high.dye < 1.2 * mid.dye, 'dye does not wash out the screen');
});

test('Turbulence freezes under pause and carries on through context recovery and Power Mode changes', () => {
    const reference = started(TURBULENCE);
    const expected = run(reference, 10);

    const paused = started(TURBULENCE);
    const before = run(paused, 5);
    paused.setPaused(true);
    assert.ok(run(paused, 10).every(frame => frame.splats.length === 0 && !frame.clear));
    paused.setPaused(false);
    assert.deepEqual(before.concat(run(paused, 5)), expected);

    const lost = started(TURBULENCE);
    run(lost, 5);
    lost.setContextLost(true);
    run(lost, 3);
    assert.equal(lost.contextRestored(), true);
    const restored = lost.step(1 / 60);
    assert.equal(restored.clear, true);
    assert.deepEqual(restored.field, expected[300].field, 'the forcing continues, it does not restart');
    assert.equal(lost.getState().regime, 'turbulence');

    const switched = started(TURBULENCE);
    run(switched, 5);
    assert.deepEqual(switched.applyUserProperties(props({ power_mode: 'eco' })), { reset: false });
    assert.deepEqual(run(switched, 5), expected.slice(300));
});

test('Fluid Storm drops carry twice the calm Fluid Flow dye, placed and timed identically', () => {
    const turbulent = dropsOf(run(started(TURBULENCE), 30), 1 / 60);
    const calm = createFlowController();
    calm.applyUserProperties(props({ flow_pattern: 'twin-vortex-orbit', initial_seed: 'dusk' }));
    const preset = dropsOf(run(calm, 30), 1 / 60);
    assert.ok(turbulent.length > 10);
    assert.equal(turbulent.length, preset.length);
    turbulent.forEach((drop, i) => {
        const twin = preset[i];
        assert.deepEqual([drop.x, drop.y, drop.sigma, drop.hue, drop.first, drop.last],
            [twin.x, twin.y, twin.sigma, twin.hue, twin.first, twin.last]);
        assert.ok(Math.abs(drop.total - 2 * twin.total) < 1e-12, `drop ${i}: ${drop.total} vs ${twin.total}`);
    });
});

// ---- Lightning: only the branched discharge may carry automatic momentum ----

test('Drops + Lightning preserves the exact Turbulence background and adds one-shot coupled paths', () => {
    for (const aspect of [1.6, 0.625]) {
        const controller = started(LIGHTNING);
        const plain = started(TURBULENCE);
        controller.setAspect(aspect);
        plain.setAspect(aspect);
        assert.equal(controller.getState().settings.dye_source, 'drops-lightning');
        const shots = [];
        for (let i = 0; i < 600; i++) {
            const { strikes, ...background } = controller.step(0.05);
            assert.deepEqual(background, plain.step(0.05));
            assert.ok(background.splats.every(s => s.source === 'drop' && !s.dx && !s.dy));
            if (!strikes.length) continue;
            assert.equal(strikes.length, 1);
            if (shots.length) assert.ok(i - shots.at(-1) >= 80 && i - shots.at(-1) <= 180);
            shots.push(i);
            const [bolt] = strikes;
            assert.equal(bolt.source, 'auto');
            assert.ok(bolt.dye > 0 && bolt.push > 0 && bolt.hue >= 0 && bolt.hue <= 1);
            const [trunk, ...branches] = bolt.paths;
            assert.ok(branches.length >= 3 && branches.length <= 5);
            for (const p of bolt.paths) {
                assert.ok(p.gain > 0 && p.gain <= 1);
                assert.ok(p.points.flat().every(v => Number.isFinite(v) && v >= 0 && v <= 1));
                const [x, y] = p.points[0];
                const [u, v] = p.points.at(-1);
                assert.ok(p.points.some(([a, b]) => Math.abs((a - x) * (v - y) - (b - y) * (u - x)) > 1e-5));
                if (p !== trunk) {
                    assert.ok(p.gain < trunk.gain);
                    assert.ok(trunk.points.some(([a, b]) => a === x && b === y));
                }
            }
        }
        assert.ok(shots.length >= 4);
    }
});

test('Lightning Only omits all automatic drops while keeping identical turbulence forcing and strikes', () => {
    const both = started(LIGHTNING);
    const only = started(LIGHTNING_ONLY);
    const bothFrames = run(both, 30, 0.05);
    const onlyFrames = run(only, 30, 0.05);
    assert.equal(autoSplats(onlyFrames).length, 0);
    assert.ok(autoSplats(bothFrames).length > 0);
    assert.deepEqual(onlyFrames.map(f => f.field), bothFrames.map(f => f.field));
    assert.deepEqual(onlyFrames.map(f => f.strikes), bothFrames.map(f => f.strikes));
    assert.ok(strikesOf(onlyFrames).length >= 4);
});

test('Lightning replays every solver command at 20, 30, 60 and 120 Hz, including jitter and live power changes', () => {
    function commands (times, changePower = false) {
        const c = started({ ...LIGHTNING, power_mode: 'high' });
        const steps = [];
        for (const now of times) {
            if (changePower && now === 2000) c.applyUserProperties({ power_mode: 'eco' });
            if (changePower && now === 5000) c.applyUserProperties({ power_mode: 'balanced' });
            const frame = c.tick(now);
            if (!frame) continue;
            const { following = [], ...first } = frame;
            steps.push(first, ...following);
        }
        return steps;
    }
    const reference = commands(streamAt(60, 12));
    assert.equal(reference.length, 721);
    assert.ok(strikesOf(reference).length >= 2);
    for (const hz of [20, 30, 120]) assert.deepEqual(commands(streamAt(hz, 12)), reference);
    assert.deepEqual(commands(jittered(60, 12)), reference);
    assert.deepEqual(commands(streamAt(120, 12), true), reference);
});

function autoSchedule (settings, dt = 1 / 60, seconds = 60, click = false) {
    const c = started({ ...LIGHTNING, ...settings });
    const events = [];
    for (let i = 1; i <= Math.round(seconds / dt); i++) {
        if (click && i % 100 === 0) c.click(0.4, 0.7);
        for (const bolt of c.step(dt).strikes)
            if (bolt.source === 'auto') events.push({ time: i * dt, bolt });
    }
    return events;
}

test('Lightning automatic timing follows Lightning Frequency, independently of clicks and step size', () => {
    const normal = autoSchedule({});
    assert.ok(normal.length > 5);
    assert.ok(normal[0].time >= 1 && normal[0].time <= 3 + 1 / 60);
    normal.slice(1).forEach(({ time }, i) => {
        const gap = time - normal[i].time;
        assert.ok(gap >= 4 - 1 / 60 && gap <= 9 + 1 / 60, String(gap));
    });
    assert.deepEqual(autoSchedule({ lightning_frequency: 0 }, 0.1), []);
    assert.deepEqual(autoSchedule({}, 1 / 60, 60, true), normal);
    assert.notDeepEqual(autoSchedule({ initial_seed: 'storm' }), normal);
    for (const rate of [30, 120]) {
        const replay = autoSchedule({}, 1 / rate);
        assert.equal(replay.length, normal.length);
        replay.forEach(({ time, bolt }, i) => {
            assert.deepEqual(bolt, normal[i].bolt);
            assert.ok(Math.abs(time - normal[i].time) <= 1 / 30);
        });
    }
    // The same bolts in the same order, twice as often at 100 and half as often at 25.
    const fast = autoSchedule({ lightning_frequency: 100 });
    assert.ok(fast.length > normal.length);
    normal.forEach(({ time, bolt }, i) => {
        assert.deepEqual(fast[i].bolt, bolt);
        assert.ok(Math.abs(time / 2 - fast[i].time) < 1 / 60);
    });
    const slow = autoSchedule({ lightning_frequency: 25 });
    assert.ok(slow.length < normal.length && slow.length > 0);
    slow.forEach(({ time, bolt }, i) => {
        assert.deepEqual(bolt, normal[i].bolt);
        assert.ok(Math.abs(time / 2 - normal[i].time) < 1 / 60);
    });
});

test('Lightning Frequency changes only the automatic strike cadence, never the flow', () => {
    const withoutStrikes = frames => frames.map(({ strikes, ...rest }) => rest);
    for (const dye_source of ['drops-lightning', 'lightning-only']) {
        const rare = run(started({ initial_seed: 'dusk', dye_source, lightning_frequency: 10 }), 40);
        const frequent = run(started({ initial_seed: 'dusk', dye_source, lightning_frequency: 90 }), 40);
        assert.deepEqual(withoutStrikes(frequent), withoutStrikes(rare), dye_source);
        assert.ok(strikesOf(frequent).length > 2 * strikesOf(rare).length, dye_source);
    }
    // Soft Drops stays lightning-free at any frequency.
    for (const lightning_frequency of [0, 50, 100])
        assert.deepEqual(run(started({ ...TURBULENCE, lightning_frequency }), 30), run(started(TURBULENCE), 30));
});

test('Flow Vitality changes the flow, never the automatic strike cadence', () => {
    for (const lightning_frequency of [20, 50, 100]) {
        const events = autoSchedule({ lightning_frequency, flow_vitality: 45 });
        assert.ok(events.length > 0);
        for (const flow_vitality of [0, 20, 90, 100])
            assert.deepEqual(autoSchedule({ lightning_frequency, flow_vitality }), events, `${lightning_frequency}/${flow_vitality}`);
    }
    const calm = run(started({ ...LIGHTNING, flow_vitality: 20 }), 10);
    const lively = run(started({ ...LIGHTNING, flow_vitality: 90 }), 10);
    assert.notDeepEqual(calm.map(f => f.field), lively.map(f => f.field));
    assert.deepEqual(strikesOf(calm), strikesOf(lively));
});

test('Lightning Frequency applies in place, without a restart, a clear or a burst of strikes', () => {
    const c = started(LIGHTNING);
    const ref = started(LIGHTNING);
    const before = run(c, 10);
    assert.deepEqual(before, run(ref, 10));
    assert.deepEqual(c.applyUserProperties(props({ lightning_frequency: 0 })), { reset: false });
    const silent = run(c, 60);
    assert.deepEqual(strikesOf(silent), []);
    assert.ok(silent.every(frame => !frame.clear));
    c.applyUserProperties(props({ lightning_frequency: 100 }));
    const resumed = run(c, 20);
    assert.ok(resumed.every(frame => frame.strikes.length <= 1));
    // The stream picks up where it paused: the next automatic bolts are the ones the
    // reference would have drawn next, with no catch-up for the silent minute.
    const expected = strikesOf(run(ref, 60)).filter(bolt => bolt.source === 'auto');
    const got = strikesOf(resumed).filter(bolt => bolt.source === 'auto');
    assert.ok(got.length >= 3);
    assert.deepEqual(got, expected.slice(0, got.length));
});

test('a press fires once from the click even at zero vitality and frequency, respecting Mouse Interaction', () => {
    for (const mouse_mode of ['hover-drag', 'drag-only', 'off']) {
        const c = started({ ...LIGHTNING, flow_vitality: 0, lightning_frequency: 0, mouse_mode });
        c.click(0, 1);
        const frame = c.step(0);
        assert.equal(frame.strikes.length, mouse_mode === 'off' ? 0 : 1);
        if (frame.strikes.length) {
            const [bolt] = frame.strikes;
            assert.equal(bolt.source, 'click');
            assert.deepEqual(bolt.paths[0].points[0], [0, 1]);
            assert.ok(bolt.dye > 0 && bolt.push > 0);
        }
        c.pointer({ x: 0.3, y: 0.4, down: true });
        c.pointer({ x: 0.4, y: 0.4, down: true });
        const next = run(c, 1);
        assert.equal(strikesOf(next).length, 0);
        assert.equal(pointerSplats(next).length, mouse_mode === 'off' ? 0 : 1);
    }
});

test('Lightning drops pending presses across pause and loss, preserving the automatic stream', () => {
    const c = started(LIGHTNING);
    const ref = started(LIGHTNING);
    for (const controller of [c, ref]) run(controller, 1);
    c.click(0.3, 0.4);
    c.setPaused(true);
    c.setDocumentHidden(true);
    c.setContextLost(true);
    c.setPaused(false);
    c.click(0.2, 0.1);
    assert.equal(c.contextRestored(), true);
    assert.equal(c.tick(50000), null);
    assert.deepEqual(strikesOf(run(c, 10)), []);
    c.setDocumentHidden(false);
    const restored = c.tick(60000);
    assert.equal(restored.clear, true);
    assert.equal(restored.dt, 0);
    assert.deepEqual(restored.strikes, []);
    const resumed = run(c, 20);
    assert.ok(resumed.every(frame => !frame.clear));
    assert.deepEqual(strikesOf(resumed), strikesOf(run(ref, 20)));
    c.click(0.5, 0.6);
    c.applyUserProperties({ dye_source: 'soft-drops' });
    assert.deepEqual(c.step(0.05), started(TURBULENCE).step(0.05));
    c.applyUserProperties(LIGHTNING);
    assert.deepEqual(run(c, 5), run(started(LIGHTNING), 5));
});

test('Lightning keeps intentional low host frame intervals and jitter on the same solver timeline', () => {
    function replay (hz, fps) {
        const c = started({ ...LIGHTNING, power_mode: 'high' });
        c.applyGeneralProperties({ fps });
        const frames = tickStream(c, jittered(hz, 12));
        return frames.flatMap(({ now, following = [], ...first }) => [first, ...following]);
    }
    const reference = replay(60, 60);
    assert.equal(reference.length, 721);
    for (const fps of [1, 5, 10]) {
        for (const hz of [60, 120, 144]) {
            const actual = replay(hz, fps);
            assert.equal(actual.length, reference.length, `${fps} FPS at ${hz} Hz`);
            assert.deepEqual(actual, reference);
        }
    }
});

test('Lightning redraws immediately on ordinary resume even after a paused DPR change', () => {
    for (const pause of ['setPaused', 'setDocumentHidden']) {
        const c = started(LIGHTNING);
        c.tick(0);
        const before = c.tick(1000 / 60);
        c[pause](true);
        c.applyUserProperties({ power_mode: 'eco' });
        assert.equal(c.tick(3000), null);
        c[pause](false);
        const resume = c.tick(5000);
        assert.ok(resume);
        assert.equal(resume.dt, 0);
        assert.equal(resume.clear, false);
        assert.deepEqual(resume.field, before.field);
        assert.deepEqual(resume.strikes, []);
        assert.equal(c.tick(5016.66), null);
        assert.equal(c.tick(5033.33).following.length, 1);
    }
});

// Exercise the actual solver's draw scheduling without a browser. Record
// point draws into the two fields and the canvas. Pixel checks remain manual.
test('Lightning presents a full flash once even when a host frame spans its entire lifetime', () => {
    const window = {};
    require('node:vm').runInNewContext(fs.readFileSync(path.join(PACKAGE, 'solver.js'), 'utf8'), { window });
    const noop = () => {};
    const draws = [];
    let target, color;
    const gl = {
        drawingBufferWidth: 480, drawingBufferHeight: 300,
        bindFramebuffer (_, fbo) { target = fbo; },
        uniform3fv (_, rgb) { color = rgb[0]; },
        drawArrays () { draws.push({ target, color }); },
        getParameter: () => 256, createBuffer: noop, deleteShader: noop, enable: noop, disable: noop,
        viewport: noop, bindBuffer: noop, bufferData: noop, vertexAttribPointer: noop, blendFunc: noop,
        uniform1i: noop, uniform1f: noop, uniform2f: noop, uniform4fv: noop,
    };
    const buffer = (width, height) => ({ width, height, fbo: width, attach: noop });
    const gpu = {
        gl, ext: { supportLinearFiltering: true }, compileShader: noop, createTextureAsync: noop,
        program: () => ({ bind: noop, uniforms: {} }), bindQuad: noop, blit: noop,
        getResolution: size => ({ width: size, height: size }),
        createFBO: buffer,
        createDoubleFBO: (w, h) => ({ width: w, height: h, read: buffer(w, h), write: buffer(w, h), swap: noop }),
    };
    function firstFlash (fps) {
        const c = started({ ...LIGHTNING, flow_vitality: 0, lightning_frequency: 0 });
        c.applyGeneralProperties({ fps });
        const solver = window.FluidFlow.solver.create(gpu, c.getState().profile);
        function render (ms) {
            const frame = c.tick(ms);
            draws.length = 0;
            for (const cmd of [frame, ...(frame.following || [])]) {
                solver.step(cmd.dt, cmd.field);
                solver.discharge(cmd.strikes);
            }
            solver.flash([1, 1, 1]);
        }
        render(0);
        c.click(0.4, 0.3);
        render(1000 / fps);
        assert.deepEqual(draws.map(d => d.target), [128, 768, null, null]);
        const peak = draws[2].color;
        assert.ok(peak > 0);
        render(1000 / fps + Math.max(50, 1000 / fps));
        if (fps <= 5) assert.equal(draws.length, 0);
        else {
            assert.deepEqual(draws.map(d => d.target), [null, null]);
            assert.ok(draws[0].color > 0 && draws[0].color < peak);
        }
        return peak;
    }
    const peak = firstFlash(60);
    for (const fps of [1, 2, 3, 5, 10, 30]) assert.equal(firstFlash(fps), peak);
});

test('Fluid Storm page shell ignores permanent desktop WebView hidden state once the host connects', () => {
    const vm = require('node:vm');
    const docListeners = {};
    const rafQueue = new Map();
    let nextRaf = 1;
    let stepped = 0;

    const canvas = {
        width: 800,
        height: 500,
        clientWidth: 800,
        clientHeight: 500,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
        addEventListener () {},
    };
    const document = {
        hidden: true,
        readyState: 'complete',
        getElementsByTagName: () => [canvas],
        addEventListener (type, fn) { docListeners[type] = fn; },
    };
    const window = {
        document,
        devicePixelRatio: 1,
        setTimeout: () => 1,
        requestAnimationFrame (fn) {
            const id = nextRaf++;
            rafQueue.set(id, fn);
            return id;
        },
        cancelAnimationFrame (id) { rafQueue.delete(id); },
        addEventListener () {},
    };
    window.window = window;
    window.globalThis = window;

    for (const script of ['host-bridge.js', 'controller.js', 'palettes.js'])
        vm.runInNewContext(fs.readFileSync(path.join(PACKAGE, script), 'utf8'), window);

    window.FluidFlow.gl = {
        create: () => ({
            gl: { drawingBufferWidth: 800, drawingBufferHeight: 500 },
            resizeCanvas: () => false,
        }),
    };
    window.FluidFlow.solver = {
        create: () => ({
            fields: {},
            setQuality () {},
            resize () {},
            clear () {},
            splat () {},
            discharge () {},
            flash () {},
            step () { stepped++; },
        }),
    };
    window.FluidFlow.renderers = {
        create: () => ({ setQuality: () => false, resize () {}, update () {}, render () {} }),
    };

    vm.runInNewContext(fs.readFileSync(path.join(PACKAGE, 'main.js'), 'utf8'), window);
    assert.equal(rafQueue.size, 1);

    docListeners.visibilitychange();
    assert.equal(rafQueue.size, 0);

    window.wallpaperPropertyListener.applyUserProperties({ flow_vitality: { value: 60 } });
    assert.equal(rafQueue.size, 1);
    docListeners.visibilitychange();
    assert.equal(rafQueue.size, 1);

    for (const now of [1000, 1020]) {
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, fn] of entries) fn(now);
    }
    assert.ok(stepped >= 1);
});

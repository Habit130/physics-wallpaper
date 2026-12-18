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
const { createController, PROPERTY_OPTIONS, POWER_PROFILES } = require(path.join(PACKAGE, 'controller.js'));
const { createHostBridge } = require(path.join(PACKAGE, 'host-bridge.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'project.json'), 'utf8'));
const MANIFEST_PROPERTIES = manifest.general.properties;

// ---- the Driving Field descriptor, evaluated as solver.js's force pass does ----
//
// A reading of the descriptor contract documented in controller.js, mirroring
// the GLSL line for line: psi in physical coordinates (shorter axis 1, origin
// at the centre), Dirichlet cell modes and the gyre windowed by
// sin(pi X) sin(pi Y), the sum multiplied by the quintic four-edge envelope,
// and the forcing (texels/s^2) = (d psi/dy, -d psi/dx) by central differences.
// Turbulence's Fourier modes are read the same way (solver.js's
// turbulenceForceProgram).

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
    // Turbulence: Fourier modes in cycles per shorter-axis unit, no cell window.
    for (const m of field.modes || []) {
        const phase = 2 * PI * (m.kx * px + m.ky * py);
        total += m.ar * Math.cos(phase) - m.ai * Math.sin(phase);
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

test('the manifest declares exactly the seven Silk Dye controls, with Power Mode last and no visual_mode', () => {
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES), [
        'color_palette', 'flow_pattern', 'initial_seed', 'flow_vitality', 'auto_rotate', 'mouse_mode', 'power_mode',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].text), [
        'Color Palette', 'Startup / Flow Pattern', 'Initial Seed', 'Flow Vitality', 'Auto-Rotate Interval', 'Mouse Interaction', 'Power Mode',
    ]);
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES).map(name => MANIFEST_PROPERTIES[name].order), [0, 1, 2, 3, 4, 5, 6]);
    assert.ok(!('visual_mode' in MANIFEST_PROPERTIES));
    assert.ok(!('visual_mode' in PROPERTY_OPTIONS));
    assert.ok(!('visual_mode' in createController().getState().settings));
    assert.deepEqual(MANIFEST_PROPERTIES.power_mode, {
        order: 6, text: 'Power Mode', type: 'combo', value: 'balanced',
        options: [
            { label: 'Eco', value: 'eco' },
            { label: 'Balanced', value: 'balanced' },
            { label: 'High', value: 'high' },
        ],
    });
    assert.deepEqual(PROPERTY_OPTIONS.power_mode, ['eco', 'balanced', 'high']);
});

test('the Power Mode profiles are the Stage 3 resource budgets, with Balanced the default', () => {
    assert.deepEqual(POWER_PROFILES, {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, dyeResolution: 512, pressureIterations: 12, bloomResolution: 128, bloomIterations: 4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, dyeResolution: 768, pressureIterations: 16, bloomResolution: 192, bloomIterations: 6 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, dyeResolution: 1024, pressureIterations: 20, bloomResolution: 256, bloomIterations: 8 },
    });
    assert.equal(createController().getState().settings.power_mode, 'balanced');
    assert.deepEqual(createController().getState().profile, POWER_PROFILES.balanced);
});

test('changing power_mode applies live in place: no restart, no clear, the evolution is untouched', () => {
    const reference = started({ initial_seed: 'dusk' });
    run(reference, 20);
    const expected = run(reference, 20);
    for (const mode of ['eco', 'high', 'balanced']) {
        const controller = started({ initial_seed: 'dusk' });
        run(controller, 20);
        assert.deepEqual(controller.applyUserProperties(props({ power_mode: mode })), { reset: false }, mode);
        assert.equal(controller.getState().settings.power_mode, mode);
        assert.deepEqual(controller.getState().profile, POWER_PROFILES[mode], mode);
        const frames = run(controller, 20);
        assert.ok(frames.every(frame => !frame.clear), mode);
        assert.deepEqual(frames, expected, mode);
    }
});

test('an unknown power_mode value is ignored and keeps the active profile', () => {
    const controller = started({ power_mode: 'eco' });
    for (const bad of ['ultra', '', null, 0, 60, true]) {
        assert.deepEqual(controller.applyUserProperties(props({ power_mode: bad })), { reset: false }, String(bad));
        assert.equal(controller.getState().settings.power_mode, 'eco', String(bad));
    }
});

// ---- Power Mode, host frame-rate cap and the pacing gate ----

function effectiveOf (controller) {
    const state = controller.getState();
    return { hostFps: state.hostFps, effectiveFps: state.effectiveFps };
}

test('effective FPS is the lower of the Power Mode cap and the host cap, uncapped only in High with no host cap', () => {
    const cases = [
        // [power_mode, host fps delivery, hostFps, effectiveFps]
        ['eco', null, null, 30],
        ['balanced', null, null, 60],
        ['high', null, null, null],
        ['eco', 20, 20, 20],
        ['eco', 45, 45, 30],
        ['balanced', 20, 20, 20],
        ['balanced', 120, 120, 60],
        ['high', 20, 20, 20],
        ['high', 120, 120, 120],
    ];
    for (const [mode, host, hostFps, effectiveFps] of cases) {
        const controller = started({ power_mode: mode });
        if (host !== null) controller.applyGeneralProperties({ fps: host });
        assert.deepEqual(effectiveOf(controller), { hostFps, effectiveFps }, `${mode} host ${host}`);
        // The profile itself is unchanged by a host cap.
        assert.deepEqual(controller.getState().profile, POWER_PROFILES[mode], mode);
    }
});

test('applyGeneralProperties takes a bare, wrapped or numeric-string fps and returns the resolved caps', () => {
    const controller = createController();
    assert.deepEqual(controller.applyGeneralProperties({ fps: 20 }), { hostFps: 20, effectiveFps: 20 });
    assert.deepEqual(controller.applyGeneralProperties({ fps: { value: 25 } }), { hostFps: 25, effectiveFps: 25 });
    assert.deepEqual(controller.applyGeneralProperties({ fps: '40' }), { hostFps: 40, effectiveFps: 40 });
    // A later general delivery without an fps change (e.g. a language change) keeps the cap.
    assert.deepEqual(controller.applyGeneralProperties({ language: 'en-us' }), { hostFps: 40, effectiveFps: 40 });
});

test('an invalid or missing host fps is ignored and keeps the previous cap', () => {
    const controller = createController();
    controller.applyGeneralProperties({ fps: 20 });
    const ignored = [
        {}, { language: 'zh-cn' }, { fps: -5 }, { fps: 'abc' }, { fps: NaN }, { fps: Infinity },
        { fps: true }, { fps: {} }, { fps: [] }, null, undefined, 20, '20',
    ];
    for (const delivery of ignored) {
        controller.applyGeneralProperties(delivery);
        assert.deepEqual(effectiveOf(controller), { hostFps: 20, effectiveFps: 20 }, JSON.stringify(delivery));
    }
});

test('a disabled host fps (0, false or null) clears the host cap back to the Power Mode cap', () => {
    for (const disabled of [0, false, null, { value: 0 }]) {
        const controller = createController();
        controller.applyGeneralProperties({ fps: 20 });
        assert.deepEqual(controller.applyGeneralProperties({ fps: disabled }),
            { hostFps: null, effectiveFps: 60 }, JSON.stringify(disabled));
    }
    const eco = started({ power_mode: 'eco' });
    eco.applyGeneralProperties({ fps: 20 });
    assert.deepEqual(eco.applyGeneralProperties({ fps: 0 }), { hostFps: null, effectiveFps: 30 });
});

// Feeds `timestamps` (ms) through tick() and collects the frames it steps.
function tickStream (controller, timestamps) {
    const stepped = [];
    for (const now of timestamps) {
        const frame = controller.tick(now);
        if (frame) stepped.push(Object.assign({ now }, frame));
    }
    return stepped;
}

const streamAt = (hz, seconds) => Array.from({ length: Math.round(hz * seconds) + 1 }, (_, i) => i * 1000 / hz);

// Deterministic vsync jitter within the ±1.5 ms WebKit/Chrome band.
const JITTER = [1.2, -1.1, 0.6, -1.4, 0.9, -0.7, 1.4, -1.2, 0.3, -0.4];
const jittered = (hz, seconds) =>
    streamAt(hz, seconds).map((now, i) => now + (i === 0 ? 0 : JITTER[i % JITTER.length]));

test('tick steps every frame at an exact 60 Hz vsync in Balanced, the first frame with dt 0', () => {
    const timestamps = streamAt(60, 2);
    const stepped = tickStream(createController(), timestamps);
    assert.equal(stepped.length, timestamps.length);
    assert.equal(stepped[0].dt, 0);
    assert.ok(stepped.slice(1).every(frame => Math.abs(frame.dt - 1 / 60) < 1e-9), 'dt is one frame');
    assert.deepEqual(Object.keys(stepped[0]).sort(), ['clear', 'dt', 'field', 'now', 'splats']);
});

test('tick never drops alternate frames under jittered 60 Hz vsync in Balanced', () => {
    const timestamps = jittered(60, 3);
    const stepped = tickStream(createController(), timestamps);
    // A naive elapsed >= interval gate collapses this stream to about 30 FPS.
    assert.equal(stepped.length, timestamps.length);
    assert.ok(stepped.slice(1).every(frame => frame.dt > 0.012 && frame.dt < 0.02), 'dt tracks the jittered cadence');
});

test('tick caps a jittered 120 Hz stream at about 60 FPS in Balanced, with no 30 FPS collapse', () => {
    const stepped = tickStream(createController(), jittered(120, 2));
    assert.ok(stepped.length >= 115 && stepped.length <= 125, `steps ${stepped.length} in 2 s`);
    for (let i = 1; i < stepped.length; i++)
        assert.ok(stepped[i].now - stepped[i - 1].now >= 14, 'stepped frames stay a frame apart');
});

test('tick runs Eco at about 30 FPS on both 60 Hz and jittered 120 Hz streams, with no pointer ever moving', () => {
    for (const timestamps of [streamAt(60, 3), jittered(120, 3)]) {
        const stepped = tickStream(started({ power_mode: 'eco' }), timestamps);
        assert.ok(stepped.length >= 86 && stepped.length <= 96, `steps ${stepped.length} in 3 s`);
    }
});

test('tick is uncapped in High: every jittered 120 Hz frame steps', () => {
    const timestamps = jittered(120, 2);
    const stepped = tickStream(started({ power_mode: 'high' }), timestamps);
    assert.equal(stepped.length, timestamps.length);
    assert.ok(Math.abs(stepped[1].dt - 1 / 120) < 0.002, 'dt is one 120 Hz frame');
});

test('a host cap of 120 FPS in High tolerates jittered 120 Hz vsync without skipping frames', () => {
    const controller = started({ power_mode: 'high' });
    controller.applyGeneralProperties({ fps: 120 });
    const timestamps = jittered(120, 3);
    assert.equal(tickStream(controller, timestamps).length, timestamps.length);
});

test('a host cap of 20 FPS throttles Balanced to about 20 FPS and dt never exceeds 1/30 s', () => {
    const controller = createController();
    controller.applyGeneralProperties({ fps: 20 });
    const stepped = tickStream(controller, jittered(60, 5));
    assert.ok(stepped.length >= 96 && stepped.length <= 106, `steps ${stepped.length} in 5 s`);
    assert.ok(stepped.slice(1).every(frame => Math.abs(frame.dt - 1 / 30) < 1e-9), 'dt clamped at the 1/30 s bound');
});

test('changing Power Mode or the host cap re-times the gate from the last stepped frame', () => {
    const controller = createController();
    assert.equal(tickStream(controller, streamAt(60, 1)).length, 61);
    controller.applyUserProperties(props({ power_mode: 'eco' }));
    const eco = [];
    for (let i = 61; i <= 180; i++) {
        const frame = controller.tick(i * 1000 / 60);
        if (frame) eco.push(frame);
    }
    assert.ok(eco.length >= 55 && eco.length <= 65, `Eco steps ${eco.length} in 2 s`);
    controller.applyUserProperties(props({ power_mode: 'high' }));
    controller.applyGeneralProperties({ fps: 10 });
    const hostCapped = [];
    for (let i = 181; i <= 300; i++) {
        const frame = controller.tick(i * 1000 / 60);
        if (frame) hostCapped.push(frame);
    }
    assert.ok(hostCapped.length >= 17 && hostCapped.length <= 23, `host-capped steps ${hostCapped.length} in 2 s`);
});

test('tick ignores a non-finite timestamp and a backwards clock re-anchors with dt 0', () => {
    const controller = createController();
    assert.equal(controller.tick(NaN), null);
    assert.equal(controller.tick('soon'), null);
    assert.equal(controller.tick(0).dt, 0);
    assert.ok(controller.tick(1000 / 60));
    const reanchored = controller.tick(0);
    assert.ok(reanchored && reanchored.dt === 0, 'a backwards clock steps once with no time jump');
    assert.ok(Math.abs(controller.tick(1000 / 60).dt - 1 / 60) < 1e-9, 'then the cadence resumes');
});

// ---- combined pause: host pause, document hidden, context lost ----

function pauseState (controller) {
    const state = controller.getState();
    return {
        paused: state.paused, hostPaused: state.hostPaused,
        documentHidden: state.documentHidden, contextLost: state.contextLost,
    };
}

test('the effective pause is hostPaused OR documentHidden OR contextLost, under every combination', () => {
    const controller = createController();
    assert.deepEqual(pauseState(controller),
        { paused: false, hostPaused: false, documentHidden: false, contextLost: false });
    assert.equal(controller.setPaused(true), true);
    assert.equal(controller.tick(10000), null);
    assert.equal(controller.setDocumentHidden(true), true);
    assert.equal(controller.setPaused(false), true, 'hidden alone still pauses');
    assert.equal(controller.tick(20000), null);
    assert.equal(controller.setContextLost(true), true);
    assert.equal(controller.setDocumentHidden(false), true, 'context loss alone still pauses');
    assert.equal(controller.tick(30000), null);
    assert.equal(controller.setContextLost(false), false, 'resume once every source clears');
    const resumed = controller.tick(40000);
    assert.ok(resumed && resumed.dt === 0, 'the first resumed frame steps with dt 0, no time jump');

    for (const setter of ['setPaused', 'setDocumentHidden', 'setContextLost']) {
        const single = createController();
        assert.equal(single[setter](true), true, setter);
        assert.equal(single.tick(1000), null, setter);
        assert.equal(single[setter](false), false, setter);
        assert.ok(single.tick(2000), setter + ' resumes');
    }
});

test('stepping while paused advances no clock at all: the evolution resumes exactly where it froze', () => {
    const reference = started({ initial_seed: 'dusk' });
    const expected = run(reference, 10);

    const controller = started({ initial_seed: 'dusk' });
    const before = run(controller, 5);
    assert.deepEqual(before, expected.slice(0, before.length));
    controller.setPaused(true);
    const attempts = run(controller, 10);
    assert.ok(attempts.every(frame => frame.clear === false && frame.splats.length === 0 &&
        frame.field.primitives.length === 0), 'paused steps are empty no-ops');
    for (let now = 60000; now < 120000; now += 1000 / 60)
        assert.equal(controller.tick(now), null, 'paused ticks never step');
    controller.setDocumentHidden(true);
    controller.setPaused(false);
    assert.ok(run(controller, 1).every(frame => frame.field.primitives.length === 0),
        'still frozen while hidden');
    controller.setDocumentHidden(false);
    assert.deepEqual(run(controller, 5), expected.slice(before.length));
});

test('the Auto-Rotate clock freezes while paused and does not jump on resume', () => {
    const controller = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    const first = controller.getState().preset;
    run(controller, 590, 0.1);
    controller.setPaused(true);
    for (let i = 0; i < 1200; i++) controller.step(0.1);   // 120 s of would-be rotation time
    controller.setPaused(false);
    run(controller, 5, 0.1);
    assert.equal(controller.getState().preset, first);
    assert.equal(controller.getState().nextPreset, null, '595 simulated seconds: no rotation yet');
    run(controller, 15, 0.1);
    assert.ok(controller.getState().nextPreset, 'rotation starts on simulated time, just after 600 s');
});

test('pausing clears queued pointer splats and a stroke made while paused is ignored', () => {
    const controller = started({ flow_pattern: 'orbital-ring-current', initial_seed: 'dusk' });
    run(controller, 1);
    stroke(controller, [[0.4, 0.5], [0.42, 0.5]]);        // queued, not yet stepped
    controller.setPaused(true);
    controller.setPaused(false);
    assert.equal(pointerSplats([controller.step(1 / 60)]).length, 0, 'the queued stroke is gone');
    stroke(controller, [[0.42, 0.5], [0.44, 0.5]]);
    assert.ok(pointerSplats([controller.step(1 / 60)]).length > 0, 'a fresh stroke after resume stirs');

    const blank = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    run(blank, 1);
    blank.setDocumentHidden(true);
    stroke(blank, [[0.3, 0.4], [0.33, 0.41]]);
    blank.setDocumentHidden(false);
    const frames = run(blank, 2);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0, 'no splat leaks out of the pause');
    assert.equal(blank.getState().dormant, true, 'Blank Start is not woken by a paused stroke');
    stroke(blank, [[0.33, 0.41], [0.35, 0.42]]);
    run(blank, 1);
    assert.equal(blank.getState().dormant, false, 'a fresh stroke after resume wakes it');
});

test('visible Flow Vitality 0 is not pause: it ticks at cadence and the pointer still stirs', () => {
    const controller = started({ flow_vitality: 0, initial_seed: 'dusk' });
    assert.deepEqual(pauseState(controller),
        { paused: false, hostPaused: false, documentHidden: false, contextLost: false });
    assert.equal(controller.getState().effectiveFps, 60);
    const stepped = tickStream(controller, streamAt(60, 2));
    assert.equal(stepped.length, 121, 'vitality 0 still steps every frame');
    assert.ok(stepped.every(frame => frame.field.primitives.length === 0));
    stroke(controller, [[0.4, 0.5], [0.42, 0.5]]);
    const stirred = controller.tick(2000 + 1000 / 60);
    assert.ok(pointerSplats([stirred]).length > 0, 'pointer stirring works at vitality 0');
    controller.setPaused(true);
    assert.equal(controller.tick(5000), null, 'a real pause still halts vitality 0');
    controller.setPaused(false);
    assert.equal(controller.tick(6000).dt, 0, 'and resumes with a reset clock');
});

test('a paused step does not consume the pending restart clear', () => {
    const controller = createController();
    controller.setPaused(true);
    assert.equal(controller.step(1 / 60).clear, false);
    controller.setPaused(false);
    assert.equal(controller.step(1 / 60).clear, true);
    assert.equal(controller.step(1 / 60).clear, false);
});

// ---- WebGL context loss and silent recovery (the controller half) ----

test('context loss halts stepping; restoration clears once, resets the gate and continues the same evolution', () => {
    const settings = { initial_seed: 'dusk', color_palette: 'aurora', flow_pattern: 'orbital-ring-current', power_mode: 'eco' };
    const reference = started(settings);
    const expected = run(reference, 10);

    const controller = started(settings);
    run(controller, 5);
    stroke(controller, [[0.4, 0.5], [0.42, 0.5]]);        // queued before the loss
    assert.equal(controller.setContextLost(true), true);
    assert.equal(controller.tick(60000), null);
    assert.ok(run(controller, 5).every(frame => frame.field.primitives.length === 0 && !frame.clear));

    assert.equal(controller.contextRestored(), true);
    assert.equal(controller.getState().contextLost, false);
    assert.deepEqual(controller.getState().settings, Object.assign({}, MANIFEST_DEFAULTS, settings));
    assert.equal(controller.getState().seed, reference.getState().seed);
    assert.equal(controller.getState().preset, reference.getState().preset);

    const restored = controller.step(1 / 60);
    assert.equal(restored.clear, true, 'the GPU fields are cleared once on recovery');
    assert.deepEqual(restored.field, expected[300].field, 'the evolution continues, it does not restart');
    assert.equal(pointerSplats([restored]).length, 0, 'no stale pointer splat survives the loss');
    assert.ok(restored.splats.filter(splat => splat.source === 'drop').length >= 4, 'startup drops re-seed the dye');
    assert.equal(controller.step(1 / 60).clear, false);
});

test('the first tick after restoration steps with dt 0 and clears, then the cadence resumes', () => {
    const controller = createController();
    tickStream(controller, streamAt(60, 1));
    controller.setContextLost(true);
    assert.equal(controller.tick(60000), null);
    assert.equal(controller.contextRestored(), true);
    const first = controller.tick(120000);
    assert.ok(first && first.dt === 0 && first.clear === true);
    const second = controller.tick(120000 + 1000 / 60);
    assert.ok(second && Math.abs(second.dt - 1 / 60) < 1e-9 && second.clear === false);
});

test('restoration preserves unawakened Blank Start dormancy, and an awakened Blank Start keeps driving', () => {
    const blank = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    run(blank, 2);
    blank.setContextLost(true);
    run(blank, 2);
    assert.equal(blank.contextRestored(), true);
    const cleared = blank.step(1 / 60);
    assert.equal(cleared.clear, true);
    assert.equal(cleared.field.primitives.length, 0);
    assert.equal(cleared.splats.length, 0);
    assert.equal(blank.getState().dormant, true, 'still dormant, still dark');
    stroke(blank, [[0.3, 0.4], [0.33, 0.41]]);
    run(blank, 2);
    assert.equal(blank.getState().dormant, false, 'a fresh stroke still wakes it');

    const awake = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    run(awake, 2);
    stroke(awake, [[0.3, 0.4], [0.33, 0.41]]);
    run(awake, 10);
    awake.setContextLost(true);
    assert.equal(awake.contextRestored(), true);
    const resumed = awake.step(1 / 60);
    assert.equal(resumed.clear, true);
    assert.equal(awake.getState().dormant, false);
    assert.ok(resumed.field.primitives.length > 0, 'the woken field drives on after the clear');
});

test('restoring while another pause source is active stays paused and keeps the recovery clear pending', () => {
    const controller = createController();
    run(controller, 1);
    controller.setPaused(true);
    controller.setContextLost(true);
    assert.equal(controller.contextRestored(), true);
    assert.deepEqual(pauseState(controller),
        { paused: true, hostPaused: true, documentHidden: false, contextLost: false });
    assert.equal(controller.tick(60000), null);
    assert.equal(controller.step(1 / 60).clear, false, 'the clear is not consumed while paused');
    controller.setPaused(false);
    const first = controller.tick(120000);
    assert.ok(first && first.dt === 0 && first.clear === true, 'recovery clears on the first resumed frame');
});

test('contextRestored without a loss is a no-op: no spurious clear and no gate reset', () => {
    const controller = createController();
    assert.ok(controller.tick(0));
    assert.ok(controller.tick(1000 / 60));
    assert.equal(controller.contextRestored(), false);
    const next = controller.tick(2000 / 60);
    assert.ok(next && Math.abs(next.dt - 1 / 60) < 1e-9 && next.clear === false);

    const twice = createController();
    run(twice, 1);
    twice.setContextLost(true);
    assert.equal(twice.contextRestored(), true);
    assert.equal(twice.contextRestored(), false);
    assert.equal(twice.step(1 / 60).clear, true);
    assert.equal(twice.step(1 / 60).clear, false);
});

// ---- host bridge: pre-connect buffering in arrival order ----

test('deliveries before connect are buffered and replayed in arrival order across all three event types', () => {
    const bridge = createHostBridge();
    const seen = [];
    bridge.listener.applyUserProperties({ color_palette: { value: 'aurora' } });
    bridge.listener.applyGeneralProperties({ fps: 20 });
    bridge.listener.setPaused(true);
    bridge.listener.applyUserProperties({ power_mode: { value: 'eco' } });
    bridge.listener.applyGeneralProperties({ fps: 30 });
    bridge.listener.setPaused(false);
    assert.deepEqual(seen, [], 'nothing is delivered before connect');
    bridge.connect({
        applyUserProperties: properties => seen.push(['user', properties]),
        applyGeneralProperties: properties => seen.push(['general', properties]),
        setPaused: paused => seen.push(['paused', paused]),
    });
    assert.deepEqual(seen, [
        ['user', { color_palette: { value: 'aurora' } }],
        ['general', { fps: 20 }],
        ['paused', true],
        ['user', { power_mode: { value: 'eco' } }],
        ['general', { fps: 30 }],
        ['paused', false],
    ]);
});

test('after connect, deliveries go straight to their handlers in order; a missing handler drops its events', () => {
    const bridge = createHostBridge();
    const seen = [];
    bridge.connect({ applyUserProperties: properties => seen.push(properties) });
    bridge.listener.applyGeneralProperties({ fps: 20 });   // no handler: dropped, no throw
    bridge.listener.setPaused(true);                       // no handler: dropped, no throw
    bridge.listener.applyUserProperties({ power_mode: { value: 'high' } });
    assert.deepEqual(seen, [{ power_mode: { value: 'high' } }]);
});

test('delivered is false until the first user-properties delivery, whenever it arrives', () => {
    const bridge = createHostBridge();
    assert.equal(bridge.delivered, false);
    bridge.listener.applyGeneralProperties({ fps: 20 });
    bridge.listener.setPaused(true);
    assert.equal(bridge.delivered, false);
    bridge.listener.applyUserProperties({});
    assert.equal(bridge.delivered, true, 'a buffered delivery already counts');
});

test('each bridge buffers independently', () => {
    const a = createHostBridge();
    const b = createHostBridge();
    a.listener.setPaused(true);
    const seenA = [];
    const seenB = [];
    a.connect({ setPaused: paused => seenA.push(paused) });
    b.connect({ setPaused: paused => seenB.push(paused) });
    assert.deepEqual(seenA, [true]);
    assert.deepEqual(seenB, []);
});

test('wired to a controller, buffered general/pause/user deliveries apply in order on connect', () => {
    const controller = createController();
    const bridge = createHostBridge();
    bridge.listener.setPaused(true);
    bridge.listener.applyUserProperties({ power_mode: { value: 'eco' } });
    bridge.listener.applyGeneralProperties({ fps: 20 });
    // Before connect the controller is untouched.
    assert.equal(controller.getState().settings.power_mode, 'balanced');
    assert.equal(controller.getState().paused, false);
    bridge.connect({
        applyUserProperties: properties => controller.applyUserProperties(properties),
        applyGeneralProperties: properties => controller.applyGeneralProperties(properties),
        setPaused: paused => controller.setPaused(paused),
    });
    const state = controller.getState();
    assert.equal(state.settings.power_mode, 'eco');
    assert.equal(state.hostFps, 20);
    assert.equal(state.effectiveFps, 20);
    assert.equal(state.paused, true);
    bridge.listener.setPaused(false);
    assert.equal(controller.getState().paused, false);
    assert.ok(controller.tick(0), 'resumed and stepping');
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

// The five cyclic presets: every pattern but Random Cycle, Blank Start, Turbulence and Lightning.
const PRESETS = PROPERTY_OPTIONS.flow_pattern.filter(id => !['random-cycle', 'blank-start', 'turbulence', 'lightning'].includes(id));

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

test('cyclic patterns never push with automatic dye, only Lightning discharges may couple dye and momentum', () => {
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
        ['auto_rotate', '30m'], ['mouse_mode', 'drag-only'], ['power_mode', 'eco'],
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

// ---- Turbulence: band-limited stochastic forcing ----

const TURBULENCE = { flow_pattern: 'turbulence', initial_seed: 'dusk' };
const TURBULENCE_RMS = 900;   // RMS forcing at the default vitality, texels/s^2

// Mean-square forcing over the interior, clear of the 0.12 envelope band.
function interiorMeanSquare (field, aspect = 1.6, n = 12) {
    let sum = 0;
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const [fx, fy] = forcing(field, 0.1 + 0.8 * (i + 0.5) / n, 0.15 + 0.7 * (j + 0.5) / n, aspect);
            sum += fx * fx + fy * fy;
        }
    return sum / (n * n);
}

test('Turbulence and Lightning are offered separately, outside Random Cycle', () => {
    assert.deepEqual(PROPERTY_OPTIONS.flow_pattern.slice(-2), ['turbulence', 'lightning']);
    assert.deepEqual(MANIFEST_PROPERTIES.flow_pattern.options.slice(-2), [
        { label: 'Turbulence', value: 'turbulence' },
        { label: 'Lightning', value: 'lightning' },
    ]);
    assert.deepEqual(require(path.join(PACKAGE, 'controller.js')).PRESETS, PRESETS);
    const chosen = new Set();
    for (let i = 0; i < 60; i++) {
        const controller = started({ initial_seed: 'seed-' + i, auto_rotate: '10m' });
        chosen.add(controller.getState().preset);
        if (i < 6) {
            for (let k = 0; k < 5; k++) {
                run(controller, 11 * MINUTE, 0.5);
                chosen.add(controller.getState().preset);
            }
        }
    }
    assert.ok(!chosen.has('turbulence'));
    assert.ok(!chosen.has('lightning'));
});

test('each Turbulence step carries the regime and at most 20 finite Fourier modes, and no primitives', () => {
    const controller = started(TURBULENCE);
    assert.equal(controller.getState().preset, 'turbulence');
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

test('choosing Turbulence, or leaving it, restarts once and clears', () => {
    for (const [from, to] of [['random-cycle', 'turbulence'], ['turbulence', 'twin-vortex-orbit'], ['turbulence', 'blank-start']]) {
        const controller = started({ flow_pattern: from, initial_seed: 'dusk' });
        run(controller, 5);
        assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: to })), { reset: true }, `${from} -> ${to}`);
        const frames = run(controller, 2);
        assert.equal(frames[0].clear, true);
        assert.ok(frames.slice(1).every(frame => !frame.clear));
        assert.equal(frames[1].field.regime, to === 'turbulence' ? 'turbulence' : undefined);
    }
});

test('the same seed replays the Turbulence forcing; different seeds diverge', () => {
    assert.deepEqual(run(started(TURBULENCE), 20), run(started(TURBULENCE), 20));
    const a = run(started(TURBULENCE), 5).pop().field;
    const b = run(started({ flow_pattern: 'turbulence', initial_seed: 'dawn' }), 5).pop().field;
    assert.ok(Math.abs(correlation(sampleGrid(a), sampleGrid(b))) < 0.5);
    const fresh = [0.11, 0.62];
    const first = run(started({ flow_pattern: 'turbulence' }, { entropy: () => fresh.shift() }), 5);
    const second = run(started({ flow_pattern: 'turbulence' }, { entropy: () => 0.93 }), 5);
    assert.notDeepEqual(first, second);
});

test('the Turbulence forcing depends on field time only, not on the frame rate', () => {
    const at = dt => {
        const controller = started(TURBULENCE);
        return run(controller, 30, dt).pop().field.modes;
    };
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
    const samples = [];   // every 0.5 s over 15 minutes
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
    // No loop with any period from 20 s to 5 minutes.
    for (let lag = 40; lag <= 600; lag += 4) {
        let sum = 0;
        for (let i = 0; i + lag < samples.length; i++) sum += relativeDistance(samples[i], samples[i + lag]);
        const mean = sum / (samples.length - lag);
        assert.ok(mean > 0.5, `repeats every ${lag / 2} s (mean distance ${mean.toFixed(3)})`);
    }
});

test('Turbulence differs from every cyclic preset', () => {
    for (const seed of ['dusk', 'dawn']) {
        for (const t of [5, 60]) {
            const turbulent = snapshot('turbulence', t, seed);
            for (const preset of PRESETS)
                assert.ok(Math.abs(correlation(turbulent, snapshot(preset, t, seed))) < 0.8, `${preset} (seed ${seed}, t ${t})`);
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
                // Inside Turbulence's wider 0.2 envelope band.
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
        // The envelope's gradient adds to a random field that peaks anywhere
        // now and then, so the band's rare peaks may pass the interior's
        // slightly (about 1.1x over two minutes); on average it is clearly
        // calmer, with no jet along any wall.
        assert.ok(band < 1.25 * interior, `aspect ${aspect}: band ${band.toFixed(0)}, interior ${interior.toFixed(0)}`);
        const ratio = Math.sqrt((bandSquare / bandCount) / (innerSquare / innerCount));
        assert.ok(ratio < 0.8, `aspect ${aspect}: band RMS ${ratio.toFixed(2)} of the interior's`);
    }
});

test('Turbulence keeps sparse soft dye drops with no push, and the pointer stirs as in every pattern', () => {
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
    assert.equal(lost.getState().preset, 'turbulence');

    const switched = started(TURBULENCE);
    run(switched, 5);
    assert.deepEqual(switched.applyUserProperties(props({ power_mode: 'eco' })), { reset: false });
    assert.deepEqual(run(switched, 5), expected.slice(300));
});

test('Turbulence drops carry twice the preset dye, placed and timed exactly as in the presets', () => {
    // Filaments read darker than the presets' smooth dye; twice the dye
    // levels the on-screen brightness (habit-visible look, measured in the
    // browser). Placement, size, hue and timing draw the same numbers.
    const turbulent = dropsOf(run(started(TURBULENCE), 30), 1 / 60);
    const preset = dropsOf(run(started({ flow_pattern: 'twin-vortex-orbit', initial_seed: 'dusk' }), 30), 1 / 60);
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

const LIGHTNING = { flow_pattern: 'lightning', initial_seed: 'dusk' };
const strikesOf = frames => frames.flatMap(frame => frame.strikes || []);

test('Lightning preserves the exact Turbulence background and adds one-shot coupled paths', () => {
    for (const aspect of [1.6, 0.625]) {
        const controller = started(LIGHTNING);
        const plain = started(TURBULENCE);
        controller.setAspect(aspect);
        plain.setAspect(aspect);
        assert.equal(controller.getState().preset, 'lightning');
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
            for (const path of bolt.paths) {
                assert.ok(path.gain > 0 && path.gain <= 1);
                assert.ok(path.points.flat().every(v => Number.isFinite(v) && v >= 0 && v <= 1));
                const [x, y] = path.points[0];
                const [u, v] = path.points.at(-1);
                assert.ok(path.points.some(([a, b]) => Math.abs((a - x) * (v - y) - (b - y) * (u - x)) > 1e-5));
                if (path !== trunk) {
                    assert.ok(path.gain < trunk.gain);
                    assert.ok(trunk.points.some(([a, b]) => a === x && b === y));
                }
            }
        }
        assert.ok(shots.length >= 4);
    }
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

test('Lightning automatic timing scales with vitality, independently of clicks and step size', () => {
    function schedule (vitality, dt, click = false, seed = 'dusk') {
        const c = started({ ...LIGHTNING, initial_seed: seed, flow_vitality: vitality });
        const events = [];
        for (let i = 1; i <= Math.round(60 / dt); i++) {
            if (click && i % 100 === 0) c.click(0.4, 0.7);
            for (const bolt of c.step(dt).strikes)
                if (bolt.source === 'auto') events.push({ time: i * dt, bolt });
        }
        return events;
    }
    const normal = schedule(45, 1 / 60);
    assert.ok(normal.length > 5);
    assert.deepEqual(schedule(0, 0.1), []);
    assert.deepEqual(schedule(45, 1 / 60, true), normal);
    assert.notDeepEqual(schedule(45, 1 / 60, false, 'storm'), normal);
    for (const rate of [30, 120]) {
        const replay = schedule(45, 1 / rate);
        assert.equal(replay.length, normal.length);
        replay.forEach(({ time, bolt }, i) => {
            assert.deepEqual(bolt, normal[i].bolt);
            assert.ok(Math.abs(time - normal[i].time) <= 1 / 30);
        });
    }
    const fast = schedule(90, 1 / 60);
    assert.ok(fast.length > normal.length);
    normal.forEach(({ time, bolt }, i) => {
        assert.deepEqual(fast[i].bolt, bolt);
        assert.ok(Math.abs(time / 2 - fast[i].time) < 1 / 60);
    });
});

test('a press fires once from the click even at zero vitality, respecting Mouse Interaction', () => {
    for (const mouse_mode of ['hover-drag', 'drag-only', 'off']) {
        const c = started({ ...LIGHTNING, flow_vitality: 0, mouse_mode });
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
    c.applyUserProperties({ flow_pattern: 'turbulence' });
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
        const c = started({ ...LIGHTNING, flow_vitality: 0 });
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
        // At <=5 FPS the second picture is already past the physical pulse.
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

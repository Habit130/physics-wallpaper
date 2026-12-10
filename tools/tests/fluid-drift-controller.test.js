'use strict';

// Behaviour of the Fluid Drift Simulation State Controller, through its public
// interface only: step(dt) -> { clear, layout, field, splats, medium }, tick,
// measure, pointer, setAspect, applyUserProperties, applyGeneralProperties,
// the pause setters, contextRestored and getState; plus the host bridge.
// Run: node --test tools/tests/fluid-drift-controller.test.js
//
// Expected values for the marbling medium come from the parameter table habit
// accepted in ticket #18's completion comment, written here as literals.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-drift');
const { createController, PROPERTY_OPTIONS, SLIDERS, POWER_PROFILES } = require(path.join(PACKAGE, 'controller.js'));
const { createHostBridge } = require(path.join(PACKAGE, 'host-bridge.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'project.json'), 'utf8'));
const MANIFEST_PROPERTIES = manifest.general.properties;
const MANIFEST_DEFAULTS = Object.fromEntries(
    Object.entries(MANIFEST_PROPERTIES).map(([name, property]) => [name, property.value]));

// Wallpaper Engine's payload shape: { name: { value } }.
function props (values) {
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }]));
}

// ---- manifest parity ----

test('the manifest declares the ten Fluid Drift controls in the accepted order, with Power Mode last', () => {
    assert.deepEqual(Object.keys(MANIFEST_PROPERTIES), [
        'color_palette', 'flow_pattern', 'initial_seed', 'flow_vitality', 'auto_rotate',
        'mouse_mode', 'coverage_density', 'pigment_mix', 'viscosity_contrast', 'power_mode',
    ]);
    assert.deepEqual(Object.values(MANIFEST_PROPERTIES).map(p => p.text), [
        'Color Palette', 'Flow Pattern', 'Initial Seed', 'Flow Vitality', 'Auto-Rotate Interval',
        'Mouse Interaction', 'Coverage Density', 'Pigment Mix', 'Viscosity Contrast', 'Power Mode',
    ]);
    assert.deepEqual(Object.values(MANIFEST_PROPERTIES).map(p => p.order), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(MANIFEST_PROPERTIES.power_mode, {
        order: 9, text: 'Power Mode', type: 'combo', value: 'balanced',
        options: [
            { label: 'Eco', value: 'eco' },
            { label: 'Balanced', value: 'balanced' },
            { label: 'High', value: 'high' },
        ],
    });
    assert.deepEqual(PROPERTY_OPTIONS.power_mode, ['eco', 'balanced', 'high']);
});

test('the manifest carries the accepted defaults and ranges', () => {
    assert.deepEqual(MANIFEST_DEFAULTS, {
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
    });
    const range = name => [MANIFEST_PROPERTIES[name].min, MANIFEST_PROPERTIES[name].max];
    assert.deepEqual(range('flow_vitality'), [0, 100]);
    assert.deepEqual(range('coverage_density'), [20, 85]);
    assert.deepEqual(range('pigment_mix'), [20, 80]);
    assert.deepEqual(range('viscosity_contrast'), [0, 100]);
});

test('every manifest default is the controller default', () => {
    const settings = createController().getState().settings;
    assert.deepEqual(settings, MANIFEST_DEFAULTS);
});

test('every manifest combo offers exactly the values the controller accepts', () => {
    const combos = Object.keys(MANIFEST_PROPERTIES).filter(name => MANIFEST_PROPERTIES[name].type === 'combo');
    assert.deepEqual(combos.sort(), Object.keys(PROPERTY_OPTIONS).sort());
    for (const name of combos)
        assert.deepEqual(MANIFEST_PROPERTIES[name].options.map(option => option.value), PROPERTY_OPTIONS[name], name);
});

test('every manifest slider range is the range the controller clamps to', () => {
    const sliders = Object.keys(MANIFEST_PROPERTIES).filter(name => MANIFEST_PROPERTIES[name].type === 'slider');
    assert.deepEqual(sliders.sort(), Object.keys(SLIDERS).sort());
    for (const name of sliders) {
        const property = MANIFEST_PROPERTIES[name];
        assert.deepEqual(SLIDERS[name], [property.min, property.max], name);
        const controller = createController();
        controller.applyUserProperties(props({ [name]: property.max + 1000 }));
        assert.equal(controller.getState().settings[name], property.max, name);
        controller.applyUserProperties(props({ [name]: property.min - 1000 }));
        assert.equal(controller.getState().settings[name], property.min, name);
    }
});

test('the Power Mode profiles are the Stage 3 resource budgets, with Balanced the default', () => {
    assert.deepEqual(POWER_PROFILES, {
        eco: { fpsCap: 30, maxDpr: 1.0, simResolution: 96, pressureIterations: 12, phaseScale: 0.42, phaseMin: 320, phaseMax: 640, preferFloatPhase: false, readSeconds: 0.4 },
        balanced: { fpsCap: 60, maxDpr: 1.5, simResolution: 128, pressureIterations: 16, phaseScale: 0.50, phaseMin: 400, phaseMax: 768, preferFloatPhase: false, readSeconds: 0.3 },
        high: { fpsCap: null, maxDpr: null, simResolution: 128, pressureIterations: 20, phaseScale: 0.55, phaseMin: 448, phaseMax: 960, preferFloatPhase: true, readSeconds: 0.2 },
    });
    assert.equal(createController().getState().settings.power_mode, 'balanced');
    assert.deepEqual(createController().getState().profile, POWER_PROFILES.balanced);
});

test('changing power_mode applies live in place: no restart, no clear, the marbling evolution is untouched', () => {
    const reference = started({ initial_seed: 'dusk' });
    run(reference, 10);
    const expected = run(reference, 10);
    for (const mode of ['eco', 'high', 'balanced']) {
        const controller = started({ initial_seed: 'dusk' });
        run(controller, 10);
        assert.deepEqual(controller.applyUserProperties(props({ power_mode: mode })), { reset: false }, mode);
        assert.equal(controller.getState().settings.power_mode, mode);
        assert.deepEqual(controller.getState().profile, POWER_PROFILES[mode], mode);
        const frames = run(controller, 10);
        assert.ok(frames.every(frame => !frame.clear && frame.layout === null), mode);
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
    assert.equal(stepped[0].clear, true, 'the first tick carries the start clear');
    assert.ok(stepped[0].layout, 'and the seeded layout');
    assert.ok(stepped.slice(1).every(frame => Math.abs(frame.dt - 1 / 60) < 1e-9), 'dt is one frame');
    assert.deepEqual(Object.keys(stepped[0]).sort(), ['clear', 'dt', 'field', 'layout', 'medium', 'now', 'splats']);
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
    assert.ok(attempts.every(frame => frame.clear === false && frame.layout === null &&
        frame.splats.length === 0 && frame.field.primitives.length === 0), 'paused steps are empty no-ops');
    assert.deepEqual(Object.keys(attempts[0]).sort(), ['clear', 'field', 'layout', 'medium', 'splats']);
    for (let now = 60000; now < 120000; now += 1000 / 60)
        assert.equal(controller.tick(now), null, 'paused ticks never step');
    controller.setDocumentHidden(true);
    controller.setPaused(false);
    assert.ok(run(controller, 1).every(frame => frame.field.primitives.length === 0),
        'still frozen while hidden');
    controller.setDocumentHidden(false);
    assert.deepEqual(run(controller, 5), expected.slice(before.length));
});

test('the Auto-Rotate and starvation clocks freeze while paused and do not jump on resume', () => {
    const controller = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    const first = controller.getState().pattern;
    run(controller, 590, 0.1);
    controller.setPaused(true);
    for (let i = 0; i < 1200; i++) controller.step(0.1);   // 120 s of would-be rotation time
    controller.setPaused(false);
    run(controller, 5, 0.1);
    assert.equal(controller.getState().pattern, first);
    assert.equal(controller.getState().nextPattern, null, '595 simulated seconds: no rotation yet');
    run(controller, 15, 0.1);
    assert.ok(controller.getState().nextPattern, 'rotation starts on simulated time, just after 600 s');

    // Pigment B starved for 1.4 s (needs 1.5 s), then a long pause: the drop
    // must still wait for unpaused starvation time, not fire on resume.
    const starved = started({ initial_seed: 'dusk' });
    measured(starved, [0.26, 0.01], 1.4);
    starved.setDocumentHidden(true);
    measured(starved, [0.26, 0.01], 10);
    assert.equal(starved.tick(999999), null);
    starved.setDocumentHidden(false);
    const resumed = measured(starved, [0.26, 0.01], 0.3);
    const firstDrop = resumed.findIndex(frame => frame.medium.drops.length > 0);
    assert.ok(firstDrop >= 0 && (firstDrop + 1) / 60 >= 0.05 && (firstDrop + 1) / 60 <= 0.25,
        `drop after ${(firstDrop + 1) / 60} s of resumed starvation, not at once`);
});

test('a coverage flip during pause does not reset the starvation clock: a paused step advances nothing', () => {
    const controller = started({ initial_seed: 'dusk' });
    measured(controller, [0.26, 0.01], 1.4);   // pigment B starved for 1.4 s, no drop yet
    controller.setPaused(true);
    controller.measure([0.26, 0.26]);          // readings flip while paused
    const pausedFrame = controller.step(1 / 60);
    assert.equal(pausedFrame.field.primitives.length, 0);
    assert.deepEqual(pausedFrame.medium.drops, [], 'no drop fires during the pause');
    controller.measure([0.26, 0.01]);
    controller.setPaused(false);
    const resumed = measured(controller, [0.26, 0.01], 0.3);
    const firstDrop = resumed.findIndex(frame => frame.medium.drops.length > 0);
    assert.ok(firstDrop >= 0 && (firstDrop + 1) / 60 >= 0.05 && (firstDrop + 1) / 60 <= 0.2,
        `drop after ${(firstDrop + 1) / 60} s of resumed starvation (1.4 s banked), not restarted`);
});

test('pausing clears queued pointer splats and a stroke made while paused is ignored', () => {
    const controller = started({ initial_seed: 'dusk' });
    run(controller, 1);
    controller.pointer({ x: 0.4, y: 0.5, down: true });
    controller.pointer({ x: 0.42, y: 0.5, down: true });   // queued, not yet stepped
    controller.setPaused(true);
    controller.setPaused(false);
    assert.equal(controller.step(1 / 60).splats.length, 0, 'the queued stroke is gone');
    assert.equal(stroke(controller, true).length, 1, 'a fresh stroke after resume stirs');

    controller.setDocumentHidden(true);
    assert.equal(stroke(controller, true).length, 0, 'a stroke while hidden never queues');
    controller.setDocumentHidden(false);
    assert.equal(controller.step(1 / 60).splats.length, 0, 'no splat leaks out of the pause');
    assert.equal(stroke(controller, true).length, 1, 'stirring works again after resume');
});

test('visible Flow Vitality 0 is not pause: it ticks at cadence and the pointer still stirs', () => {
    const controller = started({ flow_vitality: 0, initial_seed: 'dusk' });
    assert.deepEqual(pauseState(controller),
        { paused: false, hostPaused: false, documentHidden: false, contextLost: false });
    assert.equal(controller.getState().effectiveFps, 60);
    const stepped = tickStream(controller, streamAt(60, 2));
    assert.equal(stepped.length, 121, 'vitality 0 still steps every frame');
    assert.ok(stepped.every(frame => frame.field.primitives.length === 0));
    controller.pointer({ x: 0.4, y: 0.5, down: true });
    controller.pointer({ x: 0.42, y: 0.5, down: true });
    const stirred = controller.tick(2000 + 1000 / 60);
    assert.ok(stirred && stirred.splats.length > 0, 'pointer stirring works at vitality 0');
    controller.setPaused(true);
    assert.equal(controller.tick(5000), null, 'a real pause still halts vitality 0');
    controller.setPaused(false);
    assert.equal(controller.tick(6000).dt, 0, 'and resumes with a reset clock');
});

test('a paused step does not consume the pending restart clear', () => {
    const controller = createController();
    controller.setPaused(true);
    const pausedFrame = controller.step(1 / 60);
    assert.equal(pausedFrame.clear, false);
    assert.equal(pausedFrame.layout, null);
    controller.setPaused(false);
    assert.equal(controller.step(1 / 60).clear, true);
    assert.equal(controller.step(1 / 60).clear, false);
});

// ---- WebGL context loss and silent recovery (the controller half) ----

test('context loss halts stepping; restoration re-lays once from the seeded layout and continues the same evolution', () => {
    const settings = { initial_seed: 'dusk', color_palette: 'aurora', flow_pattern: 'tidal-shear-drift', power_mode: 'eco' };
    const reference = started(settings);
    const expected = run(reference, 10);

    const controller = started(settings);
    run(controller, 5);
    controller.pointer({ x: 0.4, y: 0.5, down: true });
    controller.pointer({ x: 0.42, y: 0.5, down: true });   // queued before the loss
    assert.equal(controller.setContextLost(true), true);
    assert.equal(controller.tick(60000), null);
    assert.ok(run(controller, 5).every(frame => frame.field.primitives.length === 0 && !frame.clear && frame.layout === null));

    assert.equal(controller.contextRestored(), true);
    assert.equal(controller.getState().contextLost, false);
    assert.deepEqual(controller.getState().settings, Object.assign({}, MANIFEST_DEFAULTS, settings));
    assert.equal(controller.getState().seed, reference.getState().seed);
    assert.equal(controller.getState().pattern, reference.getState().pattern);

    const restored = controller.step(1 / 60);
    assert.equal(restored.clear, true, 'the rebuilt medium is re-laid once on recovery');
    assert.deepEqual(restored.layout, expected[0].layout, 'from the current seeded layout, not a fresh draw');
    assert.deepEqual(restored.field, expected[300].field, 'the evolution continues, it does not restart');
    assert.deepEqual(restored.medium, expected[300].medium, 'medium targets and growth carry on');
    assert.equal(restored.splats.length, 0, 'no stale pointer splat survives the loss');
    assert.equal(controller.step(1 / 60).clear, false);
    assert.equal(controller.step(1 / 60).layout, null);
});

test('restoration preserves the growth controller and an in-flight re-seed drop', () => {
    const settings = { initial_seed: 'dusk' };
    const reference = started(settings);
    measured(reference, [0.26, 0.01], 2);
    const expectedNext = measured(reference, [0.26, 0.01], 1 / 60)[0];

    const controller = started(settings);
    const frames = measured(controller, [0.26, 0.01], 2);
    const initialLayout = frames[0].layout;
    const dropBefore = frames[frames.length - 1].medium.drops[0];
    assert.equal(dropBefore.pigment, 1, 'a re-seed drop is pouring when the context is lost');
    controller.setContextLost(true);
    run(controller, 2);
    assert.equal(controller.contextRestored(), true);
    controller.measure([0.26, 0.01]);
    const restored = controller.step(1 / 60);
    assert.equal(restored.clear, true);
    assert.deepEqual(restored.layout, initialLayout);
    assert.deepEqual(restored.medium, expectedNext.medium, 'integral, starvation clock and drop age carry on');
    assert.deepEqual(
        restored.medium.drops.map(drop => [drop.pigment, drop.x, drop.y, drop.radius]),
        [[dropBefore.pigment, dropBefore.x, dropBefore.y, dropBefore.radius]]);
});

test('the first tick after restoration steps with dt 0 and clears with the layout, then the cadence resumes', () => {
    const controller = createController();
    const firstRun = tickStream(controller, streamAt(60, 1));
    controller.setContextLost(true);
    assert.equal(controller.tick(60000), null);
    assert.equal(controller.contextRestored(), true);
    const first = controller.tick(120000);
    assert.ok(first && first.dt === 0 && first.clear === true);
    assert.deepEqual(first.layout, firstRun[0].layout);
    const second = controller.tick(120000 + 1000 / 60);
    assert.ok(second && Math.abs(second.dt - 1 / 60) < 1e-9 && second.clear === false && second.layout === null);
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
    const pausedFrame = controller.step(1 / 60);
    assert.equal(pausedFrame.clear, false, 'the re-lay is not consumed while paused');
    assert.equal(pausedFrame.layout, null);
    controller.setPaused(false);
    const first = controller.tick(120000);
    assert.ok(first && first.dt === 0 && first.clear === true && first.layout, 'recovery re-lays on the first resumed frame');
});

test('changing the pattern after restoration, before the resumed step, crossfades and preserves the medium state', () => {
    const settings = { initial_seed: 'dusk' };
    const reference = started(settings);
    measured(reference, [0.26, 0.01], 2);
    const runningPattern = reference.getState().pattern;
    const chosen = PATTERNS.find(pattern => pattern !== runningPattern);
    reference.applyUserProperties(props({ flow_pattern: chosen }));
    reference.measure([0.26, 0.01]);
    const expected = reference.step(1 / 60);

    const controller = started(settings);
    const frames = measured(controller, [0.26, 0.01], 2);
    const dropBefore = frames[frames.length - 1].medium.drops[0];
    assert.equal(dropBefore.pigment, 1, 'a re-seed drop is pouring');
    controller.setPaused(true);
    controller.setContextLost(true);
    assert.equal(controller.contextRestored(), true);
    // The pattern edit lands while still paused, before any resumed step
    // consumes the recovery clear: it must crossfade like any other edit,
    // not restart the evolution from the seeded beginning.
    assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: chosen })), { reset: false });
    assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern],
        [runningPattern, chosen], 'crossfading, not an instant start on the new pattern');
    const pausedFrame = controller.step(1 / 60);
    assert.equal(pausedFrame.clear, false, 'the recovery clear is still pending');
    assert.deepEqual(pausedFrame.medium.drops.map(drop => [drop.pigment, drop.x, drop.y]),
        [[dropBefore.pigment, dropBefore.x, dropBefore.y]], 'the drop carries on through the pause');
    controller.setPaused(false);
    controller.measure([0.26, 0.01]);
    const restored = controller.step(1 / 60);
    assert.equal(restored.clear, true);
    assert.deepEqual(restored.layout, frames[0].layout, 're-laid from the seeded layout');
    assert.deepEqual(restored.field, expected.field, 'the crossfade continues the evolution');
    assert.deepEqual(restored.medium, expected.medium, 'growth, starvation clock and drop carry on');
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

// ---- applyUserProperties ----

test('the first full delivery of the defaults does not restart', () => {
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(props(MANIFEST_DEFAULTS)), { reset: false });
});

test('a partial delivery changes only the properties it names', () => {
    const controller = createController();
    controller.applyUserProperties(props({ color_palette: 'aurora' }));
    controller.applyUserProperties(props({ pigment_mix: 30 }));
    assert.deepEqual(controller.getState().settings,
        Object.assign({}, MANIFEST_DEFAULTS, { color_palette: 'aurora', pigment_mix: 30 }));
});

test('only changing initial_seed restarts', () => {
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(props({ initial_seed: 'dusk' })), { reset: true });
    assert.deepEqual(controller.applyUserProperties(props({ initial_seed: 'dusk' })), { reset: false });
    assert.equal(controller.getState().seed, 'dusk');
});

test('every other setting changes in place and never clears the medium', () => {
    const changes = [
        ['color_palette', 'moonlit'], ['flow_pattern', 'tidal-shear-drift'], ['flow_pattern', 'random-cycle'],
        ['flow_vitality', 80], ['auto_rotate', '30m'], ['mouse_mode', 'off'],
        ['coverage_density', 70], ['pigment_mix', 25], ['viscosity_contrast', 0], ['power_mode', 'eco'],
    ];
    const controller = createController();
    controller.step(1 / 60);
    for (const [name, value] of changes) {
        assert.deepEqual(controller.applyUserProperties(props({ [name]: value })), { reset: false }, name);
        assert.equal(controller.getState().settings[name], value, name);
        for (let i = 0; i < 30; i++)
            assert.equal(controller.step(1 / 60).clear, false, name);
    }
});

test('slider values are rounded and clamped; non-numbers are ignored', () => {
    const cases = [[150, 100], [-3, 0], [45.6, 46], [12.4, 12], ['60', 60], ['abc', 60], [NaN, 60],
        [null, 60], [true, 60], [{}, 60], ['', 60], [Infinity, 60]];
    const controller = createController();
    for (const [input, expected] of cases) {
        controller.applyUserProperties(props({ viscosity_contrast: input }));
        assert.equal(controller.getState().settings.viscosity_contrast, expected, String(input));
    }
});

test('an unknown combo value or property is ignored', () => {
    const controller = createController();
    controller.applyUserProperties(props({
        color_palette: 'neon', flow_pattern: 'blank-start', mouse_mode: 'always', surprise: 1, cohesion: 90,
    }));
    assert.deepEqual(controller.getState().settings, MANIFEST_DEFAULTS);
});

test('bare values and malformed payloads are tolerated', () => {
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(null), { reset: false });
    assert.deepEqual(controller.applyUserProperties('x'), { reset: false });
    controller.applyUserProperties({ pigment_mix: 33, initial_seed: { value: '  tide  ' } });
    assert.equal(controller.getState().settings.pigment_mix, 33);
    assert.equal(controller.getState().settings.initial_seed, 'tide');
});

// ---- the Driving Field descriptor, evaluated as solver.js's force pass does ----
//
// A reading of the descriptor contract documented in controller.js, mirroring
// the GLSL line for line: psi in physical coordinates (shorter axis 1, origin
// at the centre), Dirichlet cell modes windowed by sin(pi X) sin(pi Y), the sum
// multiplied by the quintic four-edge envelope, and the forcing (texels/s^2)
// = (d psi/dy, -d psi/dx) by central differences.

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
        if (p.kind === 'gauss')
            value = Math.exp(-((px - p.x) ** 2 + (py - p.y) ** 2) / (p.size * p.size));
        else if (p.kind === 'mode')
            value = Math.sin(p.m * PI * u) * Math.sin(p.n * PI * v) * win;
        else
            throw new Error('unknown primitive kind ' + p.kind);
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
const relativeDistance = (a, b) => norm(a.map((x, i) => x - b[i])) / (Math.max(norm(a), norm(b)) || 1);

function correlation (a, b) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot / ((norm(a) * norm(b)) || 1);
}

// ---- running the controller ----

const PATTERNS = PROPERTY_OPTIONS.flow_pattern.filter(id => id !== 'random-cycle');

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

const fieldsOf = frames => frames.map(frame => frame.field);

test('each step returns { clear, layout, field, splats, medium } with a finite Driving Field', () => {
    const controller = started({ initial_seed: 'dusk' });
    for (const frame of run(controller, 3)) {
        assert.deepEqual(Object.keys(frame).sort(), ['clear', 'field', 'layout', 'medium', 'splats']);
        assert.ok(Array.isArray(frame.splats));
        assert.equal(frame.field.margin, 0.12);
        assert.ok(frame.field.primitives.length > 0 && frame.field.primitives.length <= 24);
        for (const p of frame.field.primitives) {
            assert.ok(p.kind === 'gauss' || p.kind === 'mode');
            for (const [key, value] of Object.entries(p))
                if (key !== 'kind') assert.ok(Number.isFinite(value), key);
        }
    }
});

test('only the first step after a start clears, and it carries the initial layout', () => {
    const controller = started({ initial_seed: 'dusk' });
    const frames = run(controller, 2);
    assert.equal(frames[0].clear, true);
    const layout = frames[0].layout;
    assert.equal(layout.offsets.length, 2);
    assert.ok(layout.offsets.flat().every(Number.isFinite));
    assert.notDeepEqual(layout.offsets[0], layout.offsets[1]);
    assert.ok(frames.slice(1).every(frame => frame.clear === false && frame.layout === null));
    controller.applyUserProperties(props({ initial_seed: 'dawn' }));
    const next = controller.step(1 / 60);
    assert.equal(next.clear, true);
    assert.notDeepEqual(next.layout, layout);
});

test('the same seed replays the same layout and Driving Field', () => {
    const a = started({ initial_seed: 'dusk' });
    const b = started({ initial_seed: 'dusk' });
    assert.equal(a.getState().pattern, b.getState().pattern);
    assert.deepEqual(run(a, 60, 0.05), run(b, 60, 0.05));
});

test('different seeds give different layouts and evolutions', () => {
    for (const pattern of PATTERNS) {
        const a = run(started({ initial_seed: 'dusk', flow_pattern: pattern }), 20, 0.05);
        const b = run(started({ initial_seed: 'dawn', flow_pattern: pattern }), 20, 0.05);
        assert.notDeepEqual(a[0].layout, b[0].layout, pattern);
        assert.notDeepEqual(fieldsOf(a), fieldsOf(b), pattern);
    }
});

test('restarting with the same seed replays the evolution from the start', () => {
    const controller = started({ initial_seed: 'dusk' });
    const first = run(controller, 20, 0.05);
    controller.applyUserProperties(props({ initial_seed: 'other' }));
    run(controller, 5, 0.05);
    controller.applyUserProperties(props({ initial_seed: 'dusk' }));
    assert.deepEqual(run(controller, 20, 0.05), first);
});

test('Random Cycle starts on each of the four patterns across seeds', () => {
    const chosen = new Set();
    for (let i = 0; i < 60; i++)
        chosen.add(started({ initial_seed: 'seed-' + i }).getState().pattern);
    assert.deepEqual([...chosen].sort(), [...PATTERNS].sort());
});

test('an empty seed draws a fresh seed from the entropy source at every start', () => {
    const values = [0.11, 0.62];
    const controller = createController({ entropy: () => values.shift() });
    const first = run(controller, 10, 0.05);
    assert.notEqual(controller.getState().seed, '');
    controller.applyUserProperties(props({ initial_seed: 'x' }));
    controller.applyUserProperties(props({ initial_seed: '' }));
    assert.notDeepEqual(run(controller, 10, 0.05), first);
});

test('two launches with an empty seed differ', () => {
    assert.notDeepEqual(run(createController(), 10, 0.05), run(createController(), 10, 0.05));
});

// The forcing of one pattern at simulated time `t`, same seed.
function snapshot (pattern, t, seed = 'dusk', aspect = 1.6) {
    const controller = started({ flow_pattern: pattern, initial_seed: seed });
    controller.setAspect(aspect);
    let frame = null;
    for (let i = 0, n = Math.round(t / 0.1); i < n; i++) frame = controller.step(0.1);
    return sampleGrid(frame.field, aspect);
}

test('the four patterns drive distinct large-scale flow structures', () => {
    // Breeze Sweeps is calm cells between its sweeps, so a single moment can
    // resemble Multi-Cell Breathing; over five minutes every pair differs.
    for (const seed of ['dusk', 'dawn']) {
        const controllers = PATTERNS.map(pattern => started({ flow_pattern: pattern, initial_seed: seed, auto_rotate: 'off' }));
        const sums = {};
        let samples = 0;
        for (let t = 0; t < 300; t += 5) {
            const grids = controllers.map(controller => sampleGrid(run(controller, 5, 0.1).pop().field));
            samples++;
            for (let i = 0; i < grids.length; i++)
                for (let j = i + 1; j < grids.length; j++) {
                    const key = PATTERNS[i] + ' vs ' + PATTERNS[j];
                    sums[key] = (sums[key] || 0) + Math.abs(correlation(grids[i], grids[j]));
                }
        }
        for (const [pair, sum] of Object.entries(sums))
            assert.ok(sum / samples < 0.5, `${pair} (seed ${seed}): mean |correlation| ${(sum / samples).toFixed(2)}`);
    }
});

test('every pattern keeps evolving and never settles into a loop', () => {
    for (const pattern of PATTERNS) {
        const controller = started({ flow_pattern: pattern, initial_seed: 'dusk' });
        const samples = [];   // every 2.5 s over 15 minutes
        for (let i = 0; i < 360; i++)
            samples.push(sampleGrid(run(controller, 2.5, 0.1).pop().field));
        for (let i = 2; i < samples.length; i += 2)
            assert.ok(relativeDistance(samples[i], samples[i - 2]) > 0.01, pattern + ' keeps changing');
        // A loop with any period from 20 s to 5 minutes would bring the field
        // back to itself at that lag; on average it stays far from it.
        for (let lag = 8; lag <= 120; lag++) {
            let sum = 0;
            for (let i = 0; i + lag < samples.length; i++) sum += relativeDistance(samples[i], samples[i + lag]);
            const mean = sum / (samples.length - lag);
            assert.ok(mean > 0.2, `${pattern} repeats every ${lag * 2.5} s (mean distance ${mean.toFixed(3)})`);
        }
    }
});

test('every pattern reaches the whole interior: no dead regions over two minutes', () => {
    for (const pattern of PATTERNS) {
        const controller = started({ flow_pattern: pattern, initial_seed: 'dusk' });
        const n = 10;
        const peak = new Array(n * n).fill(0);
        for (let s = 0; s < 120; s += 2) {
            const field = run(controller, 2, 0.1).pop().field;
            for (let j = 0; j < n; j++)
                for (let i = 0; i < n; i++) {
                    const u = 0.12 + 0.76 * (i + 0.5) / n;
                    const v = 0.17 + 0.66 * (j + 0.5) / n;
                    peak[j * n + i] = Math.max(peak[j * n + i], Math.hypot(...forcing(field, u, v)));
                }
        }
        assert.ok(Math.min(...peak) > 2, `${pattern}: weakest point peaks at ${Math.min(...peak).toFixed(2)} texels/s^2`);
    }
});

test('the forcing calms smoothly toward every wall, with no wall jets', () => {
    for (const pattern of PATTERNS) {
        const controller = started({ flow_pattern: pattern, initial_seed: 'dusk' });
        let interior = 0;
        let band = 0;
        for (let s = 0; s < 300; s += 5) {
            const field = run(controller, 5, 0.1).pop().field;
            for (let i = 1; i < 40; i++)
                for (let j = 1; j < 10; j++)
                    interior = Math.max(interior, Math.hypot(...forcing(field, 0.15 + 0.7 * i / 40, 0.2 + 0.6 * j / 10)));
            let wall = 0;
            for (let k = 0; k <= 40; k++) {
                const q = k / 40;
                for (const [u, v] of [[q, 0.004], [q, 0.996], [0.0025, q], [0.9975, q]])
                    wall = Math.max(wall, Math.hypot(...forcing(field, u, v)));
                for (const d of [0.02, 0.05, 0.08, 0.11])
                    for (const [u, v] of [[q, d], [q, 1 - d], [d / 1.6, q], [1 - d / 1.6, q]])
                        band = Math.max(band, Math.hypot(...forcing(field, u, v)));
            }
            // The accepted breeze bow (up to 0.45) can carry a sweep's middle
            // to within about 0.05 of a long wall, where the envelope calms it.
            assert.ok(wall < 0.03 * interior, `${pattern} at the wall: ${wall.toFixed(3)} of ${interior.toFixed(1)}`);
        }
        assert.ok(band < interior, `${pattern} wall band peaks at ${band.toFixed(1)}, interior at ${interior.toFixed(1)}`);
    }
});

test('the field stays bounded: no pattern drives harder than the accepted peak', () => {
    for (const pattern of PATTERNS.concat(['random-cycle'])) {
        for (const vitality of [45, 100]) {
            const controller = started({ flow_pattern: pattern, flow_vitality: vitality, initial_seed: 'dusk', auto_rotate: '10m' });
            let peak = 0;
            for (let s = 0; s < 900; s += 3) {
                const field = run(controller, 3, 0.1).pop().field;
                for (let j = 1; j < 12; j++)
                    for (let i = 1; i < 20; i++)
                        peak = Math.max(peak, Math.hypot(...forcing(field, i / 20, j / 12)));
            }
            // Strength 30 x vitality / 45 per unit peak speed, a few unit
            // primitives overlapping at most.
            assert.ok(peak > 0 && peak < 30 * (vitality / 45) * 4, `${pattern} at vitality ${vitality}: ${peak.toFixed(1)}`);
        }
    }
});

// ---- the patterns' own character ----

const lobes = field => field.primitives.filter(p => p.kind === 'gauss');

test('Twin-Vortex Reversal: two mirrored co-rotating lobes whose shared sense slowly reverses', () => {
    const controller = started({ flow_pattern: 'twin-vortex-reversal', initial_seed: 'dusk', auto_rotate: 'off' });
    const senses = new Set();
    for (const frame of run(controller, 600, 0.1)) {
        const [a, b] = lobes(frame.field);
        assert.equal(lobes(frame.field).length, 2);
        assert.ok(Math.abs(a.x + b.x) < 1e-9 && Math.abs(a.y + b.y) < 1e-9, 'mirrored through the centre');
        assert.ok(Math.sign(a.amplitude) === Math.sign(b.amplitude) || a.amplitude === 0 || b.amplitude === 0);
        if (Math.abs(a.amplitude) > 1) senses.add(Math.sign(a.amplitude));
    }
    assert.deepEqual([...senses].sort(), [-1, 1]);
});

test('Breeze Sweeps: intermittent travelling jets with calm gaps between them', () => {
    const dt = 0.05;
    const frames = run(started({ flow_pattern: 'breeze-sweeps', initial_seed: 'dusk', auto_rotate: 'off' }), 600, dt);
    const on = frames.map(frame => lobes(frame.field).length > 0);
    const runs = [];   // [start, end) in seconds of each sweep
    for (let i = 0; i < on.length; i++) {
        if (on[i] && (i === 0 || !on[i - 1])) runs.push([i * dt, null]);
        if (!on[i] && i > 0 && on[i - 1]) runs[runs.length - 1][1] = i * dt;
    }
    assert.ok(runs.length >= 25, `${runs.length} sweeps in 10 minutes`);
    assert.ok(runs[0][0] >= 2 - dt && runs[0][0] <= 6 + dt, `first sweep at ${runs[0][0]} s`);
    for (let i = 0; i + 1 < runs.length; i++) {
        const length = runs[i][1] - runs[i][0];
        const gap = runs[i + 1][0] - runs[i][1];
        assert.ok(length >= 6 - 2 * dt && length <= 11 + 2 * dt, `sweep ${length.toFixed(2)} s`);
        assert.ok(gap >= 3 - 2 * dt && gap <= 11 + 2 * dt, `gap ${gap.toFixed(2)} s`);
    }
    for (const frame of frames) {
        const pair = lobes(frame.field);
        if (!pair.length) continue;
        assert.equal(pair.length, 2);
        assert.ok(pair[0].amplitude * pair[1].amplitude <= 0, 'an opposite-sign pair: a jet');
    }
});

// ---- crossfades and Random Cycle ----

// The largest change of the sampled forcing between consecutive frames, as a
// fraction of the field's typical size. Sampled every 0.02 s: a hard switch
// between patterns moves it by most of 1, while Twin-Vortex Reversal's own
// sense change (sign(r) |r|^0.6 is steep where r crosses 0) stays near 0.05.
const SMOOTH = 0.1;
const FINE = 0.02;
function largestJump (frames) {
    const grids = frames.map(frame => sampleGrid(frame.field));
    const typical = grids.reduce((sum, grid) => sum + norm(grid), 0) / grids.length;
    let jump = 0;
    for (let i = 1; i < grids.length; i++)
        jump = Math.max(jump, norm(grids[i].map((x, k) => x - grids[i - 1][k])) / typical);
    return jump;
}

test('choosing another pattern crossfades to it over 20 s in small steps, never clearing', () => {
    const controller = started({ flow_pattern: 'twin-vortex-reversal', initial_seed: 'dusk' });
    run(controller, 30, 0.1);
    controller.applyUserProperties(props({ flow_pattern: 'tidal-shear-drift' }));
    assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern],
        ['twin-vortex-reversal', 'tidal-shear-drift']);
    const fade = run(controller, 19, FINE);
    assert.ok(fade.every(frame => !frame.clear && frame.layout === null));
    assert.equal(controller.getState().nextPattern, 'tidal-shear-drift');
    assert.ok(largestJump(fade) < SMOOTH, `jump ${largestJump(fade).toFixed(3)}`);
    run(controller, 1.5, 0.1);
    assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern], ['tidal-shear-drift', null]);
    // Now only the shear bands (and the shared background) drive: no lobes left.
    assert.ok(run(controller, 60, 0.1).every(frame => lobes(frame.field).length === 0));
});

test('a saved pattern delivered before the first step starts on it, with no crossfade', () => {
    for (const seed of ['dusk', '']) {
        for (const pattern of PATTERNS) {
            const values = [0.37];
            const controller = createController({ entropy: () => values[0] });
            if (seed) controller.applyUserProperties(props({ initial_seed: seed }));
            assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: pattern })), { reset: false });
            assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern], [pattern, null]);
            const first = controller.step(1 / 60);
            assert.equal(first.clear, true);
        }
    }
    // The same seed and saved pattern replay the same start however they arrive.
    const together = started({ initial_seed: 'dusk', flow_pattern: 'breeze-sweeps' });
    const apart = createController();
    apart.applyUserProperties(props({ initial_seed: 'dusk' }));
    apart.applyUserProperties(props({ flow_pattern: 'breeze-sweeps' }));
    assert.deepEqual(run(apart, 30, 0.05), run(together, 30, 0.05));
});

test('changing pattern again mid-fade blends on from where it is, with no jump', () => {
    const controller = started({ flow_pattern: 'multi-cell-breathing', initial_seed: 'dusk' });
    run(controller, 10, 0.1);
    controller.applyUserProperties(props({ flow_pattern: 'twin-vortex-reversal' }));
    const frames = run(controller, 7, FINE);
    controller.applyUserProperties(props({ flow_pattern: 'breeze-sweeps' }));
    frames.push(...run(controller, 7, FINE));
    controller.applyUserProperties(props({ flow_pattern: 'tidal-shear-drift' }));
    frames.push(...run(controller, 30, FINE));
    assert.ok(frames.every(frame => !frame.clear));
    assert.ok(largestJump(frames) < SMOOTH, `jump ${largestJump(frames).toFixed(3)}`);
    assert.ok(frames.every(frame => frame.field.primitives.length <= 24));
    assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern], ['tidal-shear-drift', null]);
});

test('Random Cycle rotates to another seeded pattern after each interval, crossfading', () => {
    for (const [interval, seconds] of [['10m', 600], ['30m', 1800]]) {
        const controller = started({ initial_seed: 'dusk', auto_rotate: interval });
        const first = controller.getState().pattern;
        run(controller, seconds - 1, 0.1);
        assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern], [first, null], interval);
        const fade = run(controller, 21.5, FINE);
        const next = controller.getState().pattern;
        assert.notEqual(next, first, interval);
        assert.equal(controller.getState().nextPattern, null, interval);
        assert.ok(fade.every(frame => !frame.clear), interval);
        assert.ok(largestJump(fade) < SMOOTH, interval);
        assert.equal(controller.getState().settings.flow_pattern, 'random-cycle');
    }
    // The rotation order is part of the seed's replay.
    const order = () => {
        const controller = started({ initial_seed: 'dusk' });
        const seen = [controller.getState().pattern];
        for (let i = 0; i < 4; i++) {
            run(controller, 625, 0.1);
            seen.push(controller.getState().pattern);
        }
        return seen;
    };
    assert.deepEqual(order(), order());
});

test('Auto-Rotate Off, or a fixed pattern, never rotates', () => {
    for (const settings of [{ auto_rotate: 'off' }, { flow_pattern: 'breeze-sweeps' }]) {
        const controller = started(Object.assign({ initial_seed: 'dusk' }, settings));
        const first = controller.getState().pattern;
        run(controller, 3700, 0.1);
        assert.deepEqual([controller.getState().pattern, controller.getState().nextPattern], [first, null]);
    }
});

test('returning to Random Cycle keeps the running pattern and restarts the interval', () => {
    const controller = started({ initial_seed: 'dusk', flow_pattern: 'breeze-sweeps' });
    run(controller, 900, 0.1);
    controller.applyUserProperties(props({ flow_pattern: 'random-cycle' }));
    assert.equal(controller.getState().pattern, 'breeze-sweeps');
    run(controller, 590, 0.1);
    assert.equal(controller.getState().nextPattern, null);
    run(controller, 15, 0.1);
    assert.notEqual(controller.getState().nextPattern, null);
});

// ---- Flow Vitality ----

test('Flow Vitality 0 stops every autonomous disturbance, sweeps included', () => {
    for (const pattern of PATTERNS.concat(['random-cycle'])) {
        const frames = run(started({ flow_pattern: pattern, flow_vitality: 0, initial_seed: 'dusk' }), 120, 0.05);
        assert.ok(frames.every(frame => frame.field.primitives.length === 0), pattern);
    }
});

test('lowering Flow Vitality to 0 mid-run stops the field at once without clearing', () => {
    const controller = started({ flow_pattern: 'breeze-sweeps', initial_seed: 'dusk' });
    run(controller, 10);
    controller.applyUserProperties(props({ flow_vitality: 0 }));
    const frames = run(controller, 30);
    assert.ok(frames.every(frame => frame.field.primitives.length === 0 && !frame.clear));
    controller.applyUserProperties(props({ flow_vitality: 45 }));
    assert.ok(controller.step(1 / 60).field.primitives.length > 0);
});

test('more Flow Vitality means a stronger, faster-evolving field', () => {
    const measure = vitality => {
        const controller = started({ flow_pattern: 'multi-cell-breathing', flow_vitality: vitality, initial_seed: 'dusk' });
        const fields = fieldsOf(run(controller, 120, 0.05)).filter((_, i) => i % 20 === 0);
        const energy = fields.reduce((sum, field) => sum + meanSpeed(field), 0) / fields.length;
        const grids = fields.map(field => sampleGrid(field));
        let change = 0;
        for (let i = 1; i < grids.length; i++) change += 1 - correlation(grids[i], grids[i - 1]);
        return { energy, change };
    };
    const low = measure(20);
    const mid = measure(45);
    const high = measure(90);
    assert.ok(low.energy < mid.energy && mid.energy < high.energy, 'energy');
    assert.ok(low.change < mid.change && mid.change < high.change, 'tempo');
});

// ---- the pointer ----

// Moves the pointer from (x, y) by (dx, dy) and returns the next step's splats.
function stroke (controller, down, x = 0.4, y = 0.5, dx = 0.02, dy = 0) {
    controller.pointer({ x, y, down });
    controller.pointer({ x: x + dx, y: y + dy, down });
    return controller.step(1 / 60).splats;
}

test('pointer splats are velocity impulses only: no pigment ever enters with them', () => {
    const [splat] = stroke(started({ initial_seed: 'dusk' }), true);
    assert.deepEqual(Object.keys(splat).sort(), ['dx', 'dy', 'sigma', 'source', 'x', 'y']);
    assert.equal(splat.source, 'pointer');
});

test('hovering stirs gently and dragging harder, with the accepted forces and widths', () => {
    const hover = stroke(started({ initial_seed: 'dusk' }), false);
    const drag = stroke(started({ initial_seed: 'dusk' }), true);
    assert.equal(hover.length, 1);
    assert.equal(drag.length, 1);
    assert.ok(Math.abs(hover[0].dx - 0.02 * 2600) < 1e-9 && hover[0].dy === 0);
    assert.ok(Math.abs(drag[0].dx - 0.02 * 6500) < 1e-9 && drag[0].dy === 0);
    assert.equal(hover[0].sigma, 0.057);
    assert.equal(drag[0].sigma, 0.07);
    assert.ok(Math.abs(drag[0].x - 0.42) < 1e-12 && drag[0].y === 0.5);
});

test('the three mouse modes gate hover and drag', () => {
    const count = (mode, down) => stroke(started({ initial_seed: 'dusk', mouse_mode: mode }), down).length;
    assert.deepEqual([count('hover-drag', false), count('hover-drag', true)], [1, 1]);
    assert.deepEqual([count('drag-only', false), count('drag-only', true)], [0, 1]);
    assert.deepEqual([count('off', false), count('off', true)], [0, 0]);
    // A live change of mode applies to the next stroke.
    const controller = started({ initial_seed: 'dusk' });
    controller.applyUserProperties(props({ mouse_mode: 'off' }));
    assert.equal(stroke(controller, true).length, 0);
});

test('a long hop or a pointer that left and came back is not a stroke', () => {
    const controller = started({ initial_seed: 'dusk' });
    assert.equal(stroke(controller, true, 0.1, 0.5, 0.2, 0).length, 0);
    controller.pointer({ x: 0.5, y: 0.5, down: false });
    controller.pointer(null);
    controller.pointer({ x: 0.52, y: 0.5, down: false });
    assert.equal(controller.step(1 / 60).splats.length, 0);
    controller.pointer({ x: 0.52, y: 0.5, down: true });
    assert.equal(controller.step(1 / 60).splats.length, 0, 'no move, no stroke');
});

test('at most eight pointer splats reach one step, the latest ones', () => {
    const controller = started({ initial_seed: 'dusk' });
    for (let i = 0; i <= 20; i++) controller.pointer({ x: 0.2 + 0.01 * i, y: 0.5, down: true });
    const splats = controller.step(1 / 60).splats;
    assert.equal(splats.length, 8);
    assert.ok(Math.abs(splats[7].x - 0.4) < 1e-12);
    assert.equal(controller.step(1 / 60).splats.length, 0);
});

test('pointer samples are clamped to the screen and bad samples ignored', () => {
    const controller = started({ initial_seed: 'dusk' });
    controller.pointer({ x: 1.01, y: 0.5, down: true });
    controller.pointer({ x: 0.99, y: 0.5, down: true });
    controller.pointer({ x: 'nope', y: 0.5, down: true });
    const splats = controller.step(1 / 60).splats;
    assert.equal(splats.length, 1);
    assert.ok(Math.abs(splats[0].dx - (0.99 - 1) * 6500) < 1e-9);
});

test('Flow Vitality 0 still lets the pointer stir', () => {
    const splats = stroke(started({ initial_seed: 'dusk', flow_vitality: 0 }), true);
    assert.equal(splats.length, 1);
    assert.ok(splats[0].dx > 0);
});

// ---- the marbling medium ----

const close = (actual, expected, tolerance = 1e-9) => Math.abs(actual - expected) <= tolerance;
const mediumOf = settings => started(Object.assign({ initial_seed: 'dusk' }, settings)).step(1 / 60).medium;

test('each step describes the medium: cohesion, targets, growth and drops', () => {
    const medium = mediumOf({});
    assert.deepEqual(Object.keys(medium).sort(), ['cohesion', 'drops', 'growth', 'targets']);
    assert.deepEqual(medium.growth, [0, 0], 'no growth before any measurement');
    assert.deepEqual(medium.drops, []);
});

test('Viscosity Contrast splits one cohesion rate into two, lavender the more cohesive', () => {
    // g = 5.6 /s; gA = g (1 - 0.3 c), gB = g (1 + 0.6 c).
    const cases = [[0, 5.6, 5.6], [60, 4.592, 7.616], [100, 3.92, 8.96], [30, 5.096, 6.608]];
    for (const [contrast, a, b] of cases) {
        const [gA, gB] = mediumOf({ viscosity_contrast: contrast }).cohesion;
        assert.ok(close(gA, a) && close(gB, b), `contrast ${contrast}: ${gA}, ${gB}`);
    }
});

test('Coverage Density and Pigment Mix set the two pigment targets, clamped to their ranges', () => {
    const cases = [
        [{}, 0.26, 0.26],
        [{ coverage_density: 85, pigment_mix: 80 }, 0.68, 0.17],
        [{ coverage_density: 20, pigment_mix: 20 }, 0.04, 0.16],
        [{ coverage_density: 300, pigment_mix: -40 }, 0.17, 0.68],
        [{ coverage_density: 40, pigment_mix: 'lots' }, 0.2, 0.2],
    ];
    for (const [settings, a, b] of cases) {
        const [tA, tB] = mediumOf(settings).targets;
        assert.ok(close(tA, a) && close(tB, b), `${JSON.stringify(settings)}: ${tA}, ${tB}`);
    }
});

test('medium settings change in place on the next step, never clearing', () => {
    const controller = started({ initial_seed: 'dusk' });
    run(controller, 5);
    controller.applyUserProperties(props({ viscosity_contrast: 0, coverage_density: 70, pigment_mix: 30 }));
    const frame = controller.step(1 / 60);
    assert.equal(frame.clear, false);
    assert.deepEqual(frame.medium.cohesion, [5.6, 5.6]);
    assert.ok(close(frame.medium.targets[0], 0.21) && close(frame.medium.targets[1], 0.49));
});

test('Flow Vitality leaves the medium alone', () => {
    assert.deepEqual(mediumOf({ flow_vitality: 0 }), mediumOf({ flow_vitality: 100 }));
});

// Feeds a constant measurement for `seconds` and returns every frame.
function measured (controller, coverage, seconds, dt = 1 / 60) {
    const frames = [];
    for (let i = 0, n = Math.round(seconds / dt); i < n; i++) {
        controller.measure(coverage);
        frames.push(controller.step(dt));
    }
    return frames;
}

test('growth pushes each pigment toward its target, proportionally and bounded', () => {
    const controller = started({ initial_seed: 'dusk' });
    const [first] = measured(controller, [0.20, 0.30], 1 / 60);
    // e = target - mean: +0.06 and -0.04; lambda = 6 e + 1.5 I, I = e dt.
    assert.ok(close(first.medium.growth[0], 0.36 + 1.5 * 0.06 / 60), String(first.medium.growth[0]));
    assert.ok(close(first.medium.growth[1], -0.24 - 1.5 * 0.04 / 60), String(first.medium.growth[1]));
    for (const frame of measured(started({ initial_seed: 'dusk' }), [0, 1], 120))
        assert.ok(frame.medium.growth.every(g => Math.abs(g) <= 2.5 + 1e-12));
});

test('a lasting small error is integrated away: growth keeps rising until it is met', () => {
    const frames = measured(started({ initial_seed: 'dusk' }), [0.25, 0.26], 20);
    const growth = frames.map(frame => frame.medium.growth[0]);
    assert.ok(close(growth[0], 0.06 + 1.5 * 0.01 / 60));
    assert.ok(growth[growth.length - 1] > growth[0] + 0.2, String(growth[growth.length - 1]));
    assert.ok(frames.every(frame => close(frame.medium.growth[1], 0)));
});

test('the integral never winds up: after a long starvation, meeting the target eases growth at once', () => {
    const controller = started({ initial_seed: 'dusk' });
    measured(controller, [0.26, 0], 120);
    const [met] = measured(controller, [0.26, 0.26], 1 / 60);
    assert.ok(met.medium.growth[1] >= 0 && met.medium.growth[1] <= 0.9 + 1e-9, String(met.medium.growth[1]));
    // Overshooting by 0.04 then turns growth negative within 15 s
    // (1.5 x 0.6 - 0.04 x 1.5 x t < 0.24 after 11 s).
    const over = measured(controller, [0.26, 0.30], 15);
    assert.ok(over[over.length - 1].medium.growth[1] < 0);
});

const dropsOf = frames => frames.flatMap(frame => frame.medium.drops);

test('a pigment starved below 35% of its target for 1.5 s is re-seeded by one soft drop', () => {
    const dt = 1 / 60;
    const controller = started({ initial_seed: 'dusk' });
    const frames = measured(controller, [0.26, 0.05], 6, dt);
    const firstAt = frames.findIndex(frame => frame.medium.drops.length > 0);
    assert.ok(firstAt * dt >= 1.5 - dt && firstAt * dt <= 1.5 + 2 * dt, `first drop at ${firstAt * dt}`);
    const drops = frames.slice(firstAt).map(frame => frame.medium.drops);
    const lasting = drops.findIndex(list => list.length === 0);
    assert.ok(Math.abs(lasting * dt - 2.5) <= 2 * dt, `drop lasts ${lasting * dt} s`);
    const drop = drops[0][0];
    assert.equal(drop.pigment, 1);
    assert.ok(drop.x >= 0.2 && drop.x <= 0.8 && drop.y >= 0.2 && drop.y <= 0.8);
    // deficit 0.21 over a 1.6 x 1 screen: 0.6 sqrt(0.21 x 1.6 / pi) = 0.1962
    assert.ok(close(drop.radius, 0.1962, 1e-3), String(drop.radius));
    // rate 1.6 sin(pi age / 2.5): rising, peaking near 1.6 mid-way, falling.
    const rates = drops.slice(0, lasting).map(list => list[0].rate);
    assert.ok(rates.every(rate => rate >= 0 && rate <= 1.6));
    assert.ok(Math.max(...rates) > 1.59);
    assert.ok(rates[0] < 0.1 && rates[rates.length - 1] < 0.1);
    assert.ok(drops.slice(0, lasting).every(list => list.length === 1 && list[0].x === drop.x));
    assert.ok(dropsOf(frames).every(d => d.pigment === 1), 'the pigment at its target is never re-seeded');
    // Still starved: the next drop follows 1.5 s after this one has poured.
    const next = drops.slice(lasting).findIndex(list => list.length > 0);
    assert.ok(Math.abs(next * dt - 1.5) <= 2 * dt, `next drop ${next * dt} s later`);
    assert.notDeepEqual([drops[lasting + next][0].x, drops[lasting + next][0].y], [drop.x, drop.y]);
});

test('re-seed drop radius stays between 0.06 and 0.25', () => {
    // Square screen, target 0.04, mean 0.01: 0.6 sqrt(0.03 / pi) = 0.0586.
    const square = started({ initial_seed: 'dusk', coverage_density: 20, pigment_mix: 80 });
    square.setAspect(1);
    const tiny = dropsOf(measured(square, [0.16, 0.01], 3))[0];
    assert.ok(close(tiny.radius, 0.06), String(tiny.radius));
    const big = dropsOf(measured(started({ initial_seed: 'dusk', coverage_density: 85, pigment_mix: 80 }), [0, 0.17], 3))[0];
    assert.ok(close(big.radius, 0.25), String(big.radius));
});

test('no re-seed while a pigment holds at least 35% of its target, or before any measurement', () => {
    assert.equal(dropsOf(measured(started({ initial_seed: 'dusk' }), [0.0911, 0.0911], 30)).length, 0);
    assert.equal(dropsOf(run(started({ initial_seed: 'dusk' }), 30)).length, 0);
});

test('a dip shorter than 1.5 s does not re-seed', () => {
    const controller = started({ initial_seed: 'dusk' });
    for (let i = 0; i < 10; i++) {
        assert.equal(dropsOf(measured(controller, [0.01, 0.26], 1.2)).length, 0);
        assert.equal(dropsOf(measured(controller, [0.2, 0.26], 0.5)).length, 0);
    }
});

test('restarting forgets the integral, the starvation clock and any drop', () => {
    const controller = started({ initial_seed: 'dusk' });
    measured(controller, [0.01, 0.01], 2);
    controller.applyUserProperties(props({ initial_seed: 'dawn' }));
    const frame = controller.step(1 / 60);
    assert.equal(frame.clear, true);
    assert.deepEqual(frame.medium.growth, [0, 0]);
    assert.deepEqual(frame.medium.drops, []);
    controller.measure([0.26, 0.26]);
    assert.deepEqual(controller.step(1 / 60).medium.growth, [0, 0]);
    // A starvation clock carried over would re-seed within the first 1.5 s.
    controller.applyUserProperties(props({ initial_seed: 'dusk' }));
    measured(controller, [0.26, 0.01], 1.4);
    controller.applyUserProperties(props({ initial_seed: 'dawn' }));
    assert.equal(dropsOf(measured(controller, [0.26, 0.01], 1.4)).length, 0);
});

test('bad measurements are ignored', () => {
    const controller = started({ initial_seed: 'dusk' });
    for (const bad of [null, [NaN, 0.2], [0.2], 'x', [-1, 0.2], [0.2, 2]]) controller.measure(bad);
    assert.deepEqual(controller.step(1 / 60).medium.growth, [0, 0]);
});

// ---- seed replay is independent of what the screen feeds back ----

test('pointer strokes and measurements never change the seeded field, layout or rotation', () => {
    const dts = Array.from({ length: 4000 }, (_, i) => [1 / 60, 1 / 30, 1 / 120, 0.05][i % 4]);
    const quiet = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    const busy = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    let fieldsMatch = true;
    for (let i = 0; i < 40 * dts.length; i++) {
        const dt = dts[i % dts.length];
        if (i % 3 === 0) busy.measure([0.01 * (i % 30), 0.2]);
        if (i % 2 === 0) busy.pointer({ x: 0.3 + 0.001 * (i % 100), y: 0.5, down: i % 4 === 0 });
        const a = quiet.step(dt);
        const b = busy.step(dt);
        if (JSON.stringify([a.clear, a.layout, a.field]) !== JSON.stringify([b.clear, b.layout, b.field])) {
            fieldsMatch = false;
            break;
        }
    }
    assert.ok(fieldsMatch);
    assert.deepEqual(quiet.getState().pattern, busy.getState().pattern);
});

test('the same seed and the same measurements replay the same re-seed drops', () => {
    const drops = () => dropsOf(measured(started({ initial_seed: 'dusk' }), [0.01, 0.02], 20));
    assert.deepEqual(drops(), drops());
    const other = dropsOf(measured(started({ initial_seed: 'dawn' }), [0.01, 0.02], 20));
    assert.notDeepEqual(other, drops());
});

test('in portrait every pattern still fills the screen, calm at the walls, and the tidal bands turn', () => {
    const aspect = 9 / 16;
    for (const pattern of PATTERNS) {
        const controller = started({ flow_pattern: pattern, initial_seed: 'dusk', auto_rotate: 'off' });
        controller.setAspect(aspect);
        let interior = 0;
        let wall = 0;
        for (let s = 0; s < 120; s += 4) {
            const field = run(controller, 4, 0.1).pop().field;
            for (let j = 1; j < 16; j++)
                for (let i = 1; i < 9; i++)
                    interior = Math.max(interior, Math.hypot(...forcing(field, i / 9, j / 16, aspect)));
            for (let k = 0; k <= 20; k++)
                for (const [u, v] of [[k / 20, 0.0025], [k / 20, 0.9975], [0.004, k / 20], [0.996, k / 20]])
                    wall = Math.max(wall, Math.hypot(...forcing(field, u, v, aspect)));
        }
        assert.ok(interior > 10 && wall < 0.03 * interior, `${pattern}: wall ${wall.toFixed(2)} of ${interior.toFixed(1)}`);
    }
    const tidal = started({ flow_pattern: 'tidal-shear-drift', initial_seed: 'dusk' });
    tidal.setAspect(aspect);
    const bands = tidal.step(0.1).field.primitives.slice(0, 3);
    assert.deepEqual(bands.map(p => [p.m, p.n]), [[2, 1], [3, 1], [4, 1]]);
});

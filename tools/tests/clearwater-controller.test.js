'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../wallpapers/clearwater/project.json');
const properties = require('./helpers/controls.js')(manifest);
const { createController, SLIDERS, RIPPLE, WAVES, GRAVITY, MAX_DROPS, POWER_PROFILES, rainRate } =
    require('../../wallpapers/clearwater/controller.js');

const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const make = (values, aspect = 1.6) => {
    const c = createController({ entropy: () => 0.25 });
    c.setAspect(aspect);
    c.applyUserProperties(wrap(Object.assign({ initial_seed: 'pool' }, values)));
    return c;
};
const run = (c, seconds, dt = 1 / 60) => {
    const frames = [];
    for (let i = 0; i < Math.round(seconds / dt); i++) {
        const frame = c.step(dt);
        frames.push({ drops: frame.drops, steps: frame.steps, clear: frame.clear });
    }
    return frames;
};
const dropsOf = frames => frames.flatMap(frame => frame.drops);

test('the manifest declares the eight Clearwater controls in taxonomy order', () => {
    assert.deepEqual(Object.keys(properties), [
        'color_palette', 'pool_floor', 'water_depth', 'flow_vitality', 'rainfall', 'mouse_mode', 'power_mode', 'initial_seed',
    ]);
    assert.deepEqual(SLIDERS, { water_depth: [10, 100], flow_vitality: [0, 100], rainfall: [0, 100] });
});

test('ripples stay under the stability limit of the 2D wave equation on every grid', () => {
    for (const [mode, { grid }] of Object.entries(POWER_PROFILES))
        assert.ok(RIPPLE.speed / RIPPLE.hz * grid < Math.SQRT1_2, mode);
    // The shortest wave the grid holds (lap = -8 h) decays with smoothing on.
    for (const { grid } of Object.values(POWER_PROFILES)) {
        const courant = (RIPPLE.speed / RIPPLE.hz * grid) ** 2;
        let h = 1, rate = 0;
        for (let i = 0; i < 60; i++) {
            rate = rate - 8 * courant * h - 8 * RIPPLE.smoothing * rate;
            h += rate;
        }
        assert.ok(Math.abs(h) < 1e-3, `${grid}: ${h}`);
    }
});

test('ripples advance at one fixed rate, whatever the frame rate', () => {
    for (const fps of [24, 30, 60, 97, 120]) {
        const steps = run(make(), 5, 1 / fps).reduce((sum, frame) => sum + frame.steps, 0);
        assert.ok(Math.abs(steps - 5 * RIPPLE.hz) <= 3, `${fps}: ${steps}`);
    }
});

test('the swell follows deep-water dispersion and differs by seed', () => {
    const { waves } = make().getState();
    assert.equal(waves.length, WAVES);
    for (const { kx, ky, rate } of waves)
        assert.ok(Math.abs(rate * rate - GRAVITY * Math.hypot(kx, ky)) < 1e-9);
    assert.deepEqual(make().getState().waves, waves);
    assert.notDeepEqual(make({ initial_seed: 'other' }).getState().waves, waves);
    const headings = waves.map(({ kx, ky }) => Math.atan2(ky, kx));
    assert.ok(new Set(headings.map(a => Math.floor((a + Math.PI) / (Math.PI / 2)))).size >= 3, 'waves cross');
});

test('speed 0 stills the swell and the rain while the pointer still makes ripples', () => {
    const c = make({ flow_vitality: 0, rainfall: 100 });
    const before = c.getState().waves;
    const frames = run(c, 20);
    assert.deepEqual(c.getState().waves, before);
    assert.equal(dropsOf(frames).length, 0);
    assert.ok(frames.every(frame => frame.steps > 0), 'ripples still settle');
    assert.equal(c.click(0.5, 0.5), true);
    assert.equal(c.step(1 / 60).drops.length, 1);
});

test('rain falls inside the screen at the chosen rate and never at 0', () => {
    assert.equal(dropsOf(run(make({ rainfall: 0 }), 60)).length, 0);
    for (const [aspect, area] of [[1.6, 1.6], [0.5, 2]]) {
        const drops = dropsOf(run(make({ rainfall: 60 }, aspect), 120));
        const expected = 120 * rainRate(60) * area;
        assert.ok(Math.abs(drops.length - expected) < 5 * Math.sqrt(expected), `${drops.length} vs ${expected}`);
        for (const { x, y, radius, push } of drops) {
            assert.ok(x >= 0 && x <= Math.max(1, aspect) && y >= 0 && y <= Math.max(1, 1 / aspect));
            assert.ok(radius > 0 && push < 0);
        }
    }
});

test('the same seed replays the same rain; only the seed restarts', () => {
    const replay = () => dropsOf(run(make({ rainfall: 40 }), 20));
    assert.deepEqual(replay(), replay());
    const c = make();
    assert.equal(c.step(0).clear, true);
    assert.equal(c.step(0).clear, false);
    for (const change of [{ color_palette: 'sunset' }, { pool_floor: 'sand' }, { water_depth: 90 }, { flow_vitality: 70 },
        { rainfall: 50 }, { mouse_mode: 'off' }, { power_mode: 'eco' }]) {
        assert.deepEqual(c.applyUserProperties(wrap(change)), { reset: false });
        assert.equal(c.step(0).clear, false);
    }
    assert.deepEqual(c.applyUserProperties(wrap({ initial_seed: 'new' })), { reset: true });
    assert.equal(c.step(0).clear, true);
});

test('hovering strokes softly, dragging harder, and each mouse mode allows its own', () => {
    const stroke = (mode, down) => {
        const c = make({ mouse_mode: mode, rainfall: 0 });
        for (let i = 0; i <= 5; i++) c.pointer({ x: 0.4 + 0.01 * i, y: 0.5, down }, 1.6);
        return c.step(1 / 60).drops.reduce((sum, drop) => sum - drop.push, 0);
    };
    assert.ok(stroke('hover-drag', false) > 0);
    assert.ok(stroke('hover-drag', true) > 2 * stroke('hover-drag', false));
    assert.equal(stroke('drag-only', false), 0);
    assert.ok(stroke('drag-only', true) > 0);
    assert.equal(stroke('off', true), 0);
    const off = make({ mouse_mode: 'off' });
    assert.equal(off.click(0.5, 0.5), false);
});

test('a slow stroke adds up, a jump draws nothing and drops stay within the shader limit', () => {
    const c = make({ rainfall: 0 });
    for (let i = 0; i <= 40; i++) c.pointer({ x: 0.4 + 0.0005 * i, y: 0.5, down: true }, 1.6);
    assert.ok(c.step(0).drops.length > 0);
    c.pointer(null);
    c.pointer({ x: 0.1, y: 0.1, down: true }, 1.6);
    c.pointer({ x: 0.9, y: 0.9, down: true }, 1.6);
    assert.equal(c.step(0).drops.length, 0);
    for (let i = 0; i < 100; i++) c.click(0.5, 0.5);
    assert.equal(c.step(0).drops.length, MAX_DROPS);
});

test('pausing drops queued strokes; a restored context clears once and keeps the swell', () => {
    const c = make({ rainfall: 0 });
    c.step(0);
    c.click(0.5, 0.5);
    c.setPaused(true);
    assert.equal(c.click(0.5, 0.5), false);
    c.setPaused(false);
    assert.equal(c.step(0).drops.length, 0);
    const { waves } = c.getState();
    c.setContextLost(true);
    assert.equal(c.contextRestored(), true);
    assert.deepEqual(c.getState().waves, waves);
    assert.equal(c.step(0).clear, true);
    assert.equal(c.step(0).clear, false);
});

test('Balanced rests at 30 FPS and wakes to 60 while the pointer makes waves', () => {
    const c = make();
    assert.equal(c.getState().effectiveFps, 30);
    c.click(0.5, 0.5);
    assert.equal(c.getState().effectiveFps, 60);
    run(c, 3);
    assert.equal(c.getState().effectiveFps, 30);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../wallpapers/aurelia/project.json');
const properties = require('./helpers/controls.js')(manifest);
const { createController, SLIDERS, KNOTS, LINK } = require('../../wallpapers/aurelia/controller.js');

function make (values = {}, aspect = 1.6) {
    const c = createController({ entropy: () => 0.25 });
    c.setAspect(aspect);
    c.applyUserProperties({ initial_seed: 'lagoon', ...values });
    return c;
}

function run (c, seconds, fps = 30) {
    let frame;
    for (let i = 0; i < Math.round(seconds * fps); i++) frame = c.step(1 / fps);
    return frame;
}

// Keep snapshots independent of the arrays reused for rendering.
const pose = frame => frame.animals.map(({ x, y, r, phase, spine }) => [x, y, r, phase, ...spine]);

test('the eight Aurelia controls follow taxonomy order and only the seed restarts the scene', () => {
    assert.deepEqual(Object.keys(properties), [
        'color_palette', 'sunbeams', 'jelly_count', 'flow_vitality', 'pulse_frequency', 'mouse_mode', 'power_mode', 'initial_seed',
    ]);
    assert.deepEqual(SLIDERS, { sunbeams: [0, 100], jelly_count: [1, 12], flow_vitality: [0, 100], pulse_frequency: [0, 100] });
    const c = make();
    const before = run(c, 2).time;
    assert.deepEqual(c.applyUserProperties({
        color_palette: 'ember', sunbeams: { value: -10 }, jelly_count: 19, flow_vitality: 60,
        pulse_frequency: 31.6, mouse_mode: 'off', power_mode: 'high',
    }), { reset: false });
    assert.equal(c.step(0).time, before);
    assert.deepEqual(c.getState().settings, {
        color_palette: 'ember', sunbeams: 0, jelly_count: 12, flow_vitality: 60,
        pulse_frequency: 32, mouse_mode: 'off', power_mode: 'high', initial_seed: 'lagoon',
    });
    assert.deepEqual(c.applyUserProperties({ initial_seed: 'coral' }), { reset: true });
    assert.equal(c.step(0).time, 0);
});

test('a seeded swim replays across frame rates, and speed scales simulated time', () => {
    const reference = run(make(), 4, 60);
    for (const [power_mode, fps, maxDpr] of [['eco', 24, 1], ['balanced', 30, 1.5], ['high', 60, 2]]) {
        const c = make({ power_mode });
        assert.equal(c.getState().effectiveFps, fps);
        assert.equal(c.getState().profile.maxDpr, maxDpr);
        assert.deepEqual(pose(run(c, 4, fps)), pose(reference));
    }
    assert.deepEqual(pose(run(make({ flow_vitality: 80 }), 2)), pose(reference));
    assert.notDeepEqual(pose(run(make({ initial_seed: 'reef' }), 4)), pose(reference));
});

test('the bells and trailing chains keep moving through portrait and wide resizes', () => {
    const c = make({ jelly_count: 12, flow_vitality: 100 });
    for (const aspect of [1.6, 0.5, 2.4]) {
        c.setAspect(aspect);
        const before = pose(c.step(0));
        const { animals } = run(c, 5, 24);
        assert.equal(animals.length, 12);
        assert.ok(animals.some(({ x, y }) => x > 0 && x < 1 && y > 0 && y < 1));
        for (const [i, { x, y, r, phase, spine }] of animals.entries()) {
            assert.ok([x, y, r, phase, ...spine].every(Number.isFinite));
            assert.ok(r > 0);
            assert.equal(spine.length, 4 * KNOTS);
            assert.deepEqual([spine[0], spine[1]], [0, 0], 'pinned root');
            for (let k = 4; k < spine.length; k += 4) {
                const length = Math.hypot(spine[k] - spine[k - 4], spine[k + 1] - spine[k - 3]);
                assert.ok(Math.abs(length - LINK) < 1e-6, `link ${k / 4} stretched to ${length}`);
            }
            assert.notEqual(phase, before[i][3]);
            assert.notDeepEqual([x, y], before[i].slice(0, 2));
            assert.notDeepEqual([...spine], before[i].slice(4));
        }
    }
});

test('raising the count reveals animals already in motion', () => {
    const c = make({ jelly_count: 1 });
    run(c, 3);
    c.applyUserProperties({ jelly_count: 12 });
    const middle = run(c, 0.1);
    assert.ok(middle.animals.some(a => a.visibility > 0 && a.visibility < 1));
    const full = run(c, 4.9);
    assert.ok(full.animals.every(a => a.visibility > 0.99));
    assert.deepEqual(pose(full), pose(run(make({ jelly_count: 12 }), 8)));
});

test('automatic waves follow the frequency slider', () => {
    function firstWave (pulse_frequency) {
        const c = make({ pulse_frequency });
        for (let i = 1; i <= 60 * 30; i++) {
            const frame = c.step(1 / 30);
            if (frame.waves.length) return frame.time;
        }
        return Infinity;
    }
    const normal = firstWave(50);
    assert.ok(normal >= 5 && normal <= 9 + 1/30);
    assert.ok(firstWave(100) < normal);
    assert.equal(firstWave(0), Infinity);
});

test('a click lights the nearest bell before a distant one, even with automatic waves off', () => {
    const c = make({ pulse_frequency: 0 });
    const { animals } = run(c, 2);
    const { x, y } = animals[0];
    const distance = a => Math.hypot((a.x - x) * 1.6, a.y - y);
    const far = animals.slice(0, 7).reduce((a, b) => distance(a) > distance(b) ? a : b);
    const index = animals.indexOf(far);
    assert.equal(c.click(x, y), true);
    let nearAt, farAt;
    for (let i = 0; i < 10 * 60; i++) {
        const frame = c.step(1 / 60);
        if (frame.animals[0].signal >= 0) nearAt ??= frame.time;
        if (frame.animals[index].signal >= 0) farAt ??= frame.time;
    }
    assert.ok(nearAt < farAt, `near ${nearAt}, far ${farAt}`);
    assert.equal(c.step(0).waves.length, 0);
});

test('pointer trails fade and each mouse mode gates hover, drag and click', () => {
    for (const mode of ['hover-drag', 'drag-only', 'off']) {
        const c = make({ mouse_mode: mode, pulse_frequency: 0 });
        for (const down of [false, true]) {
            for (let i = 0; i < 8; i++) {
                c.pointer({ x: 0.2 + i * 0.02, y: 0.6, down }, 1.6);
                c.step(1 / 60);
            }
            assert.equal(c.step(0).trail.length > 0, mode === 'hover-drag' || (down && mode === 'drag-only'));
            c.pointer(null);
            assert.equal(run(c, 5).trail.length, 0);
        }
        assert.equal(c.click(0.5, 0.5), mode !== 'off');
    }
});

test('rapid pointer events stay within the GPU budgets, and a reseed removes all traces', () => {
    const c = make();
    for (let i = 0; i < 80; i++) {
        const x = (i % 10) / 10;
        c.pointer({ x, y: 0.5, down: true });
        c.click(x, 0.5);
    }
    const { waves, trail } = c.step(0);
    assert.equal(waves.length, 4);
    assert.equal(trail.length, 12);
    assert.equal(waves.at(-1).x, 0.9);
    assert.equal(trail.at(-1).x, 0.9);
    c.applyUserProperties({ initial_seed: 'reef' });
    assert.equal(c.step(0).waves.length, 0);
    assert.equal(c.step(0).trail.length, 0);
});

test('speed zero freezes motion and interaction, and context restoration resumes without a jump', () => {
    const c = make();
    const before = run(c, 2), still = pose(before);
    c.applyUserProperties({ flow_vitality: 0 });
    c.pointer({ x: 0.5, y: 0.5, down: true }, 1.6);
    assert.equal(c.click(0.5, 0.5), false);
    const frozen = run(c, 4);
    assert.deepEqual(pose(frozen), still);
    assert.equal(frozen.time, before.time);
    assert.equal(frozen.trail.length, 0);
    c.applyUserProperties({ flow_vitality: 40 });
    c.tick(0);
    c.setPaused(true);
    c.setContextLost(true);
    assert.equal(c.click(0.5, 0.5), false);
    c.contextRestored();
    assert.equal(c.tick(4000), null);
    c.setPaused(false);
    const resumed = c.tick(5000);
    assert.equal(resumed.dt, 0);
    assert.deepEqual(pose(resumed), still);
    assert.ok(c.tick(5050).time > before.time);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../wallpapers/morphogen/project.json');
const properties = require('./helpers/controls.js')(manifest);
const { createController, SLIDERS, REACTION, CLIMATES, DRIFT, BREATH, HEAL_SECONDS, GROW_SECONDS, MAX_DABS, MAX_STEPS, SEEDS } =
    require('../../wallpapers/morphogen/controller.js');

const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const make = (values, aspect = 1.6) => {
    const c = createController({ entropy: () => 0.25 });
    c.setAspect(aspect);
    c.applyUserProperties(wrap(Object.assign({ initial_seed: 'sheet' }, values)));
    return c;
};
const run = (c, seconds, dt = 1 / 60) => {
    const frames = [];
    for (let i = 0; i < Math.round(seconds / dt); i++) {
        const { dabs, steps, clear, climate } = c.step(dt);
        frames.push({ dabs, steps, clear, climate });
    }
    return frames;
};
const stepsOf = frames => frames.reduce((sum, frame) => sum + frame.steps, 0);

// The shader's update on the CPU, on a small wrapped sheet.
function react (n, steps, { feed, kill }) {
    let u = new Float64Array(n * n).fill(1), v = new Float64Array(n * n);
    let u2 = new Float64Array(n * n), v2 = new Float64Array(n * n);
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) { u[(y + 20) * n + x + 24] = 0.5; v[(y + 20) * n + x + 24] = 0.35; }
    for (let s = 0; s < steps; s++) {
        for (let y = 0; y < n; y++) {
            const up = (y + 1) % n * n, at = y * n, down = (y + n - 1) % n * n;
            for (let x = 0; x < n; x++) {
                const r = (x + 1) % n, l = (x + n - 1) % n, i = at + x;
                const lap = a => 0.2 * (a[at + r] + a[at + l] + a[up + x] + a[down + x])
                    + 0.05 * (a[up + r] + a[up + l] + a[down + r] + a[down + l]) - a[i];
                const burn = u[i] * v[i] * v[i];
                u2[i] = u[i] + REACTION.du * lap(u) - burn + feed * (1 - u[i]);
                v2[i] = v[i] + REACTION.dv * lap(v) + burn - (feed + kill) * v[i];
            }
        }
        [u, u2, v, v2] = [u2, u, v2, v];
    }
    return v;
}

test('the manifest declares the eight Morphogen controls in taxonomy order', () => {
    assert.deepEqual(Object.keys(properties), [
        'color_palette', 'pattern_size', 'relief', 'flow_vitality', 'growth_pattern', 'mouse_mode', 'power_mode', 'initial_seed',
    ]);
    assert.deepEqual(SLIDERS, { pattern_size: [50, 200], relief: [0, 100], flow_vitality: [0, 100] });
});

test('every climate, and those between, grows a pattern that lives on at both ends of its drift', () => {
    const { spots, maze, coral } = CLIMATES, far = DRIFT + BREATH;
    const between = (a, b) => ({ feed: (a.feed + b.feed) / 2, kill: (a.kill + b.kill) / 2 });
    const all = { spots, spotsToMaze: between(spots, maze), maze, mazeToCoral: between(maze, coral), coral };
    for (const [name, { feed, kill }] of Object.entries(all))
        for (const drift of [-far, far]) {
            const v = react(48, 6000, { feed, kill: kill + drift });
            const covered = v.filter(value => value > 0.18).length / v.length;
            assert.ok(v.every(Number.isFinite) && covered > 0.04 && covered < 0.9, `${name} ${drift}: ${covered}`);
        }
});

test('the reaction runs at one pace, whatever the frame rate, within the step limit', () => {
    for (const fps of [24, 30, 60, 97, 120]) {
        const frames = run(make(), 5, 1 / fps);
        assert.ok(Math.abs(stepsOf(frames) - 5 * REACTION.rate) <= 2, `${fps}: ${stepsOf(frames)}`);
        assert.ok(frames.every(frame => frame.steps <= MAX_STEPS));
    }
    const fast = stepsOf(run(make({ flow_vitality: 100 }), 2, 1 / 20));
    assert.ok(Math.abs(fast - 2 * 2.5 * REACTION.rate) <= 2, String(fast));
});

test('speed 0 lets the sheet fill, then stands still except to heal what the pointer touched', () => {
    const c = make({ flow_vitality: 0 });
    const growth = stepsOf(run(c, GROW_SECONDS + 1));
    assert.ok(Math.abs(growth - GROW_SECONDS * REACTION.rate) <= 10, String(growth));
    const still = run(c, 30);
    assert.equal(stepsOf(still), 0);
    assert.equal(still.flatMap(frame => frame.dabs).length, 0);
    assert.equal(c.click(0.5, 0.5), true);
    const healing = run(c, HEAL_SECONDS + 5);
    assert.equal(healing[0].dabs.length, 1);
    assert.ok(Math.abs(stepsOf(healing) - HEAL_SECONDS * REACTION.rate) <= 10, String(stepsOf(healing)));
    assert.equal(healing.at(-1).steps, 0);
    assert.deepEqual(healing.at(-1).climate.time, 0);
});

test('a new pattern, size or screen shape gets time to grow, even at speed 0', () => {
    for (const change of [{ growth_pattern: 'spots' }, { pattern_size: 180 }, { pattern_size: 50 }]) {
        const c = make({ flow_vitality: 0 });
        run(c, GROW_SECONDS + 1);
        c.applyUserProperties(wrap(change));
        const frames = run(c, 200), seconds = GROW_SECONDS * Math.max(1, 100 / (change.pattern_size || 100));
        assert.ok(Math.abs(stepsOf(frames) - seconds * REACTION.rate) <= 10, `${JSON.stringify(change)}: ${stepsOf(frames)}`);
        assert.ok(frames.some(frame => frame.dabs.length), 'sprouts can fill what the change left bare');
        assert.equal(frames.at(-1).steps, 0);
        c.applyUserProperties(wrap({ color_palette: 'ink', relief: 20 }));
        assert.equal(stepsOf(run(c, 5)), 0);
    }
    const turned = make({ flow_vitality: 0 });
    run(turned, GROW_SECONDS + 1);
    for (let i = 0; i < 60; i++) {
        turned.setAspect(i % 2 ? 1.6 : 1.602);
        assert.equal(turned.step(1 / 60).steps, 0, 'rounding is no new shape');
    }
    turned.setAspect(0.6);
    assert.ok(Math.abs(stepsOf(run(turned, 200)) - GROW_SECONDS * REACTION.rate) <= 10);
    const small = make({ flow_vitality: 0, pattern_size: 50 });
    assert.ok(Math.abs(stepsOf(run(small, 200)) - 2 * GROW_SECONDS * REACTION.rate) <= 10);
});

test('a chosen pattern holds its climate; the default wanders through all of them', () => {
    for (const name of ['spots', 'maze', 'coral']) {
        const c = make({ growth_pattern: name });
        run(c, 60, 1 / 20);
        for (const { climate } of run(c, 300, 1 / 20)) {
            assert.ok(Math.abs(climate.feed - CLIMATES[name].feed) < 1e-4, name);
            assert.ok(Math.abs(climate.kill - CLIMATES[name].kill) < 5e-4, name);
        }
    }
    const feeds = run(make(), 3600, 1 / 20).map(({ climate }) => climate.feed);
    assert.ok(Math.min(...feeds) < 0.032 && Math.max(...feeds) > 0.052);
    const jump = feeds.slice(1).reduce((most, feed, i) => Math.max(most, Math.abs(feed - feeds[i])), 0);
    assert.ok(jump < 1e-4, `no sudden change: ${jump}`);
});

test('sprouts keep turning up inside the screen', () => {
    for (const aspect of [1.6, 0.5]) {
        const dabs = run(make({}, aspect), 300).flatMap(frame => frame.dabs);
        assert.ok(dabs.length > 20 && dabs.length < 60, String(dabs.length));
        for (const { x, y, amount } of dabs)
            assert.ok(x >= 0 && x <= Math.max(1, aspect) && y >= 0 && y <= Math.max(1, 1 / aspect) && amount > 0);
    }
});

test('the same seed starts and grows alike; only the seed starts over', () => {
    const c = make();
    assert.equal(c.starts().length, SEEDS);
    assert.deepEqual(c.starts(), make().starts());
    assert.notDeepEqual(c.starts(), make({ initial_seed: 'other' }).starts());
    assert.deepEqual(run(make(), 30), run(make(), 30));
    assert.equal(c.step(0).clear, true);
    for (const change of [{ color_palette: 'ink' }, { pattern_size: 150 }, { relief: 0 }, { flow_vitality: 70 },
        { growth_pattern: 'coral' }, { mouse_mode: 'off' }, { power_mode: 'eco' }]) {
        assert.deepEqual(c.applyUserProperties(wrap(change)), { reset: false });
        assert.equal(c.step(0).clear, false);
    }
    assert.deepEqual(c.applyUserProperties(wrap({ initial_seed: 'new' })), { reset: true });
    assert.equal(c.step(0).clear, true);
});

test('a hover wipes, a drag plants, a click clears, and each mouse mode allows its own', () => {
    const stroke = (mode, down) => {
        const c = make({ mouse_mode: mode });
        for (let i = 0; i <= 5; i++) c.pointer({ x: 0.4 + 0.02 * i, y: 0.5, down }, 1.6);
        return c.step(1 / 60).dabs.map(dab => Math.sign(dab.amount));
    };
    assert.ok(stroke('hover-drag', false).length > 0 && stroke('hover-drag', false).every(sign => sign < 0));
    assert.ok(stroke('hover-drag', true).length > 0 && stroke('hover-drag', true).every(sign => sign > 0));
    assert.equal(stroke('drag-only', false).length, 0);
    assert.ok(stroke('drag-only', true).length > 0);
    assert.equal(stroke('off', true).length, 0);
    assert.equal(make({ mouse_mode: 'off' }).click(0.5, 0.5), false);
    const c = make();
    for (let i = 0; i < 100; i++) c.click(0.5, 0.5);
    const { dabs } = c.step(0);
    assert.equal(dabs.length, MAX_DABS);
    assert.ok(dabs.every(dab => dab.amount === -1));
});

test('pausing drops queued touches; a restored context starts over once', () => {
    const c = make();
    c.step(0);
    c.click(0.5, 0.5);
    c.setPaused(true);
    assert.equal(c.click(0.5, 0.5), false);
    c.setPaused(false);
    assert.equal(c.step(0).dabs.length, 0);
    c.setContextLost(true);
    assert.equal(c.contextRestored(), true);
    assert.equal(c.step(0).clear, true);
    assert.equal(c.step(0).clear, false);
});

test('Balanced rests at 30 FPS and wakes to 60 after a touch, not for a sprout', () => {
    const c = make();
    run(c, 60);
    assert.equal(c.getState().effectiveFps, 30);
    c.click(0.5, 0.5);
    assert.equal(c.getState().effectiveFps, 60);
    run(c, 3);
    assert.equal(c.getState().effectiveFps, 30);
});

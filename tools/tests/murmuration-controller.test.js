'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../wallpapers/murmuration/project.json');
const properties = require('./helpers/controls.js')(manifest);
const { createController, SLIDERS, BIRDS } = require('../../wallpapers/murmuration/controller.js');
const { VIEW, EYE, MIDDLE, STEP, NEIGHBOURS, REFRESH, CELL, SLOWEST, FASTEST, FEAR } =
    require('../../wallpapers/murmuration/flock.js');

const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const make = (values, aspect = 1.6) => {
    const c = createController({ entropy: () => 0.25 });
    c.setAspect(aspect);
    c.applyUserProperties(wrap(Object.assign({ initial_seed: 'dusk', flock_size: 10 }, values)));
    return c;
};
const run = (c, seconds, dt = STEP) => {
    let frame;
    for (let i = 0; i < Math.round(seconds / dt); i++) frame = c.step(dt);
    return frame;
};
// Birds as the viewer sees them, in metres on the screen plane.
const seen = flock => Array.from({ length: flock.count }, (_, i) => {
    const p = flock.positions, near = EYE / (EYE - p[3 * i + 2]);
    return { x: p[3 * i] * near, y: MIDDLE + (p[3 * i + 1] - MIDDLE) * near };
});
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const spread = values => { const m = mean(values); return Math.sqrt(mean(values.map(v => (v - m) ** 2))); };

test('the manifest declares the eight Murmuration controls in taxonomy order', () => {
    assert.deepEqual(Object.keys(properties), [
        'color_palette', 'landscape', 'flock_size', 'flow_vitality', 'cohesion', 'mouse_mode', 'power_mode', 'initial_seed',
    ]);
    assert.deepEqual(SLIDERS, { flock_size: [10, 100], flow_vitality: [0, 100], cohesion: [0, 100] });
});

test('a bird minds its nearest neighbours', () => {
    const c = make({ flock_size: 20 });
    const { flock } = run(c, 3);
    // Every bird looks round once within REFRESH steps, at the places before that step.
    let checked = 0;
    for (let turn = 0; turn < REFRESH; turn++) {
        const old = flock.near.slice(), { before: p } = c.step(STEP).flock;
        for (let i = 0; i < flock.count; i++) {
            const mine = flock.near.subarray(NEIGHBOURS * i, NEIGHBOURS * (i + 1));
            if (mine.every((j, k) => j === old[NEIGHBOURS * i + k])) continue;
            const far = j => Math.hypot(p[3 * j] - p[3 * i], p[3 * j + 1] - p[3 * i + 1], p[3 * j + 2] - p[3 * i + 2]);
            const nearest = Array.from({ length: flock.count }, (_, j) => j).filter(j => j !== i && far(j) < CELL - 1e-3)
                .sort((a, b) => far(a) - far(b)).slice(0, NEIGHBOURS);
            for (const j of nearest) assert.ok(mine.includes(j), `${i} misses ${j} at ${far(j)}`);
            checked++;
        }
    }
    assert.ok(checked > flock.count / 2, String(checked));
});

test('the flock stays in the sky, on the screen and within flying speed', () => {
    for (const [aspect, values] of [[1.6, {}], [1.6, { cohesion: 0, flock_size: 30 }], [2.4, { cohesion: 100 }], [0.5, {}]]) {
        const c = make(values, aspect);
        let quiet = 9;
        for (let i = 0; i < 90; i++) {
            const { flock } = run(c, 1);
            quiet = c.getState().falcon ? 0 : quiet + 1;
            if (i % 3) continue;
            const birds = seen(flock);
            const inside = birds.filter(({ x, y }) => Math.abs(x) < VIEW * aspect / 2 && y > 0.2 * VIEW && y < VIEW);
            // A falcon may drive many over the edge; they need some seconds to return.
            const least = quiet > 6 ? 0.8 : 0.15;
            assert.ok(inside.length > least * birds.length, `aspect ${aspect}, ${i} s: ${inside.length} of ${birds.length}`);
            const v = flock.velocities;
            const speeds = birds.map((_, k) => Math.hypot(v[3 * k], v[3 * k + 1], v[3 * k + 2]));
            assert.ok(Math.min(...speeds) > SLOWEST - 0.01 && Math.max(...speeds) < FASTEST + 0.01);
        }
    }
});

test('the flock keeps changing between ball and ribbon, and cohesion gathers it', () => {
    const lengths = cohesion => {
        const c = make({ cohesion });
        return Array.from({ length: 60 }, () => {
            const birds = seen(run(c, 2).flock);
            return Math.hypot(spread(birds.map(b => b.x)), spread(birds.map(b => b.y)));
        });
    };
    const loose = lengths(0), close = lengths(100);
    assert.ok(Math.max(...loose) > 2 * Math.min(...loose), `${Math.min(...loose)}..${Math.max(...loose)}`);
    assert.ok(mean(loose) > 1.4 * mean(close), `${mean(loose)} vs ${mean(close)}`);
});

test('the flock flies at one pace, whatever the frame rate, and follows the speed', () => {
    const flown = (fps, flow_vitality) => {
        const c = make({ flow_vitality });
        const start = c.step(0).time;
        return run(c, 6, 1 / fps).time - start;
    };
    for (const fps of [24, 30, 60, 97, 120]) assert.ok(Math.abs(flown(fps, 40) - 6) < 0.05, String(fps));
    assert.ok(Math.abs(flown(30, 100) - 15) < 0.05);
    assert.equal(flown(30, 0), 0);
});

test('the picture moves smoothly between two steps of the flock', () => {
    const c = make();
    c.step(0);
    const blends = Array.from({ length: 6 }, () => c.step(STEP / 3).blend);
    assert.ok(blends.every(blend => blend >= 0 && blend <= 1));
    assert.ok(Math.abs(blends[1] - blends[0] - 1 / 3) < 1e-6);
});

test('a falcon comes now and then, scatters the flock and leaves it to close up again', () => {
    const c = make(), calm = make({ flock_size: 20 });
    let visits = 0, was = false;
    for (let i = 0; i < 300 * 4; i++) {
        run(c, 0.25);
        const here = !!c.getState().falcon;
        if (here && !was) visits++;
        was = here;
    }
    assert.ok(visits >= 4 && visits <= 14, String(visits));
    // Without birds near it a falcon changes nothing, so compare the flock
    // while hunted with the same flock at rest.
    let widest = 0;
    while (!calm.getState().falcon) run(calm, 0.25);
    const before = spread(seen(calm.step(0).flock).map(b => b.y));
    while (calm.getState().falcon) widest = Math.max(widest, spread(seen(run(calm, 0.25).flock).map(b => b.y)));
    assert.ok(widest > 1.2 * before, `${before} -> ${widest}`);
});

test('a falcon comes and goes only out of sight, on every shape of screen', () => {
    for (const aspect of [0.5, 1.6, 2.4, 3.5]) {
        const c = make({}, aspect);
        let visits = 0, last = null;
        for (let i = 0; i < 200 / STEP; i++) {
            c.step(STEP);
            const { falcon } = c.getState();
            if (!!falcon !== !!last) {
                const { x, y, z } = falcon || last, near = EYE / (EYE - z);
                assert.ok(Math.abs(x) * near > VIEW * aspect / 2 + 2 || MIDDLE + (y - MIDDLE) * near > VIEW + 2,
                    `aspect ${aspect}: ${falcon ? 'comes' : 'goes'} at ${x}, ${y}`);
                if (falcon) visits++;
            } else if (falcon) assert.deepEqual(falcon.before, [last.x, last.y, last.z]);
            last = falcon;
        }
        assert.ok(visits >= 2, `aspect ${aspect}: ${visits}`);
    }
});

test('a click scatters alike in every mouse mode that allows it, through press and release', () => {
    const left = mode => {
        const c = make({ flock_size: 30, cohesion: 100, mouse_mode: mode });
        run(c, 5);
        const birds = seen(c.step(0).flock), x = mean(birds.map(b => b.x)), y = mean(birds.map(b => b.y));
        const at = { x: x / (1.6 * VIEW) + 0.5, y: y / VIEW };
        c.click(at.x, at.y);
        for (let i = 0; i < 3; i++) {
            c.pointer(Object.assign({ down: true }, at), 1.6);
            c.step(STEP);
        }
        c.pointer(Object.assign({ down: false }, at), 1.6);
        const { flock } = run(c, 0.7);
        return seen(flock).filter(b => Math.hypot(b.x - x, b.y - y) < 5).length;
    };
    const off = left('off');
    assert.ok(off > 40, String(off));
    for (const mode of ['hover-drag', 'drag-only']) assert.ok(left(mode) < 0.1 * off, `${mode}: ${left(mode)} of ${off}`);
});

test('the first pictures fit the screen even when its shape is learnt late', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
        const c = createController({ entropy: () => 0.25 });
        c.applyUserProperties(wrap({ initial_seed: seed, flock_size: 10 }));
        c.step(STEP);
        c.setAspect(0.5);
        const birds = seen(c.step(STEP).flock);
        const inside = birds.filter(b => Math.abs(b.x) < VIEW / 4).length / birds.length;
        assert.ok(inside > 0.8, `${seed}: ${inside}`);
        const { flock } = c.step(0), x = flock.positions[0];
        c.setAspect(1.6);
        c.step(0);
        assert.equal(flock.positions[0], x, 'later changes are flown, not jumped');
    }
});

test('the pointer clears the birds it covers, at any depth, and they come back', () => {
    const c = make({ flock_size: 30, cohesion: 100 }), twin = make({ flock_size: 30, cohesion: 100 });
    run(c, 5);
    run(twin, 5);
    const birds = seen(c.step(0).flock), x = mean(birds.map(b => b.x)), y = mean(birds.map(b => b.y));
    const covered = flock => seen(flock).filter(b => Math.hypot(b.x - x, b.y - y) < FEAR / 3).length;
    let hunted, left;
    for (let i = 0; i < 30; i++) {
        c.pointer({ x: x / (1.6 * VIEW) + 0.5 + 1e-6 * i, y: y / VIEW, down: false }, 1.6);
        hunted = c.step(STEP);
        left = twin.step(STEP);
    }
    assert.ok(covered(left.flock) > 40, String(covered(left.flock)));
    assert.ok(covered(hunted.flock) < 0.35 * covered(left.flock), `${covered(hunted.flock)} of ${covered(left.flock)}`);
    c.pointer(null);
    const apart = seen(run(c, 10).flock), alone = seen(run(twin, 10).flock);
    assert.ok(spread(apart.map(b => b.x)) < 1.5 * spread(alone.map(b => b.x)) + 2);
});

test('each mouse mode allows its own, and a resting pointer lets the birds return', () => {
    const scared = (mode, down) => {
        const c = make({ mouse_mode: mode });
        c.pointer({ x: 0.4, y: 0.5, down }, 1.6);
        return !!c.getState().scare;
    };
    assert.equal(scared('hover-drag', false), true);
    assert.equal(scared('hover-drag', true), true);
    assert.equal(scared('drag-only', false), false);
    assert.equal(scared('drag-only', true), true);
    assert.equal(scared('off', true), false);
    assert.equal(make({ mouse_mode: 'off' }).click(0.5, 0.5), false);
    const c = make();
    for (let i = 0; i < 60; i++) {
        c.pointer({ x: 0.4, y: 0.5, down: false }, 1.6);
        c.step(STEP);
    }
    assert.equal(c.getState().scare, null);
    assert.equal(c.click(0.5, 0.5), true);
    assert.ok(c.getState().scare);
});

test('the same seed flies the same way; only the seed starts over', () => {
    const flown = seed => Array.from(run(make({ initial_seed: seed }), 5).flock.positions.subarray(0, 300));
    assert.deepEqual(flown('a'), flown('a'));
    assert.notDeepEqual(flown('a'), flown('b'));
    const c = make();
    const { flock } = run(c, 5);
    for (const change of [{ color_palette: 'mist' }, { landscape: 'hills' }, { flow_vitality: 70 }, { cohesion: 90 },
        { mouse_mode: 'off' }, { power_mode: 'eco' }]) {
        assert.deepEqual(c.applyUserProperties(wrap(change)), { reset: false });
        assert.equal(c.step(0).flock, flock);
    }
    const first = Array.from(flock.positions.subarray(0, 30));
    for (const size of [60, 25]) {
        assert.deepEqual(c.applyUserProperties(wrap({ flock_size: size })), { reset: false });
        assert.equal(c.step(0).flock.count, size * BIRDS);
        assert.deepEqual(Array.from(flock.positions.subarray(0, 30)), first, 'birds in the air stay there');
        assert.ok(flock.near.subarray(0, NEIGHBOURS * flock.count).every(j => j < flock.count));
        run(c, 1);
        first.splice(0, 30, ...flock.positions.subarray(0, 30));
    }
    assert.deepEqual(c.applyUserProperties(wrap({ initial_seed: 'new' })), { reset: true });
    assert.notEqual(c.step(0).flock, flock);
});

test('at speed 0 a new shape, size or screen shows at once and then stands still', () => {
    const c = make({ flow_vitality: 0, cohesion: 100 });
    const copy = () => Array.from(c.step(STEP).flock.positions.subarray(0, 3000));
    let last = copy();
    const { time } = c.step(0);
    assert.deepEqual(copy(), last);
    for (const change of [() => c.applyUserProperties(wrap({ cohesion: 0 })), () => c.applyUserProperties(wrap({ flock_size: 30 })),
        () => c.setAspect(2), () => c.setAspect(0.5)]) {
        change();
        const next = copy();
        assert.notDeepEqual(next, last);
        assert.deepEqual(copy(), next);
        last = next;
    }
    const birds = seen(c.step(0).flock);
    assert.ok(birds.filter(b => Math.abs(b.x) < VIEW / 4).length > 0.8 * birds.length);
    assert.ok(Math.abs(c.step(0).time - time) < 1e-6);
});

test('pausing lets the scare go; a restored context keeps the flock', () => {
    const c = make();
    const { flock } = run(c, 2);
    c.click(0.5, 0.5);
    c.setPaused(true);
    assert.equal(c.getState().scare, null);
    assert.equal(c.click(0.5, 0.5), false);
    c.setPaused(false);
    c.setContextLost(true);
    assert.equal(c.contextRestored(), true);
    assert.equal(c.step(0).flock, flock);
});

test('Balanced rests at 30 FPS and wakes to 60 for the pointer, unless all stands still', () => {
    const c = make();
    c.step(0);
    assert.equal(c.getState().effectiveFps, 30);
    c.click(0.5, 0.5);
    assert.equal(c.getState().effectiveFps, 60);
    run(c, 3);
    assert.equal(c.getState().effectiveFps, 30);
    const still = make({ flow_vitality: 0 });
    still.click(0.5, 0.5);
    assert.equal(still.getState().effectiveFps, 30);
});

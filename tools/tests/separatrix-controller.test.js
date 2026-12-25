'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const manifest = require('../../wallpapers/separatrix/project.json');
const properties = require('./helpers/controls.js')(manifest);
const { SHAPE } = require('../../wallpapers/separatrix/equilibrium.js');
const view = require('../../wallpapers/separatrix/view.js');
const { createController, SLIDERS, MODEL, RATE, MAX_STEPS, MAX_PUFFS, WARM_STEPS, RIPPLES } =
    require('../../wallpapers/separatrix/controller.js');

const { plasma, NX, NY, EDGE } = view;
const wrap = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
const make = (values, aspect = 1.6) => {
    const c = createController({ entropy: () => 0.25 });
    c.setAspect(aspect);
    c.applyUserProperties(wrap(Object.assign({ initial_seed: 'shot' }, values)));
    return c;
};
const settle = c => { while (c.getState().warm > 0) c.step(1 / 30); return c; };
const run = (c, seconds, dt = 1 / 60) => Array.from({ length: Math.round(seconds / dt) }, () => c.step(dt));
const stepsOf = frames => frames.reduce((sum, frame) => sum + frame.steps, 0);
// Screen points on the outer edge of the plasma, in each view.
const cut = view.camera('section', 1.6);
const ON_EDGE = {
    inside: { x: 0.72, y: 0.5 },
    section: { x: 0.5 + (plasma.outer[0] - cut.centre[0]) / (2 * cut.half * 1.6), y: 0.5 + (0.02 - cut.centre[1]) / (2 * cut.half) },
};

test('the manifest declares the eight Separatrix controls in taxonomy order', () => {
    assert.deepEqual(Object.keys(properties), [
        'color_palette', 'viewpoint', 'flow_vitality', 'confinement', 'heating', 'mouse_mode', 'power_mode', 'initial_seed',
    ]);
    assert.deepEqual(SLIDERS, { flow_vitality: [0, 100], heating: [0, 100] });
});

test('the flux solves the Grad-Shafranov equation', () => {
    const { psi } = plasma, h = 1e-3;
    for (let x = 0.78; x < 1.24; x += 0.05) for (let y = -0.4; y < 0.4; y += 0.1) {
        const p = psi(x, y), e = psi(x + h, y), w = psi(x - h, y), n = psi(x, y + h), s = psi(x, y - h);
        const operator = (e - 2 * p + w) / (h * h) - (e - w) / (2 * h * x) + (n - 2 * p + s) / (h * h);
        assert.ok(Math.abs(operator - ((1 - SHAPE.A) * x * x + SHAPE.A)) < 1e-4, `${x}, ${y}: ${operator}`);
    }
});

test('the plasma is a lower single null of the wanted shape', () => {
    const { psi, gradient, outer, inner, top, xPoint, axis, psiN } = plasma;
    for (const point of [outer, inner, top, xPoint]) assert.ok(Math.abs(psi(...point)) < 1e-10);
    assert.ok(Math.hypot(...gradient(...xPoint)) < 1e-10, 'no poloidal field at the X-point');
    assert.ok(Math.hypot(...gradient(...axis)) < 1e-10 && Math.abs(psiN(...axis)) < 1e-12);
    assert.ok(axis[0] > 1 && axis[0] < outer[0], 'the axis is shifted outwards');
    assert.ok(xPoint[1] < 0 && psiN(xPoint[0], xPoint[1] - 0.05) < 1, 'a private region lies below the X-point');
    // The mirrored point above is outside the plasma: there is only one null.
    assert.ok(psiN(xPoint[0], -xPoint[1]) > 1);
});

test('the safety factor rises outwards to the wanted q95', () => {
    const q = [0.1, 0.3, 0.5, 0.7, 0.9, 0.95, 0.99].map(plasma.q);
    assert.ok(q.every((value, i) => !i || value > q[i - 1]), q.join());
    assert.ok(Math.abs(plasma.q(0.95) - SHAPE.q95) < 1e-6);
    assert.ok(q[0] > 1);
});

test('a traced field line stays on its surface and turns q times in all', () => {
    const { trace, midplane, psi, psiAxis, axis, F } = plasma;
    for (const level of [0.8, 0.95]) {
        const target = (1 - level) * psiAxis;
        // The same surface just above and just below the inner midplane.
        let low = 0.72, high = axis[0];
        for (let i = 0; i < 60; i++) {
            const middle = (low + high) / 2;
            if (psi(middle, axis[1]) > target) low = middle; else high = middle;
        }
        const over = trace(low, axis[1] + 1e-6), under = trace(low, axis[1] - 1e-6);
        assert.ok(Math.abs(over.radius - midplane(target)) < 1e-3 && Math.abs(under.radius - midplane(target)) < 1e-3);
        assert.ok(over.angle > 0 && under.angle < 0);
        const turns = F * (over.angle - under.angle) / (2 * Math.PI);
        assert.ok(Math.abs(turns / plasma.q(level) - 1) < 0.02, `${level}: ${turns}`);
    }
});

test('cells of the turbulent plane are square across the field and close round the torus', () => {
    const along = 2 * Math.PI * plasma.outer[0] * plasma.pitch / (view.PERIODS * NY);
    assert.ok(Math.abs(along / view.CELL - 1) < 0.05, String(along / view.CELL));
    const at = view.cellAt(1.2, 0.1, 0.4), once = view.cellAt(1.2, 0.1, 0.4 + 2 * Math.PI);
    const gap = Math.abs(at.y - once.y);
    assert.ok(Math.min(gap, NY - gap) < 1e-6 && Math.abs(at.x - once.x) < 1e-9);
    assert.ok(Math.abs(view.cellAt(plasma.outer[0], 1e-3 + plasma.axis[1], 0).x - EDGE) < 0.5);
});

test('the wall encloses the separatrix and catches both divertor legs', () => {
    const inside = (x, y) => view.WALL.reduce((odd, [ax, ay], i) => {
        const [bx, by] = view.WALL[(i + 1) % view.WALL.length];
        return (ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay) ? !odd : odd;
    }, false);
    for (const point of [plasma.outer, plasma.inner, plasma.top, plasma.xPoint]) assert.ok(inside(...point), point.join());
    assert.ok(!inside(0.70, 0) && !inside(1.32, 0) && !inside(1, 0.5) && !inside(1, -0.62));
});

test('the cross-section shows the whole vessel on every shape of screen', () => {
    for (const aspect of [0.45, 0.75, 1, 1.6, 2.4, 3.5]) {
        const { half, centre } = view.camera('section', aspect);
        for (const [x, y] of view.WALL)
            assert.ok(Math.abs(x - centre[0]) < half * aspect && Math.abs(y - centre[1]) < half, `aspect ${aspect}: ${x}, ${y}`);
    }
});

test('the imposed flow leaves the time step a margin', () => {
    // Third-order stiffly stable steps with central differences allow about 0.62 cells.
    for (const confinement of ['l-mode', 'h-mode']) for (const heating of [0, 50, 100]) {
        const [core, shear, curvature] = settle(make({ confinement, heating })).step(0).drive;
        assert.ok(shear * MODEL.dt < 0.45, `${confinement} ${heating}`);
        assert.ok(curvature > 0 && curvature < 0.006 && Math.abs(core) <= 0.35 + 1e-9);
    }
    assert.ok(MODEL.diffusion * MODEL.dt < 0.1 && MODEL.viscosity * MODEL.dt < 0.1);
});

test('heating drives harder, and only H-mode shears the edge and may crash', () => {
    const frame = values => settle(make(values)).step(0);
    const cold = frame({ heating: 0 }), hot = frame({ heating: 100 });
    assert.ok(hot.drive[0] > cold.drive[0] && hot.drive[2] > cold.drive[2]);
    assert.equal(hot.crash[1], 0);
    const quiet = frame({ confinement: 'h-mode' });
    assert.ok(quiet.drive[1] > 10 * frame({}).drive[1]);
    assert.equal(quiet.crash[1], 1);
    // The threshold lies below the density step the core can hold up.
    assert.ok(quiet.crash[0] > 0 && quiet.crash[0] < 0.6 * Math.exp(quiet.drive[0]));
});

test('a change of confinement or heating eases in without starting over', () => {
    const c = settle(make());
    c.applyUserProperties(wrap({ confinement: 'h-mode', heating: 100 }));
    const shear = run(c, 12).map(({ drive }) => drive[1]);
    assert.ok(shear.every((value, i) => !i || (value >= shear[i - 1] && value - shear[i - 1] < 0.01)));
    assert.ok(Math.abs(shear.at(-1) - 0.42) < 0.005);
});

test('the plasma runs at one pace, whatever the frame rate, within the step limit', () => {
    for (const fps of [24, 30, 60, 97, 120]) {
        const frames = run(settle(make()), 5, 1 / fps);
        assert.ok(Math.abs(stepsOf(frames) * MODEL.dt - 5 * RATE) <= 3, `${fps}: ${stepsOf(frames)}`);
        assert.ok(frames.every(({ steps }) => steps <= MAX_STEPS));
    }
    const fast = stepsOf(run(settle(make({ flow_vitality: 100 })), 2, 1 / 20));
    assert.ok(Math.abs(fast * MODEL.dt - 2 * 2.5 * RATE) <= 3, String(fast));
});

test('turbulence develops behind a fade-in, even at speed 0, which then stands still', () => {
    const c = make({ flow_vitality: 0 });
    const frames = [];
    while (c.getState().warm > 0) frames.push(c.step(1 / 30));
    assert.equal(stepsOf(frames), WARM_STEPS);
    assert.ok(frames.length < 90, 'the picture is there within three seconds');
    assert.ok(frames[0].shown < 0.1 && frames.at(-1).shown === 1);
    assert.equal(stepsOf(run(c, 5)), 0);
    c.click(ON_EDGE.inside.x, ON_EDGE.inside.y);
    c.step(1 / 30);
    c.applyUserProperties(wrap({ flow_vitality: 40 }));
    assert.equal(run(c, 1).flatMap(({ puffs }) => puffs).length, 0, 'no stale puff once it moves again');
});

test('the same seed starts alike; only the seed starts over', () => {
    const c = make();
    const first = c.step(0);
    assert.equal(first.clear, true);
    assert.equal(first.ripples.length, RIPPLES);
    for (const [waves, , x] of first.ripples) assert.ok(Number.isInteger(waves) && x > 0 && x < NX);
    assert.deepEqual(first.ripples, make().step(0).ripples);
    assert.notDeepEqual(first.ripples, make({ initial_seed: 'other' }).step(0).ripples);
    for (const change of [{ color_palette: 'lithium' }, { viewpoint: 'section' }, { flow_vitality: 70 },
        { confinement: 'h-mode' }, { heating: 90 }, { mouse_mode: 'off' }, { power_mode: 'eco' }]) {
        assert.deepEqual(c.applyUserProperties(wrap(change)), { reset: false });
        assert.equal(c.step(0).clear, false);
    }
    assert.deepEqual(c.applyUserProperties(wrap({ initial_seed: 'new' })), { reset: true });
    assert.equal(c.step(0).clear, true);
});

test('a click fires one dense filament at the edge under the pointer, in both views', () => {
    for (const viewpoint of ['inside', 'section']) {
        const c = settle(make({ viewpoint })), { x, y } = ON_EDGE[viewpoint];
        assert.equal(c.click(x, y), true, viewpoint);
        const puffs = run(c, 0.2).flatMap(frame => frame.puffs);
        assert.equal(puffs.length, 1);
        assert.ok(puffs[0].x > EDGE - 40 && puffs[0].x < NX && puffs[0].y >= 0 && puffs[0].y < NY && puffs[0].amount === 1);
        assert.equal(c.click(0.02, 0.5), false, 'nothing to hit there');
    }
});

test('hovering breathes less gas than dragging, and each mouse mode allows its own', () => {
    const stroke = (mode, down) => {
        const c = settle(make({ mouse_mode: mode }));
        for (let i = 0; i <= 5; i++) c.pointer({ x: ON_EDGE.inside.x, y: 0.4 + 0.04 * i, down }, 1.6);
        return run(c, 0.2).flatMap(({ puffs }) => puffs).reduce((sum, puff) => sum + puff.amount, 0);
    };
    assert.ok(stroke('hover-drag', false) > 0 && stroke('hover-drag', true) > 2 * stroke('hover-drag', false));
    assert.equal(stroke('drag-only', false), 0);
    assert.ok(stroke('drag-only', true) > 0);
    assert.equal(stroke('off', true), 0);
    assert.equal(make({ mouse_mode: 'off' }).click(0.72, 0.5), false);
    const c = settle(make());
    for (let i = 0; i < 50; i++) c.click(ON_EDGE.inside.x, ON_EDGE.inside.y);
    assert.equal(c.getState().puffs, MAX_PUFFS);
});

test('pausing drops queued puffs; a restored context starts over once', () => {
    const c = settle(make());
    c.click(ON_EDGE.inside.x, ON_EDGE.inside.y);
    c.setPaused(true);
    assert.equal(c.click(ON_EDGE.inside.x, ON_EDGE.inside.y), false);
    c.setPaused(false);
    assert.equal(run(c, 0.2).flatMap(({ puffs }) => puffs).length, 0);
    c.setContextLost(true);
    assert.equal(c.contextRestored(), true);
    assert.equal(c.step(0).clear, true);
    assert.equal(c.step(0).clear, false);
});

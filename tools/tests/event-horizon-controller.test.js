'use strict';

// Event Horizon: light paths against known general-relativity results, and
// the camera, disk clock and gas clumps through the controller's interface.
//
// Run: node --test tools/tests/event-horizon-controller.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'event-horizon');
const { createController, DISK, SPIN, CLUMPS, CLUMP_LIFE, VIEW, diskRate } = require(path.join(PACKAGE, 'controller.js'));
const geodesics = require(path.join(PACKAGE, 'geodesics.js'));

function started (settings) {
    const c = createController({ entropy: () => 0.5 });
    c.applyUserProperties(Object.fromEntries(Object.entries({ initial_seed: 'test', ...settings }).map(([k, value]) => [k, { value }])));
    return c;
}

function run (c, seconds, fps = 60, each = () => {}) {
    const from = run.clock = (run.clock || 0) + 1000;
    for (let i = 0; i <= seconds * fps; i++) {
        const frame = c.tick(run.clock = from + i * 1000 / fps);
        if (frame) each(frame);
    }
}

test('weak deflection follows Einstein to second order', () => {
    const far = 1e5;
    for (const b of [40, 80, 160]) {
        const angle = Math.asin(b * Math.sqrt(1 - 1 / far) / far);
        const { escape } = geodesics.trace(far, angle, 20001);
        const bend = escape - (Math.PI - angle);
        const expected = 2 / b + 15 * Math.PI / 16 / (b * b);
        assert.ok(Math.abs(bend / expected - 1) < 0.01, `b = ${b}: ${bend} against ${expected}`);
    }
});

test('the shadow edge separates captured from escaping light', () => {
    const edge = geodesics.shadowAngle(VIEW.distance);
    assert.ok(Math.abs(geodesics.impact(VIEW.distance, edge) - 1.5 * Math.sqrt(3)) < 1e-9);
    const inside = geodesics.trace(VIEW.distance, edge * 0.98, 400);
    assert.equal(inside.escape, 0);
    assert.equal(inside.values.at(-1), geodesics.SWALLOWED);
    assert.ok(geodesics.trace(VIEW.distance, edge * 1.02, 400).escape > Math.PI);
});

test('the path table is finite and bends less with distance from the hole', () => {
    const table = geodesics.createTable(VIEW.distance, 128, 96);
    assert.ok(table.data.every(Number.isFinite));
    let last = Infinity;
    for (let x = 80; x < 128; x++) {
        const angle = table.edge + (table.maxAngle - table.edge) * ((2 * (x + 0.5) / 128 - 1) ** 2);
        const bend = table.data[(x) * 4 + 1] - (Math.PI - angle);
        assert.ok(bend < last, `column ${x}`);
        last = bend;
    }
});

test('disk light is redshifted at rest and boosted on the approaching side', () => {
    const r = 5;
    const still = geodesics.shift(r, 0), towards = geodesics.shift(r, 4), away = geodesics.shift(r, -4);
    assert.ok(Math.abs(still - Math.sqrt(1 - 1.5 / r)) < 1e-12);
    assert.ok(towards > 1 && towards > still && away < still);
    assert.ok(geodesics.orbit(3) > geodesics.orbit(6));
});

test('gas that comes towards the viewer is the brighter side', () => {
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const x of [0.3, 0.7]) {
        // Follow a real clump for its direction of motion in space.
        const c = started({ flow_vitality: 50, mouse_mode: 'hover-drag' });
        run(c, 0.1);
        c.click(x, 0.5);
        const places = [];
        let tilt;
        run(c, 0.3, 60, f => {
            tilt = f.camera.tilt;
            const { radius, angle } = f.clumps[0];
            places.push([radius * Math.cos(angle + f.camera.turn), 0, radius * Math.sin(angle + f.camera.turn)]);
        });
        const [from, to] = [places[0], places.at(-1)];
        const eye = [0, Math.sin(tilt), -Math.cos(tilt)].map(v => v * VIEW.distance);
        const approaching = dot(to.map((v, i) => v - from[i]), eye.map((v, i) => v - from[i])) > 0;
        // Light flying straight to the eye, as the shader measures it.
        const flight = eye.map((v, i) => v - from[i]);
        const speed = Math.hypot(...flight);
        const lz = dot(cross(from, flight.map(v => v / speed)), SPIN);
        const still = geodesics.shift(5, 0);
        assert.equal(geodesics.shift(5, lz) > still, approaching, `clump at screen x ${x}`);
    }
});

test('the camera stays above the disk, moves slowly and never jumps', () => {
    for (const tilt of [1, 8, 60]) {
        const c = started({ view_tilt: tilt, flow_vitality: 100 });
        let last = null;
        run(c, 900, 10, frame => {
            const { tilt: t, roll, turn } = frame.camera;
            assert.ok(t > 0.01 && t < 1.5);
            assert.ok(Math.abs(roll) < 0.5);
            if (last) for (const [a, b] of [[t, last.tilt], [roll, last.roll], [turn, last.turn]])
                assert.ok(Math.abs(a - b) < 0.01);
            last = frame.camera;
        });
    }
});

test('Flow Vitality sets the disk clock, and 0 stops it', () => {
    const passed = vitality => {
        const c = started({ flow_vitality: vitality });
        const before = c.getState().diskTime;
        run(c, 10);
        return c.getState().diskTime - before;
    };
    assert.equal(passed(0), 0);
    assert.ok(Math.abs(passed(50) / (10 * diskRate(50)) - 1) < 0.02);
    assert.ok(passed(100) > passed(50));
});

test('a click drops gas that orbits, sinks and fades away', () => {
    const c = started({ flow_vitality: 50 });
    run(c, 0.2);
    assert.equal(c.click(0.7, 0.5), true);
    let first = null, latest = null;
    run(c, 10, 60, f => {
        if (!f.clumps.length) return;
        latest = { ...f.clumps[0] };
        first = first || latest;
    });
    assert.ok(first.radius >= DISK.inner && first.radius <= DISK.outer);
    assert.ok(latest.angle > first.angle && latest.radius < first.radius);
    run(c, CLUMP_LIFE, 30);
    assert.equal(c.getState().clumps, 0);
    for (let i = 0; i < 20; i++) c.click(i / 20, 0.5);
    assert.equal(c.getState().clumps, CLUMPS);
});

test('Mouse Interaction: hover leans the view, drag turns it, off does neither', () => {
    const lean = (mode, points) => {
        const c = started({ mouse_mode: mode, flow_vitality: 0 });
        let first = null, last = null;
        run(c, 0.1, 60, f => { first = first || f.camera; });
        points.forEach(p => c.pointer(p, 1.6));
        run(c, 2, 60, f => { last = f.camera; });
        return Math.abs(last.turn - first.turn) + Math.abs(last.tilt - first.tilt);
    };
    const hover = [{ x: 0.9, y: 0.9, down: false }];
    const drag = [{ x: 0.4, y: 0.5, down: true }, { x: 0.6, y: 0.4, down: true }];
    assert.ok(lean('hover-drag', hover) > 0.05);
    assert.ok(lean('drag-only', hover) < 1e-9);
    assert.ok(lean('drag-only', drag) > 0.2);
    assert.ok(lean('off', drag) < 1e-9);
    assert.equal(started({ mouse_mode: 'off' }).click(0.5, 0.5), false);
});

test('Placement and Size frame the hole without a restart', () => {
    const c = started({});
    c.setAspect(1.6);
    assert.deepEqual(c.framing(), { offset: 0, zoom: 1 });
    assert.deepEqual(c.applyUserProperties({ placement: { value: 'right' }, size: { value: 130 } }), { reset: false });
    assert.ok(c.framing().offset > 0.2 && c.framing().zoom === 1.3);
    c.applyUserProperties({ placement: { value: 'left' } });
    assert.ok(c.framing().offset < -0.2);
});

test('Balanced rests at 30 FPS and wakes to 60 while gas or the pointer moves', () => {
    const c = started({});
    assert.equal(c.getState().effectiveFps, 30);
    c.click(0.7, 0.5);
    assert.equal(c.getState().effectiveFps, 60);
    run(c, CLUMP_LIFE + 1, 30);
    assert.equal(c.getState().effectiveFps, 30);
});

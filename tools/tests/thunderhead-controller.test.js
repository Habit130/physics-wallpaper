'use strict';

// Thunderhead: storm, sky, keyframe schedule and strikes, through the public
// interfaces of the package's pure JavaScript modules.
//
// Run: node --test tools/tests/thunderhead-controller.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'thunderhead');
const { createController, POWER_PROFILES, VIEW, FLASH_SLOTS, RIPPLES, WATER_LOOP, stormRate, strikeInterval } = require(path.join(PACKAGE, 'controller.js'));
const weather = require(path.join(PACKAGE, 'weather.js'));
const sky = require(path.join(PACKAGE, 'sky.js'));

const NIGHT = new Date(2026, 11, 22, 23, 0, 0);

function started (settings, options) {
    const c = createController({ entropy: () => 0.5, now: () => NIGHT, ...options });
    c.applyUserProperties(Object.fromEntries(Object.entries({ initial_seed: 'test', ...settings }).map(([k, value]) => [k, { value }])));
    return c;
}

function run (c, seconds, fps = 60, each = () => {}) {
    const from = run.clock = (run.clock || 0) + 1000 / fps;
    for (let i = 0; i <= seconds * fps; i++) {
        const frame = c.tick(run.clock = from + i * 1000 / fps);
        if (frame) each(frame);
    }
}

test('one mature storm always stands in view, left of the calm upper right', () => {
    for (const seed of ['a', 'b', 'c', 'd', 'e']) {
        const storm = weather.createWeather(seed);
        for (let t = 0; t < 30000; t += 150) {
            const { cells } = storm.cellsAt(storm.start + t);
            const hero = cells.filter(c => (c.index === 0 || c.index === 2) && c.vigour > -0.6 && c.top > 7.5);
            assert.ok(hero.length >= 1, `${seed} at ${t}: a hero cell`);
            const half = Math.tan(VIEW.fov / 2) * 1.6;
            for (const c of hero) assert.ok(Math.abs(c.x) < c.z * half, `${seed} at ${t}: inside a 16:10 view`);
        }
    }
});

test('cells change continuously and only vanish once dissolved', () => {
    const storm = weather.createWeather('smooth');
    let before = storm.cellsAt(0).cells;
    for (let t = 5; t < 24000; t += 5) {
        const cells = storm.cellsAt(t).cells;
        cells.forEach((cell, i) => {
            const old = before[i];
            if (cell.generation !== old.generation) {
                assert.ok(old.vigour < -2 && cell.vigour < -2, `cell ${i} is reborn unseen`);
                return;
            }
            for (const key of ['x', 'radius', 'top', 'anvil', 'lean', 'rain', 'vigour'])
                assert.ok(Math.abs(cell[key] - old[key]) < 0.12, `cell ${i} ${key} at ${t}`);
        });
        before = cells;
    }
});

test('the same seed replays storm and strikes; another seed differs', () => {
    const log = seed => {
        const c = started({ initial_seed: seed, lightning_frequency: 100 });
        const out = [];
        run(c, 40, 60, f => f.flashes.forEach(x => { if (x.id > out.length) out.push(x.event); }));
        return JSON.stringify([out, [...c.cellsAt(c.getState().stormTime).shape]]);
    };
    assert.equal(log('replay'), log('replay'));
    assert.notEqual(log('replay'), log('other'));
});

test('keyframes glide: shown storm time is continuous across every swap', () => {
    const c = started({ flow_vitality: 100, lightning_frequency: 0 });
    let shown = null, swaps = 0, dtSum = 0;
    run(c, 20, 60, frame => {
        const { from, to, phase, swap } = frame.key;
        const time = from + (to - from) * phase;
        assert.ok(phase >= 0 && phase < 1);
        // The first two images are the same still, so motion eases in once.
        if (shown !== null && swaps > 1) {
            const step = (time - shown) / (stormRate(100) * frame.dt);
            assert.ok(Math.abs(step - 1) < 1e-6, `step ${step}`);
        }
        swaps += swap;
        dtSum += frame.dt;
        shown = time;
    });
    assert.equal(swaps, Math.floor(dtSum / POWER_PROFILES.balanced.keySeconds));
});

test('Flow Vitality scales storm time, and 0 stands still while the sea keeps moving', () => {
    assert.equal(stormRate(0), 0);
    assert.ok(stormRate(5) > 0 && stormRate(5) < 0.5);
    assert.ok(stormRate(100) > stormRate(50));
    const c = started({ flow_vitality: 0 });
    const before = c.getState().stormTime;
    let water = 0;
    run(c, 5, 60, f => { water = f.time; });
    assert.equal(c.getState().stormTime, before);
    assert.ok(water > 4);
});

test('the sea clock wraps without a visible step', () => {
    const c = started({ lightning_frequency: 0 });
    let last = null, wraps = 0;
    run(c, WATER_LOOP + 10, 20, ({ time, dt }) => {
        assert.ok(time >= 0 && time < WATER_LOOP);
        if (last !== null && time < last) {
            wraps++;
            // Waves run at 0.45 + 0.32 i rad/s, stars at whole hundredths.
            for (const rate of [0.45, 0.77, 1.09, 1.41, 1.73, 2.05, 0.7, 2.59])
                assert.ok(Math.abs(Math.sin(rate * time) - Math.sin(rate * (last + dt))) < 1e-6, `rate ${rate}`);
        }
        last = time;
    });
    assert.equal(wraps, 1);
});

test('Lightning Frequency sets the automatic cadence alone; 0 turns it off', () => {
    const count = (frequency, vitality) => {
        const c = started({ lightning_frequency: frequency, flow_vitality: vitality });
        let id = 0;
        run(c, 240, 30, f => f.flashes.forEach(x => { id = Math.max(id, x.id); }));
        return id;
    };
    assert.equal(strikeInterval(0), Infinity);
    assert.equal(count(0, 40), 0);
    const calm = count(50, 5), busy = count(100, 5);
    assert.ok(calm >= 20 && calm <= 50, `50 gives ${calm} in four minutes`);
    assert.ok(busy > calm * 1.4, `100 gives ${busy}`);
});

test('a flash is fully lit before it shows, and ends', () => {
    const c = started({ lightning_frequency: 0 });
    run(c, 1);
    assert.equal(c.click(0.4, 0.5), true);
    const seen = [];
    run(c, 3, 60, frame => frame.flashes.forEach(f => seen.push(f)));
    const dark = seen.filter(f => f.ready < 1);
    assert.ok(dark.length >= 2, 'has lead frames');
    dark.forEach(f => assert.deepEqual(f.light, [0, 0, 0]));
    const total = seen.map(f => f.light[0] + f.light[1] + f.light[2]);
    assert.ok(Math.max(...total) > 0.9);
    assert.equal(c.getState().flashes, 0);
});

test('automatic lightning never flashes more than three times in any second', () => {
    for (let seed = 0; seed < 12; seed++) {
        const c = started({ initial_seed: `flicker ${seed}`, lightning_frequency: 100 });
        // A fall is a drop of 0.2 from the latest peak, however bright it stays.
        const falls = [];
        let time = 0, peak = 0, low = 0, armed = false, strikes = 0;
        run(c, 180, 60, frame => {
            time += frame.dt;
            const v = frame.flashes.reduce((sum, f) => sum + f.light[0] + f.light[1] + f.light[2], 0);
            frame.flashes.forEach(f => { strikes = Math.max(strikes, f.id); });
            if (!armed && v > low + 0.2) { armed = true; peak = v; }
            if (armed) peak = Math.max(peak, v);
            else low = Math.min(low, v);
            if (armed && v < peak - 0.2) { falls.push(time); armed = false; low = v; }
        });
        assert.ok(strikes > 20 && falls.length > strikes);
        for (let i = 3; i < falls.length; i++)
            assert.ok(falls[i] - falls[i - 3] > 1, `seed ${seed}: four falls within ${(falls[i] - falls[i - 3]).toFixed(2)} s`);
    }
});

test('at most two flashes at once, each in its own slot', () => {
    const c = started({ lightning_frequency: 0 });
    run(c, 0.5);
    assert.equal(c.click(0.3, 0.5), true);
    assert.equal(c.click(0.5, 0.5), true);
    assert.equal(c.click(0.6, 0.5), false);
    let frame;
    run(c, 0.1, 60, f => { frame = f; });
    assert.equal(FLASH_SLOTS, 2);
    assert.deepEqual(frame.flashes.map(f => f.slot).sort(), [0, 1]);
});

test('a press low on the cloud reaches the sea; a press inside it stays in the cloud', () => {
    const c = started({ lightning_frequency: 0 });
    run(c, 0.5);
    c.click(0.42, 0.18);
    c.click(0.42, 0.5);
    let flashes;
    run(c, 0.05, 60, f => { flashes = f.flashes; });
    const [ground, inside] = flashes;
    assert.ok(ground.event.paths.length > 1 && ground.event.foot[1] < 0.1);
    assert.equal(inside.event.paths.length, 0);
    for (const f of flashes) for (const e of f.event.emitters) assert.ok(e.every(Number.isFinite) && e[1] > weather.BASE);
});

test('Mouse Interaction: off ignores everything, drag-only needs the button, hover pans and ripples', () => {
    const sea = [{ x: 0.4, y: 0.08 }, { x: 0.5, y: 0.07 }];
    const ripples = (mode, down) => {
        const c = started({ mouse_mode: mode, lightning_frequency: 0 });
        run(c, 0.2);
        sea.forEach(p => c.pointer({ ...p, down }, 1.6));
        return c.getState().ripples;
    };
    assert.equal(ripples('off', true), 0);
    assert.equal(ripples('drag-only', false), 0);
    assert.equal(ripples('drag-only', true), 2);
    assert.equal(ripples('hover-drag', false), 2);
    const c = started({ mouse_mode: 'off' });
    assert.equal(c.click(0.4, 0.5), false);
    const many = started({ lightning_frequency: 0 });
    for (let i = 0; i < 40; i++) many.pointer({ x: (i % 10) / 10, y: 0.08, down: false }, 1.6);
    assert.equal(many.getState().ripples, RIPPLES);
});

test('Balanced rests at 30 FPS and wakes to 60 for lightning and the pointer', () => {
    const c = started({ lightning_frequency: 0 });
    let frames = 0;
    run(c, 2, 60, () => frames++);
    assert.ok(Math.abs(frames - 60) <= 3, `${frames} calm frames in two seconds`);
    assert.equal(c.getState().effectiveFps, 30);
    c.click(0.4, 0.5);
    assert.equal(c.getState().effectiveFps, 60);
    c.applyGeneralProperties({ fps: 20 });
    assert.equal(c.getState().effectiveFps, 20);
});

test('a late frame never skips a flash or a keyframe', () => {
    const c = started({ lightning_frequency: 0 });
    c.applyGeneralProperties({ fps: 2 });
    run(c, 4, 10, frame => assert.ok(frame.dt <= 1 / 20 + 1e-9));
});

test('context restoration rebuilds the storm where it stood', () => {
    const c = started({ flow_vitality: 80 });
    run(c, 6);
    const { stormTime, seed } = c.getState();
    c.setContextLost(true);
    c.contextRestored();
    let first = null;
    run(c, 0.1, 60, f => { first = first || f; });
    assert.equal(first.clear, true);
    assert.equal(first.key.from, stormTime);
    assert.equal(c.getState().seed, seed);
});

test('the sky is continuous through the day, dark at night, and lit from the right side', () => {
    let last = sky.skyAt(0, 'natural', { fraction: 1 });
    const step = 1 / 120;
    for (let h = step; h <= 24; h += step) {
        const next = sky.skyAt(h, 'natural', { fraction: 1 });
        for (const role of ['sun', 'zenith', 'horizon', 'ambient'])
            next[role].forEach((v, i) => assert.ok(Math.abs(v - last[role][i]) < 0.12, `${role} at ${h.toFixed(2)}`));
        // The key light may only change places while it is out.
        if (next.moon !== last.moon) assert.ok(Math.max(...next.sun, ...last.sun) < 0.1, `handover at ${h.toFixed(2)}`);
        last = next;
    }
    const at = h => sky.skyAt(h, 'natural', { fraction: 1 });
    assert.ok(at(0).horizon[2] < 0.05 && at(12).horizon[2] > 0.15);
    assert.ok(at(6.5).light[0] > 0 && at(18).light[0] < 0, 'sunrise right, sunset left');
    for (const h of [20, 0, 4]) assert.ok(at(h).light[2] > 0.8, 'the Moon is in front of the viewer');
});

test('Moon phase matches known dates, and a new Moon keeps the cloud readable', () => {
    assert.ok(sky.moonFraction(new Date('2024-04-08T18:21:00Z')).fraction < 0.03, 'solar eclipse is a new Moon');
    assert.ok(sky.moonFraction(new Date('2025-03-14T06:55:00Z')).fraction > 0.97, 'lunar eclipse is a full Moon');
    const dark = sky.skyAt(0, 'natural', { fraction: 0 });
    assert.ok(dark.sun[2] > 0.3);
});

test('Time of Day: fixed choices ignore the clock, Follow Clock reads it', () => {
    const noon = new Date(2026, 5, 1, 12, 30, 0);
    assert.equal(sky.hourFor('follow-clock', noon), 12.5);
    assert.equal(sky.hourFor('night', noon), sky.hourFor('night', NIGHT));
    let hour;
    run(started({ time_of_day: 'dusk' }), 0.1, 60, f => { hour = f.hour; });
    assert.equal(hour, sky.FIXED_HOURS.dusk);
});

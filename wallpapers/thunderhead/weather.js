// Thunderhead: the storm itself, as pure functions of seed and storm time.
//
// Distances are kilometres, times are seconds of storm time. The camera sits
// at the origin just above the sea and looks along +z; x runs left to right.
//
//   createWeather(seed)
//     .start                 storm time at which a mature storm fills the frame
//     .cellsAt(time)         { shape, form, cells } for the ray marcher
//     .strike(random, cell, options)  one discharge: emitters, channel, strokes
//
// Eight cells keep their slot. Two "hero" cells overlap by half a lifetime, so
// at least one tall storm always stands left of centre and the upper right of
// the desktop stays calm. A cell grows, spreads an anvil, rains and dissolves,
// then its slot is reborn with new seeded traits.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'));
    else
        (root.Thunderhead = root.Thunderhead || {}).weather = factory(root.WallpaperControllerCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
    'use strict';

    const { hashSeed, seededRandom } = core;
    const CELLS = 8;
    const BASE = 1.1;         // cloud base
    const DRIFT = 0.004;      // wind, km per storm second

    // life, phase, and [low, high] ranges for x at mid-life, distance z,
    // radius, top height and anvil spread. Heroes share one lifetime.
    const SLOTS = [
        { life: 5400, phase: 0, x: [-8, -4], z: [31, 33], radius: [6.2, 7.2], top: [11.6, 12.4], anvil: [0.75, 0.95], charge: 1 },
        { life: 5400, phase: 0.04, x: [-0.5, 2.5], z: [29, 31], radius: [4.2, 5.2], top: [6.8, 8.6], anvil: [0, 0], charge: 0.7 },
        { life: 5400, phase: 0.5, x: [-8, -3], z: [36, 39], radius: [6.6, 7.6], top: [11.4, 12.4], anvil: [0.7, 0.95], charge: 1 },
        { life: 5400, phase: 0.55, x: [1, 4], z: [34, 37], radius: [4.2, 5.2], top: [6.6, 8.4], anvil: [0, 0], charge: 0.6 },
        { life: 9400, phase: 0.33, x: [19, 32], z: [54, 62], radius: [6.4, 8.0], top: [9.2, 10.8], anvil: [0.5, 0.7], charge: 0.5 },
        { life: 8800, phase: 0.71, x: [-34, -24], z: [50, 60], radius: [6.4, 8.0], top: [9.0, 10.6], anvil: [0.5, 0.7], charge: 0.5 },
        { life: 3100, phase: 0.2, x: [8, 14], z: [38, 44], radius: [3.6, 4.8], top: [4.6, 6.2], anvil: [0, 0], charge: 0.12 },
        { life: 2700, phase: 0.62, x: [-15, -10], z: [25, 28], radius: [2.6, 3.4], top: [3.4, 4.6], anvil: [0, 0], charge: 0 },
    ];

    const smooth = (a, b, v) => {
        const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
        return t * t * (3 - 2 * t);
    };
    const lerp = ([a, b], k) => a + (b - a) * k;

    function createWeather (seed) {
        const salt = hashSeed('thunderhead:' + seed);
        const opening = seededRandom(salt);
        const start = SLOTS[0].life * (4 + 0.42 + 0.1 * opening());
        const shape = new Float32Array(CELLS * 4);
        const form = new Float32Array(CELLS * 4);

        function traits (slot, index, generation) {
            const random = seededRandom((salt ^ Math.imul(index + 1, 0x9E3779B1) ^ Math.imul(generation + 11, 0x85EBCA6B)) >>> 0);
            random();
            return {
                x: lerp(slot.x, random()),
                z: lerp(slot.z, random()),
                radius: lerp(slot.radius, random()),
                top: lerp(slot.top, random()),
                anvil: lerp(slot.anvil, random()),
                lean: 1.4 + 1.6 * random(),
            };
        }

        function cellsAt (time) {
            const cells = SLOTS.map((slot, index) => {
                const turn = time / slot.life - slot.phase;
                const generation = Math.floor(turn);
                const age = turn - generation;
                const t = traits(slot, index, generation);
                const grown = smooth(0.02, 0.36, age);
                const fading = smooth(0.80, 0.99, age);
                const body = smooth(0, 0.22, age) * (1 - fading);
                const cell = {
                    index,
                    generation,
                    age,
                    x: t.x + DRIFT * slot.life * (age - 0.5),
                    z: t.z,
                    radius: t.radius * (0.45 + 0.55 * grown) * (0.35 + 0.65 * body),
                    // Below zero the whole cell sinks under the noise threshold.
                    vigour: body < 1 ? -2.6 * (1 - body) : 0,
                    top: BASE + (t.top - BASE) * (0.22 + 0.78 * grown) * (1 - 0.25 * fading),
                    anvil: t.anvil * smooth(0.30, 0.52, age),
                    lean: t.lean * grown,
                    rain: slot.charge > 0.3 ? smooth(0.34, 0.5, age) * (1 - smooth(0.72, 0.9, age)) : 0,
                };
                cell.charge = slot.charge * smooth(0.26, 0.44, age) * (1 - smooth(0.76, 0.92, age));
                shape.set([cell.x, cell.z, cell.vigour, cell.radius], index * 4);
                form.set([cell.top, cell.anvil, cell.lean, cell.rain], index * 4);
                return cell;
            });
            return { shape: shape.slice(), form: form.slice(), cells };
        }

        return { start, cellsAt };
    }

    // One jagged channel between two points in the plane z = const, by
    // midpoint displacement, with side branches that point downwards.
    function channel (random, from, to, width, depth, out) {
        let points = [from, to];
        let sway = Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.17;
        for (let pass = 0; pass < 6; pass++) {
            const next = [points[0]];
            for (let i = 1; i < points.length; i++) {
                const [ax, ay] = points[i - 1], [bx, by] = points[i];
                const length = Math.hypot(bx - ax, by - ay) || 1e-6;
                const push = (random() + random() - 1) * sway;
                next.push([(ax + bx) / 2 - (by - ay) / length * push, (ay + by) / 2 + (bx - ax) / length * push], points[i]);
            }
            points = next;
            sway *= 0.53;
        }
        out.push({ points, width });
        if (depth <= 0) return points;
        const count = depth === 2 ? 4 + Math.floor(random() * 3) : Math.floor(random() * 3);
        for (let i = 0; i < count; i++) {
            const at = Math.floor(points.length * (0.12 + 0.68 * random()));
            const [x, y] = points[at];
            const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
            const reach = span * (0.14 + 0.26 * random());
            const heading = Math.atan2(to[1] - from[1], to[0] - from[0]) + (random() < 0.5 ? -1 : 1) * (0.35 + 0.6 * random());
            const end = [x + Math.cos(heading) * reach, Math.max(0.06, y + Math.sin(heading) * reach)];
            channel(random, points[at], end, width * (0.3 + 0.2 * random()), depth - 1, out);
        }
        return points;
    }

    // A discharge inside or below `cell`. Emitters are three light sources
    // along its path; strokes brighten each of them in turn.
    //   aim      optional [x, y] in km at the cell's distance (a click)
    //   ground   true for a visible channel from the cloud base to the sea
    function strike (random, cell, options) {
        const { aim, ground } = options || {};
        const r = cell.radius;
        const near = cell.z - r * (0.35 + 0.25 * random());
        const cx = aim ? aim[0] : cell.x + (random() - 0.5) * r * 1.1;
        const ceiling = Math.max(BASE + 1.4, cell.top * 0.72);
        const heading = random() < 0.5 ? -1 : 1;
        let emitters;
        let paths = [];
        let foot = null;
        if (ground) {
            const top = [cx, BASE + 0.85];
            foot = [cx + (random() - 0.5) * 3.2, 0.02];
            channel(random, top, foot, 1, 2, paths);
            emitters = [
                [cx, BASE + 0.35, near],
                [cx + heading * 0.7, Math.min(ceiling, 2.9 + random()), near + 0.5],
                [cx + heading * 1.6, Math.min(ceiling, 4.6 + 1.4 * random()), near + 1.0],
            ];
        } else {
            const y = aim ? Math.min(Math.max(aim[1], BASE + 0.5), cell.top) : Math.min(ceiling, 2.6 + (ceiling - 2.6) * random());
            const step = r * (0.32 + 0.16 * random());
            const rise = (random() - 0.45) * 1.5;
            emitters = [-1, 0, 1].map(k => [
                cx + heading * k * step,
                Math.min(Math.max(y + k * rise, BASE + 0.4), cell.top),
                near + 0.5 + random() * 0.8,
            ]);
        }
        const strokes = [];
        // Three strokes at most, well apart: photosensitivity guidance allows no
        // more than three flashes in any one second.
        const count = 2 + Math.floor(random() * 2);
        let at = 0;
        for (let i = 0; i < count; i++) {
            const strength = i === 0 ? 1 : 0.35 + 0.5 * random();
            strokes.push({
                at,
                // The first stroke lights the whole path; later ones wander along it.
                weights: i === 0 && ground ? [1, 0.75, 0.4]
                    : [0, 1, 2].map(k => strength * (k === (i + (heading > 0 ? 0 : 2)) % 3 ? 1 : 0.22 + 0.3 * random())),
                channel: ground ? strength : 0,
            });
            at += 0.18 + 0.16 * random();
        }
        return { emitters, paths, foot, z: near - 0.4, strokes, duration: at + 0.75 };
    }

    // Brightness of the three emitters and the visible channel `age` seconds
    // after the first stroke. Strokes overlap: the light flickers, it never
    // strobes back to black between them.
    function glow (strikeEvent, age) {
        const light = [0, 0, 0];
        let line = 0;
        if (age < 0) return { light, line };
        for (const stroke of strikeEvent.strokes) {
            const t = age - stroke.at;
            if (t < 0) continue;
            const rise = Math.min(1, t / 0.025);
            const decay = 0.72 * Math.exp(-t / 0.085) + 0.28 * Math.exp(-t / 0.26);
            for (let i = 0; i < 3; i++) light[i] += stroke.weights[i] * rise * decay;
            line += stroke.channel * rise * (0.8 * Math.exp(-t / 0.06) + 0.2 * Math.exp(-t / 0.2));
        }
        const out = Math.min(1, Math.max(0, (strikeEvent.duration - age) / 0.3));
        return { light: light.map(v => Math.min(1.25, v) * out), line: Math.min(1.25, line) * out };
    }

    return { createWeather, strike, glow, CELLS, BASE, DRIFT, SLOTS };
});

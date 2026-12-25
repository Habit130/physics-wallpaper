// Separatrix: where things are. The vessel wall, the two viewpoints and the
// map from the screen to the turbulent plane, shared by the page and the tests.
//
// Lengths are in major radii. The turbulent plane is NX cells across the
// surfaces and NY along them; its x is the distance from the separatrix at the
// outer midplane, and its y repeats PERIODS times round the torus.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./equilibrium.js'));
    else {
        const ns = root.Separatrix = root.Separatrix || {};
        ns.view = factory(ns.equilibrium);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (equilibrium) {
    'use strict';

    const NX = 192, NY = 640, EDGE = 104;
    const WIDTH = 0.105;       // of the turbulent plane at the outer midplane
    const CELL = WIDTH / NX;
    const plasma = equilibrium.create();

    // A closed Catmull-Rom curve through the points, `parts` pieces between each two.
    function rounded (points, parts) {
        const n = points.length, out = [];
        for (let i = 0; i < n; i++) for (let j = 0; j < parts; j++) {
            const [a, b, c, d] = [-1, 0, 1, 2].map(k => points[(i + k + n) % n]), t = j / parts;
            out.push([0, 1].map(k => b[k] + 0.5 * t * (c[k] - a[k]
                + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])))));
        }
        return out;
    }

    // Cells are square across the field, which fixes how often y repeats.
    const PERIODS = Math.round(2 * Math.PI * plasma.outer[0] * plasma.pitch / (NY * CELL));
    const TWIST = PERIODS * NY / (2 * Math.PI);        // cells per radian round the torus

    // First wall, from the top of the inner column clockwise: roof, outer
    // limiter, baffle, outer target, floor, dome, inner target, column.
    const WALL = rounded([
        [0.712, 0.340], [0.755, 0.430], [0.850, 0.482], [0.990, 0.481], [1.120, 0.418], [1.225, 0.300],
        [1.290, 0.150], [1.308, 0.010], [1.285, -0.155], [1.215, -0.300], [1.105, -0.420], [1.050, -0.495], [1.035, -0.570],
        [0.965, -0.592], [0.905, -0.548], [0.845, -0.592], [0.775, -0.580], [0.735, -0.470], [0.712, -0.340], [0.712, -0.110], [0.712, 0.110],
    ], 3);
    // The part of the poloidal plane the field map covers: left, bottom, width, height.
    const MAP = [0.66, -0.63, 0.70, 1.15];

    const EYE = [1.41, 0, 0.03];
    const TURN = 35.5 * Math.PI / 180, DIP = -0.045;

    // `inside` looks along the torus from a port in the outer wall, `section`
    // straight at one poloidal cut. `half` is the picture's half height: a slope or a length.
    function camera (viewpoint, aspect) {
        if (viewpoint === 'section') {
            const half = Math.max(0.58, 0.36 / aspect);
            return { section: true, half, centre: [1.02, -0.054], aspect };
        }
        const half = Math.max(0.53, 0.48 / aspect);
        const c = Math.cos(TURN), s = Math.sin(TURN), k = Math.hypot(1, DIP);
        const forward = [-c / k, s / k, DIP / k];
        const right = [s, c, 0];
        const up = [-forward[2] * -c, forward[2] * -s, 0].map((v, i) => i === 2 ? 1 / k : v);
        return { section: false, half, eye: EYE, forward, right, up, aspect };
    }

    function ray (view, u, v) {
        const a = (2 * u - 1) * view.half * view.aspect, b = (2 * v - 1) * view.half;
        const d = view.forward.map((f, i) => f + a * view.right[i] + b * view.up[i]);
        const l = Math.hypot(...d);
        return d.map(value => value / l);
    }

    // Cells of the turbulent plane at a point of the vessel, or null where no
    // field line leads to the outer midplane.
    function cellAt (radius, height, turn) {
        const line = plasma.trace(radius, height);
        if (!line) return null;
        const x = EDGE + (line.radius - plasma.outer[0]) / CELL;
        const y = (line.angle * plasma.F - turn) * TWIST;
        return { x, y: ((y % NY) + NY) % NY };
    }

    // What the pointer touches: the plasma edge under it, as cells.
    function locate (view, u, v) {
        if (view.section) {
            const radius = view.centre[0] + (2 * u - 1) * view.half * view.aspect;
            const height = view.centre[1] + (2 * v - 1) * view.half;
            if (radius < plasma.axis[0] || height < -0.5) return null;
            const cell = cellAt(radius, height, 0);
            return cell && cell.x > 0 && cell.x < NX ? cell : null;
        }
        // The deepest point of the ray's far pass through the edge layer.
        const d = ray(view, u, v);
        let best = null, nearest = Infinity;
        for (let t = 0.45; t < 2.2; t += 0.01) {
            const x = view.eye[0] + t * d[0], y = view.eye[1] + t * d[1], z = view.eye[2] + t * d[2];
            const radius = Math.hypot(x, y);
            if (radius < 0.712 || Math.abs(z) > 0.45) break;
            const off = Math.abs(plasma.psiN(radius, z) - 1.02) + (radius < plasma.axis[0] ? 1 : 0);
            if (off < nearest) { nearest = off; best = [radius, z, Math.atan2(y, x)]; }
        }
        if (!best || nearest > 0.12) return null;
        const cell = cellAt(...best);
        return cell && cell.x > 0 && cell.x < NX ? cell : null;
    }

    return { NX, NY, EDGE, WIDTH, CELL, PERIODS, TWIST, WALL, MAP, plasma, camera, ray, cellAt, locate };
});

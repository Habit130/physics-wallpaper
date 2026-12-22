// Event Horizon: light paths around a Schwarzschild black hole.
//
// Pure functions, tested in Node. The unit of length is the Schwarzschild
// radius. Every light path stays in one plane, so with u = 1/r and the angle
// psi swept around the hole it obeys the single equation
//
//     u'' = (3/2) u^2 - u
//
// (Chandrasekhar 1983). A path is fixed by the angle at which it enters the
// camera, so all of them fit in one small table: u by entry angle and psi.
// The page never integrates a ray at run time.
//
//   createTable(distance)  { width, height, data (RGBA float), maxAngle, ... }
//       red: u, 2 once swallowed; green: psi at which the path escapes, or 0

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else (root.EventHorizon = root.EventHorizon || {}).geodesics = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const CRITICAL = 1.5 * Math.sqrt(3); // impact parameter of the photon sphere
    const MAX_PSI = 3.25 * Math.PI;      // far enough for the third disk image
    const MAX_ANGLE = 1.45;              // radians off the hole's centre; covers any screen
    const SWALLOWED = 2;

    // Impact parameter of a path leaving a static camera at `angle` from the hole.
    function impact (distance, angle) {
        return distance * Math.sin(angle) / Math.sqrt(1 - 1 / distance);
    }

    // Entry angle at which light just grazes the photon sphere: the shadow's edge.
    function shadowAngle (distance) {
        return Math.asin(CRITICAL * Math.sqrt(1 - 1 / distance) / distance);
    }

    // Integrates one path (classic Runge-Kutta) and reports u at `count`
    // evenly spaced angles, plus the angle at which it reaches infinity.
    function trace (distance, angle, count) {
        const b = impact(distance, angle);
        const u0 = 1 / distance;
        // From (u')^2 = 1/b^2 - u^2 + u^3, heading inwards.
        let u = u0;
        let v = Math.sqrt(Math.max(0, 1 / (b * b) - u0 * u0 + u0 * u0 * u0));
        const values = new Float64Array(count);
        const sub = 6;
        const h = MAX_PSI / (count - 1) / sub;
        const force = x => 1.5 * x * x - x;
        let escape = 0, done = 0;
        for (let i = 0; i < count; i++) {
            values[i] = done || u;
            for (let k = 0; k < sub && !done; k++) {
                const k1 = v, l1 = force(u);
                const k2 = v + h / 2 * l1, l2 = force(u + h / 2 * k1);
                const k3 = v + h / 2 * l2, l3 = force(u + h / 2 * k2);
                const k4 = v + h * l3, l4 = force(u + h * k3);
                const next = u + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4);
                v += h / 6 * (l1 + 2 * l2 + 2 * l3 + l4);
                if (next >= 1) done = SWALLOWED;
                else if (next <= 0) {
                    escape = (i * sub + k + u / (u - next)) * h;
                    done = -1e-6;
                }
                u = next;
            }
        }
        return { values, escape };
    }

    // Table columns crowd towards the shadow's edge, where paths wind up.
    function angleAt (s, edge) {
        const t = 2 * s - 1;
        return t < 0 ? edge * (1 - t * t) : edge + (MAX_ANGLE - edge) * t * t;
    }

    function createTable (distance, width, height) {
        const w = width || 512, h = height || 384;
        const edge = shadowAngle(distance);
        const data = new Float32Array(w * h * 4);
        for (let x = 0; x < w; x++) {
            const angle = Math.max(1e-4, angleAt((x + 0.5) / w, edge));
            const { values, escape } = trace(distance, angle, h);
            for (let y = 0; y < h; y++) {
                const at = (y * w + x) * 4;
                data[at] = values[y];
                data[at + 1] = escape;
                data[at + 3] = 1;
            }
        }
        return { width: w, height: h, data, distance, edge, maxAngle: MAX_ANGLE, maxPsi: MAX_PSI };
    }

    // Shift of disk light: gravity and orbital motion together. `lz` is the
    // photon's angular momentum per energy about the disk's axis.
    function shift (radius, lz) {
        return Math.sqrt(1 - 1.5 / radius) / (1 - orbit(radius) * lz);
    }

    // Angular speed of a circular orbit, per unit of light-crossing time.
    function orbit (radius) {
        return Math.sqrt(0.5 / (radius * radius * radius));
    }

    return { createTable, trace, impact, shadowAngle, shift, orbit, CRITICAL, MAX_PSI, MAX_ANGLE, SWALLOWED };
});

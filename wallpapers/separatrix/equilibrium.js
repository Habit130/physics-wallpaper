// Separatrix: the magnetic field that shapes the plasma.
//
// A lower single null in the analytic Solov'ev family of Cerfon and Freidberg
// (2010): psi solves the Grad-Shafranov equation exactly, is zero on the
// separatrix and negative inside. Lengths are in major radii R0 and psi is in
// the paper's units; the toroidal field F / R is scaled to the wanted q95.
//
// Pure JavaScript shared by the page and the Node tests. PSI_GLSL is the same
// psi and gradient for the shaders.

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory();
    else {
        const ns = root.Separatrix = root.Separatrix || {};
        ns.equilibrium = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // Shape of a medium-sized superconducting tokamak: R0 / a = 4.
    const SHAPE = { epsilon: 0.25, kappa: 1.62, delta: 0.42, A: -0.1, q95: 4.6 };

    // Homogeneous solutions, each a list of [coefficient, power of x, power of y, times ln x].
    const HOMOGENEOUS = [
        [[1, 0, 0, 0]],
        [[1, 2, 0, 0]],
        [[1, 0, 2, 0], [-1, 2, 0, 1]],
        [[1, 4, 0, 0], [-4, 2, 2, 0]],
        [[2, 0, 4, 0], [-9, 2, 2, 0], [3, 4, 0, 1], [-12, 2, 2, 1]],
        [[1, 6, 0, 0], [-12, 4, 2, 0], [8, 2, 4, 0]],
        [[8, 0, 6, 0], [-140, 2, 4, 0], [75, 4, 2, 0], [-15, 6, 0, 1], [180, 4, 2, 1], [-120, 2, 4, 1]],
        [[1, 0, 1, 0]],
        [[1, 2, 1, 0]],
        [[1, 0, 3, 0], [-3, 2, 1, 1]],
        [[3, 4, 1, 0], [-4, 2, 3, 0]],
        [[8, 0, 5, 0], [-45, 4, 1, 0], [-80, 2, 3, 1], [60, 4, 1, 1]],
    ];

    // d/dx and d/dy of a term list.
    function diff (terms, axis) {
        const out = [];
        for (const [c, p, q, log] of terms) {
            if (axis === 'y') { if (q) out.push([c * q, p, q - 1, log]); continue; }
            if (p) out.push([c * p, p - 1, q, log]);
            if (log) out.push([c, p - 1, q, 0]);
        }
        return out;
    }
    const value = (terms, x, y) => terms.reduce((sum, [c, p, q, log]) =>
        sum + c * Math.pow(x, p) * Math.pow(y, q) * (log ? Math.log(x) : 1), 0);

    function solve (matrix, right) {
        const n = right.length, m = matrix.map((row, i) => [...row, right[i]]);
        for (let i = 0; i < n; i++) {
            let best = i;
            for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[best][i])) best = r;
            [m[i], m[best]] = [m[best], m[i]];
            for (let r = 0; r < n; r++) {
                if (r === i) continue;
                const k = m[r][i] / m[i][i];
                for (let c = i; c <= n; c++) m[r][c] -= k * m[i][c];
            }
        }
        return m.map((row, i) => row[n] / row[i]);
    }

    function create (shape) {
        const { epsilon: e, kappa: k, delta: d, A, q95 } = Object.assign({}, SHAPE, shape);
        const particular = [[(1 - A) / 8, 4, 0, 0], [A / 2, 2, 0, 1]];
        const alpha = Math.asin(d);
        const n1 = -((1 + alpha) ** 2) / (e * k * k), n2 = ((1 - alpha) ** 2) / (e * k * k);
        const n3 = -k / (e * Math.cos(alpha) ** 2);
        const outer = [1 + e, 0], inner = [1 - e, 0], top = [1 - d * e, k * e];
        const xPoint = [1 - 1.1 * d * e, -1.1 * k * e];
        // Each condition: [point, [[derivative, weight], ...]] = 0.
        const conditions = [
            [outer, [['', 1]]], [inner, [['', 1]]], [top, [['', 1]]], [xPoint, [['', 1]]],
            [outer, [['y', 1]]], [inner, [['y', 1]]], [top, [['x', 1]]], [xPoint, [['x', 1]]], [xPoint, [['y', 1]]],
            [outer, [['yy', 1], ['x', n1]]], [inner, [['yy', 1], ['x', n2]]], [top, [['xx', 1], ['y', n3]]],
        ];
        const apply = (terms, [at, parts]) => parts.reduce((sum, [axes, weight]) =>
            sum + weight * value([...axes].reduce(diff, terms), at[0], at[1]), 0);
        const c = solve(conditions.map(row => HOMOGENEOUS.map(terms => apply(terms, row))),
            conditions.map(row => -apply(particular, row)));
        const all = [...particular];
        HOMOGENEOUS.forEach((terms, i) => terms.forEach(([w, ...rest]) => all.push([w * c[i], ...rest])));
        const dx = diff(all, 'x'), dy = diff(all, 'y');

        const psi = (x, y) => value(all, x, y);
        const gradient = (x, y) => [value(dx, x, y), value(dy, x, y)];

        // Magnetic axis: Newton's method on the gradient.
        const dxx = diff(dx, 'x'), dxy = diff(dx, 'y'), dyy = diff(dy, 'y');
        let axis = [1.02, 0];
        for (let i = 0; i < 30; i++) {
            const [gx, gy] = gradient(...axis);
            const a = value(dxx, ...axis), b = value(dxy, ...axis), g = value(dyy, ...axis), det = a * g - b * b;
            axis = [axis[0] - (g * gx - b * gy) / det, axis[1] - (a * gy - b * gx) / det];
        }
        const psiAxis = psi(...axis);
        // Normalised flux: 0 on the magnetic axis, 1 on the separatrix.
        const psiN = (x, y) => 1 - psi(x, y) / psiAxis;

        // Outer-midplane radius of the surface with this psi.
        function midplane (target) {
            let x = 1 + e;
            for (let i = 0; i < 12; i++) {
                const step = (psi(x, axis[1]) - target) / gradient(x, axis[1])[0];
                x = Math.max(axis[0] + 0.02, x - Math.max(-0.05, Math.min(0.05, step)));
            }
            return x;
        }

        // Follows the surface through (x, y) back to the outer midplane, the way
        // that stays on the near side of the inner midplane. Returns the toroidal
        // angle a field line turns through on the way, per unit of F, signed
        // with the height, or null when it leaves the plasma or takes too long.
        function trace (x, y, ds) {
            const h = ds || 0.004, target = psi(x, y);
            let sum = 0, way = 0;
            const upper = y > axis[1];
            for (let i = 0; i < 1200; i++) {
                let [gx, gy] = gradient(x, y);
                let g = Math.hypot(gx, gy);
                // Clockwise above the midplane, anticlockwise below it.
                if (!way) way = upper ? 1 : -1;
                const mx = x + 0.5 * h * way * gy / g, my = y - 0.5 * h * way * gx / g;
                [gx, gy] = gradient(mx, my);
                g = Math.hypot(gx, gy);
                let nx = x + h * way * gy / g, ny = y - h * way * gx / g;
                const [px, py] = gradient(nx, ny), off = (psi(nx, ny) - target) / (px * px + py * py);
                nx -= off * px;
                ny -= off * py;
                if (nx > axis[0] && (upper ? ny <= axis[1] : ny >= axis[1])) {
                    const part = (y - axis[1]) / (y - ny);
                    sum += part * h / (mx * g);
                    return { angle: upper ? sum : -sum, radius: x + part * (nx - x) };
                }
                sum += h / (mx * g);
                x = nx;
                y = ny;
                if (x < 0.4 || x > 2 || Math.abs(y) > 1.2) return null;
            }
            return null;
        }

        // Turns round the torus per turn the short way: an integral over the whole surface.
        function turns (level) {
            const x0 = midplane((1 - level) * psiAxis), h = 0.002, target = psi(x0, axis[1]);
            let x = x0, y = axis[1], sum = 0;
            for (let i = 0; i < 20000; i++) {
                let [gx, gy] = gradient(x, y), g = Math.hypot(gx, gy);
                const mx = x - 0.5 * h * gy / g, my = y + 0.5 * h * gx / g;
                [gx, gy] = gradient(mx, my);
                g = Math.hypot(gx, gy);
                let nx = x - h * gy / g, ny = y + h * gx / g;
                const [px, py] = gradient(nx, ny), off = (psi(nx, ny) - target) / (px * px + py * py);
                nx -= off * px;
                ny -= off * py;
                sum += h / (mx * g);
                if (i > 10 && nx > axis[0] && y < axis[1] && ny >= axis[1]) return sum / (2 * Math.PI);
                x = nx;
                y = ny;
            }
            return Infinity;
        }
        const F = q95 / turns(0.95);

        return {
            psi, gradient, psiN, axis, psiAxis, xPoint, outer, inner, top, F, midplane, trace,
            q: level => F * turns(level),
            // Sine of the angle between the field and the toroidal direction, outer midplane.
            pitch: Math.abs(gradient(outer[0], axis[1])[0]) / Math.hypot(F, gradient(outer[0], axis[1])[0]),
            glsl: glsl(all),
        };
    }

    // vec3 flux(vec2 at): psi and its gradient, as a sum of monomials.
    function glsl (terms) {
        const merged = {};
        for (const [c, p, q, log] of terms) {
            const key = [p, q, log].join();
            merged[key] = (merged[key] || 0) + c;
        }
        const number = v => { const s = v.toPrecision(9); return /[.e]/.test(s) ? s : s + '.0'; };
        const power = (name, n) => n <= 0 ? '1.0' : name + n;
        const lines = Object.entries(merged).map(([key, c]) => {
            const [p, q, log] = key.split(',').map(Number), k = number(c);
            const X = power('x', p), Y = power('y', q), L = log ? ' * l' : '';
            const slope = [p ? `${number(p)} * ${power('x', p - 1)}${L}` : '', log ? power('x', p - 1) : ''].filter(Boolean).join(' + ') || '0.0';
            const climb = q ? `${X}${L} * ${number(q)} * ${power('y', q - 1)}` : '0.0';
            return `s += ${k} * vec3(${X} * ${Y}${L}, (${slope}) * ${Y}, ${climb});`;
        });
        return `
        vec3 flux (vec2 at) {
            float x1 = at.x, x2 = x1 * x1, x3 = x2 * x1, x4 = x2 * x2, x5 = x4 * x1, x6 = x4 * x2;
            float y1 = at.y, y2 = y1 * y1, y3 = y2 * y1, y4 = y2 * y2, y5 = y4 * y1, y6 = y4 * y2, l = log(x1);
            vec3 s = vec3(0.0);
            ${lines.join('\n            ')}
            return s;
        }
        `;
    }

    return { create, SHAPE };
});

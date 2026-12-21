'use strict';

// Shared JavaScript evaluation of the Driving Field descriptor contract
// (`{ margin, primitives, [modes] }`), mirroring the GLSL force passes in
// `shared/open-dye-solver.js` and `wallpapers/fluid-drift/solver.js`.
// Centralizing this reader removes three separate test copies.

const PI = Math.PI;

function dimsOf (aspect) {
    return aspect >= 1 ? [aspect, 1] : [1, 1 / aspect];
}

function edge (d, margin) {
    const t = Math.min(1, Math.max(0, d / margin));
    return t * t * t * (t * (t * 6 - 15) + 10);
}

function psiAt (field, u, v, dims) {
    const px = (u - 0.5) * dims[0];
    const py = (v - 0.5) * dims[1];
    const win = Math.sin(PI * u) * Math.sin(PI * v);
    let total = 0;
    for (const p of field.primitives) {
        let value;
        if (p.kind === 'gauss') {
            value = Math.exp(-((px - p.x) ** 2 + (py - p.y) ** 2) / (p.size * p.size));
        } else if (p.kind === 'mode') {
            value = Math.sin(p.m * PI * u) * Math.sin(p.n * PI * v) * win;
        } else if (p.kind === 'ring') {
            const dx = px - p.x;
            const dy = py - p.y;
            const r = Math.hypot(dx, dy);
            const angle = r > 1e-4 ? Math.atan2(dy, dx) : 0;
            const [a3, p3, a5, p5] = p.waves;
            const radius = p.radius * (1 + a3 * Math.sin(3 * angle + p3) + a5 * Math.sin(5 * angle + p5));
            value = p.width * (Math.tanh((r - radius) / p.width) - 1);
        } else if (p.kind === 'gyre') {
            const X = p.vertical ? v : u;
            const Y = p.vertical ? u : v;
            const x2 = 2 * X;
            const f = p.e * x2 * x2 + (1 - 2 * p.e) * x2;
            value = Math.sin(PI * f) * Math.sin(PI * Y) * win;
        } else {
            throw new Error('unknown primitive kind ' + p.kind);
        }
        total += p.amplitude * value;
    }
    for (const m of field.modes || []) {
        const phase = 2 * PI * (m.kx * px + m.ky * py);
        total += m.ar * Math.cos(phase) - m.ai * Math.sin(phase);
    }
    const wallX = Math.min(u, 1 - u) * dims[0];
    const wallY = Math.min(v, 1 - v) * dims[1];
    return total * edge(wallX, field.margin) * edge(wallY, field.margin);
}

function forcing (field, u, v, aspect = 1.6) {
    const dims = dimsOf(aspect);
    const eps = 1 / 256;
    const du = eps / dims[0];
    const dv = eps / dims[1];
    const dpdx = (psiAt(field, u + du, v, dims) - psiAt(field, u - du, v, dims)) / (2 * eps);
    const dpdy = (psiAt(field, u, v + dv, dims) - psiAt(field, u, v - dv, dims)) / (2 * eps);
    return [dpdy, -dpdx];
}

function sampleGrid (field, aspect = 1.6, n = 12) {
    const out = [];
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++)
            out.push(...forcing(field, (i + 0.5) / n, (j + 0.5) / n, aspect));
    return out;
}

const norm = values => Math.sqrt(values.reduce((sum, x) => sum + x * x, 0));

function correlation (a, b) {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot / ((norm(a) * norm(b)) || 1);
}

module.exports = {
    dimsOf,
    edge,
    psiAt,
    forcing,
    sampleGrid,
    norm,
    correlation,
};

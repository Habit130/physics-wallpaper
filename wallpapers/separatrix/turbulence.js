// Separatrix: edge and scrape-off-layer turbulence on the GPU.
//
// Two fields per cell of an outer-midplane plane, x outwards across the flux
// surfaces and y along them: N = ln n and the vorticity w = lap phi. In units
// of the ion sound radius and the ion gyration time they obey
//
//   dN/dt = -[phi, N] + g (dphi/dy - dN/dy) + a(x) (phi~ - N~) - loss(x) + D (lap N + |grad N|^2)
//   dw/dt = -[phi, w] - g dN/dy             + a(x) (phi~ - N~) + s(x) phi + nu lap w
//
// g is the magnetic curvature, a the parallel electron coupling on closed
// surfaces (Hasegawa-Wakatani, without its zonal part), s the sheath current
// where field lines end on the divertor. See UPSTREAM.md for sources.
//
// Numerics: Arakawa's bracket, third-order stiffly stable steps with the
// parallel terms implicit in phi, and one multigrid cycle per step from the last
// potential.

(function (root) {
    'use strict';

    const Separatrix = root.Separatrix = root.Separatrix || {};
    const { MODEL, MAX_PUFFS } = Separatrix.controller;
    const { NX, NY, EDGE } = MODEL;
    const LEVELS = 5;           // 192 x 640 down to 6 x 20

    const f = value => { const s = String(value); return /[.e]/.test(s) ? s : s + '.0'; };

    const COMMON = `
        const ivec2 SIZE = ivec2(${NX}, ${NY});
        const float C = ${f(MODEL.dt * 6 / 11)};      // implicit weight of one step
        ivec2 wrap (ivec2 at) { return ivec2(clamp(at.x, 0, SIZE.x - 1), (at.y + SIZE.y) % SIZE.y); }
        // 0 on closed surfaces, 1 where field lines are open.
        float open_ (float x) { return smoothstep(${f(EDGE - 3)}, ${f(EDGE + 3)}, x); }
        float adiabatic (float x) { return ${f(MODEL.coupling)} * (1.0 - open_(x)); }
        float sheath (float x) { return ${f(MODEL.sheath)} * open_(x); }
    `;

    // Rates of change at the present step, stored beside the fields.
    const RATES = COMMON + `
        uniform sampler2D fields;     // N, w before the implicit part, right side
        uniform sampler2D potential;
        uniform sampler2D means;
        uniform sampler2D burst;
        uniform vec4 drive;           // density at the core side, shear, curvature, reach of the refill
        out vec4 result;

        // Imposed equilibrium flow: a well just inside the separatrix, and its
        // potential and vorticity.
        const float WELL = ${f(MODEL.well)}, WIDE = ${f(MODEL.wellWidth)};
        vec3 background (float x, float strength) {
            float s = (x - WELL) / WIDE, t = tanh(s), k = 1.0 - t * t;
            return -strength * vec3(WIDE * t, k, -2.0 * t * k / WIDE);
        }
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            float crash = texelFetch(burst, ivec2(0), 0).x;
            float strength = drive.y * (1.0 - 0.92 * crash);
            float n[9], w[9], p[9];
            for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) {
                int k = 3 * j + i;
                ivec2 raw = at + ivec2(i - 1, j - 1), q = wrap(raw);
                vec4 c = texelFetch(fields, q, 0), m = texelFetch(means, ivec2(q.x, 0), 0);
                float phi = texelFetch(potential, q, 0).x, x = float(q.x) + 0.5;
                float vort = c.y + C * (adiabatic(x) * (phi - m.y - c.x + m.x) + sheath(x) * phi);
                // Walls: no flow through them, no gradient of density.
                bool out_ = raw.x != q.x;
                vec3 still = background(float(raw.x) + 0.5, strength);
                n[k] = c.x;
                p[k] = (out_ ? -phi : phi) + still.x;
                w[k] = (out_ ? -vort : vort) + still.z;
            }
            // [p, a] = dp/dx da/dy - dp/dy da/dx, conserving energy and enstrophy.
            #define BRACKET(a) (( \\
                (p[5] - p[3]) * (a[7] - a[1]) - (p[7] - p[1]) * (a[5] - a[3]) \\
                + p[5] * (a[8] - a[2]) - p[3] * (a[6] - a[0]) - p[7] * (a[8] - a[6]) + p[1] * (a[2] - a[0]) \\
                + a[7] * (p[8] - p[6]) - a[1] * (p[2] - p[0]) - a[5] * (p[8] - p[2]) + a[3] * (p[6] - p[0])) / 12.0)
            #define LAP(a) (a[1] + a[3] + a[5] + a[7] - 4.0 * a[4])
            float x = float(at.x) + 0.5;
            vec4 mean = texelFetch(means, ivec2(at.x, 0), 0);
            float phi = texelFetch(potential, at, 0).x, N = n[4];
            // Curvature is weaker on closed surfaces, where field lines average it.
            float g = drive.z * mix(0.45, 1.0, open_(x)) * (1.0 + 0.8 * crash);
            float slope = 0.5 * (n[7] - n[1]), east = 0.5 * (p[7] - p[1]);
            vec2 grad = 0.5 * vec2(n[5] - n[3], n[7] - n[1]);
            float couple = adiabatic(x) * (phi - mean.y - N + mean.x);
            // Fast streams spread a little more, which keeps every step stable.
            vec2 speed = 0.5 * vec2(p[7] - p[1], p[5] - p[3]);
            float rush = 0.15 * clamp(dot(speed, speed) - 0.06, 0.0, 0.6);
            float dN = -BRACKET(n) + g * (east - slope) + couple
                + (${f(MODEL.diffusion)} + rush) * (LAP(n) + min(dot(grad, grad), 0.5));
            float dW = -BRACKET(w) - g * slope + (${f(MODEL.viscosity)} + rush) * LAP(w);
            // The core refills the inner edge; the divertor drains open lines.
            float feed = 1.0 - smoothstep(0.0, drive.w, x);
            dN += ${f(MODEL.refill)} * feed * (drive.x - N);
            dN -= ${f(MODEL.loss)} * open_(x) * (1.0 - exp(min(${f(MODEL.floor)} - N, 0.0)));
            dN += 0.01 * max(${f(MODEL.floor)} - N, 0.0);
            // Both walls damp what reaches them.
            float rim = 1.0 - smoothstep(0.0, 14.0, x) + smoothstep(${f(NX - 14)}, ${f(NX)}, x);
            dW -= 0.02 * rim * (w[4] - background(x, strength).z);
            dN -= 0.02 * (1.0 - smoothstep(0.0, 14.0, x)) * (N - mean.x);
            // Slow collisional drag on the zonal flow.
            dW += ${f(MODEL.zonalDrag)} * mean.y;
            result = vec4(N, texelFetch(fields, at, 0).y + C * (couple + sheath(x) * phi), dN, dW);
        }
    `;

    // Karniadakis, Israeli and Orszag's third-order step, or Euler to begin with.
    const COMBINE = COMMON + `
        uniform sampler2D now;
        uniform sampler2D before;
        uniform sampler2D earlier;
        uniform sampler2D means;
        uniform sampler2D burst;
        uniform float first;
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            vec4 a = texelFetch(now, at, 0), b = texelFetch(before, at, 0), c = texelFetch(earlier, at, 0);
            vec2 next = first > 0.5 ? a.xy + ${f(MODEL.dt)} * a.zw
                : (3.0 * a.xy - 1.5 * b.xy + c.xy / 3.0 + ${f(MODEL.dt)} * (3.0 * a.zw - 3.0 * b.zw + c.zw)) * 6.0 / 11.0;
            vec4 mean = texelFetch(means, ivec2(at.x, 0), 0);
            next = clamp(next, vec2(-9.0, -8.0), vec2(3.0, 8.0));
            float right = next.y - C * adiabatic(float(at.x) + 0.5) * (mean.y + next.x - mean.x);
            // Starting again takes nothing from the past, which may not be finite.
            if (texelFetch(burst, ivec2(0), 0).w < 0.5) {
                next = vec2(mix(0.0, ${f(MODEL.floor)}, smoothstep(60.0, 140.0, float(at.x))) + 0.1 * sin(0.2 * float(at.y)), 0.0);
                right = 0.0;
            }
            result = vec4(next, right, 1.0);
        }
    `;

    // Averages along y: 16 rows, then the remaining 40.
    const AVERAGE = `
        uniform sampler2D source;
        uniform sampler2D potential;
        uniform float rows;
        uniform float stage;
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            int n = int(rows);
            vec4 sum = vec4(0.0);
            for (int i = 0; i < 40; i++) {
                if (i >= n) break;
                ivec2 q = ivec2(at.x, at.y * n + i);
                vec4 c = texelFetch(source, q, 0);
                if (stage < 0.5) {
                    float n = exp(c.x);
                    c = vec4(c.x, texelFetch(potential, q, 0).x, n, n * n);
                }
                sum += c;
            }
            result = sum / rows;
        }
    `;

    // One number that remembers a crash. The pressure gradient of the pedestal
    // sets it off above one value and it ends below a lower one.
    const BURST = `
        uniform sampler2D means;
        uniform sampler2D burst;
        uniform vec4 crash;          // threshold, armed, 1 at a start, unused
        out vec4 result;
        void main () {
            vec4 state = texelFetch(burst, ivec2(0), 0);
            float inside = 0.0, outside = 0.0;
            for (int i = 0; i < 6; i++) {
                inside += texelFetch(means, ivec2(${EDGE - 26} + i, 0), 0).z / 6.0;
                outside += texelFetch(means, ivec2(${EDGE - 2} + i, 0), 0).z / 6.0;
            }
            float drop = inside - outside;
            float on = state.y;
            if (drop > crash.x) on = 1.0;
            if (drop < 0.62 * crash.x) on = 0.0;
            on *= crash.y;
            float level = state.x + (on - state.x) * (on > state.x ? 0.1 : 0.024);
            // Far beyond any real potential the steps have failed: start the plane
            // again, and hold it for four steps until the history is clean.
            float worst = 0.0;
            for (int i = 4; i < ${NX}; i += 12) {
                float mean = abs(texelFetch(means, ivec2(i, 0), 0).y);
                worst = mean < 1e6 ? max(worst, mean) : 1e6;
            }
            result = worst < 12.0 ? vec4(level, on, drop, crash.z > 0.5 ? 1.0 : min(state.w + 0.25, 1.0)) : vec4(0.0);
        }
    `;

    // Multigrid for lap phi - c(x) phi = right, cells centred, phi = 0 beyond x.
    const GRID = COMMON + `
        uniform vec4 grid;           // cells x, cells y, cell size, unused
        float stiff (float i) {
            float x = (i + 0.5) * grid.z;
            return C * (adiabatic(x) + sheath(x)) * grid.z * grid.z;
        }
        // Sum of the four neighbours and the diagonal, for one cell.
        float diagonal (ivec2 at) {
            return 4.0 + stiff(float(at.x)) + (at.x == 0 ? 1.0 : 0.0) + (at.x == int(grid.x) - 1 ? 1.0 : 0.0);
        }
        ivec2 around (ivec2 at) { return ivec2(at.x, (at.y + int(grid.y)) % int(grid.y)); }
        bool inside (ivec2 at) { return at.x >= 0 && at.x < int(grid.x); }
    `;
    const SMOOTH = GRID + `
        uniform sampler2D guess;
        uniform sampler2D right;
        uniform vec4 pick;           // channel of the right side
        out vec4 result;
        // A guess that is not a sane number counts as none.
        float at_ (ivec2 q) {
            float v = inside(q) ? texelFetch(guess, around(q), 0).x : 0.0;
            return abs(v) < 1e4 ? v : 0.0;
        }
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            float b = dot(texelFetch(right, at, 0), pick) * grid.z * grid.z;
            float sum = at_(at + ivec2(1, 0)) + at_(at - ivec2(1, 0)) + at_(at + ivec2(0, 1)) + at_(at - ivec2(0, 1));
            result = vec4(mix(at_(at), (sum - b) / diagonal(at), 0.8), 0.0, 0.0, 1.0);
        }
    `;
    // What is left over, averaged onto the next coarser grid. On coarse grids
    // the guess is one damped Jacobi step from zero, so it needs no pass.
    const RESTRICT = GRID + `
        uniform sampler2D guess;
        uniform sampler2D right;
        uniform vec4 pick;
        uniform float fresh;         // 1 when the guess is implied
        out vec4 result;
        float source (ivec2 q) { return dot(texelFetch(right, around(q), 0), pick) * grid.z * grid.z; }
        float value (ivec2 q) {
            if (!inside(q)) return 0.0;
            return fresh > 0.5 ? -0.8 * source(q) / diagonal(q) : texelFetch(guess, around(q), 0).x;
        }
        void main () {
            ivec2 at = 2 * ivec2(gl_FragCoord.xy);
            float sum = 0.0;
            for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
                ivec2 q = at + ivec2(i, j);
                sum += source(q) + diagonal(q) * value(q)
                    - value(q + ivec2(1, 0)) - value(q - ivec2(1, 0)) - value(q + ivec2(0, 1)) - value(q - ivec2(0, 1));
            }
            result = vec4(0.25 * sum / (grid.z * grid.z), 0.0, 0.0, 1.0);
        }
    `;
    // Adds the coarser grid's correction, then smooths once.
    const PROLONG = GRID + `
        uniform sampler2D guess;
        uniform sampler2D right;
        uniform sampler2D coarse;
        uniform vec4 pick;
        uniform float fresh;
        out vec4 result;
        float source (ivec2 q) { return dot(texelFetch(right, around(q), 0), pick) * grid.z * grid.z; }
        float value (ivec2 q) {
            if (!inside(q)) return 0.0;
            float own = fresh > 0.5 ? -0.8 * source(q) / diagonal(q) : texelFetch(guess, around(q), 0).x;
            // The correction is odd across a wall: half of it is left in the first cell.
            float wall = q.x == 0 || q.x == int(grid.x) - 1 ? 0.5 : 1.0;
            return own + wall * texture(coarse, (vec2(q) + 0.5) / grid.xy).x;
        }
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            float sum = value(at + ivec2(1, 0)) + value(at - ivec2(1, 0)) + value(at + ivec2(0, 1)) + value(at - ivec2(0, 1));
            result = vec4(mix(value(at), (sum - source(at)) / diagonal(at), 0.8), 0.0, 0.0, 1.0);
        }
    `;

    // The mean profile with small seeded ripples.
    const START = COMMON + `
        uniform vec4 ripples[12];     // waves along y, phase, centre in x, height
        uniform vec4 drive;
        out vec4 result;
        void main () {
            vec2 at = gl_FragCoord.xy;
            float N = mix(drive.x, ${f(MODEL.floor + 0.4)}, smoothstep(${f(EDGE - 34)}, ${f(EDGE + 40)}, at.x));
            for (int i = 0; i < 12; i++) {
                float s = (at.x - ripples[i].z) / 16.0;
                N += ripples[i].w * exp(-s * s) * cos(6.2831853 * ripples[i].x * at.y / float(SIZE.y) + ripples[i].y);
            }
            result = vec4(N, 0.0, 0.0, 1.0);
        }
    `;

    // Gas blown in at the pointer: round puffs of density, without spin. The past
    // steps gain the same, so the time scheme sees no jump.
    const PUFF = COMMON + `
        uniform sampler2D fields;
        uniform sampler2D target;    // the fields, or a past step
        uniform float past;
        uniform vec4 puffs[${MAX_PUFFS}];      // x, y, radius, amount
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            float N = texelFetch(fields, at, 0).x, n = exp(N);
            for (int i = 0; i < ${MAX_PUFFS}; i++) {
                if (puffs[i].w <= 0.0) continue;
                vec2 d = gl_FragCoord.xy - puffs[i].xy;
                d.y -= float(SIZE.y) * round(d.y / float(SIZE.y));
                n += puffs[i].w * exp(-dot(d, d) / (puffs[i].z * puffs[i].z));
            }
            float gain = log(min(n, 2.5)) - N;
            result = texelFetch(target, at, 0);
            result.x += gain;
            if (past < 0.5) result.y += C * adiabatic(gl_FragCoord.x) * gain;
        }
    `;

    // What the picture needs, in filterable half floats: density and its mean.
    const SHARE = COMMON + `
        uniform sampler2D fields;
        uniform sampler2D means;
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy);
            result = vec4(exp(texelFetch(fields, at, 0).x), texelFetch(means, ivec2(at.x, 0), 0).z, 0.0, 1.0);
        }
    `;

    Separatrix.createTurbulence = function (gpu) {
        const { gl } = gpu;
        const programs = {
            rates: gpu.program(RATES), combine: gpu.program(COMBINE), average: gpu.program(AVERAGE), burst: gpu.program(BURST),
            smooth: gpu.program(SMOOTH), restrict: gpu.program(RESTRICT), prolong: gpu.program(PROLONG),
            start: gpu.program(START), puff: gpu.program(PUFF), share: gpu.program(SHARE),
        };
        const full = (format, filter) => gpu.target(NX, NY, format, filter);
        let fields = [0, 1].map(() => full(gl.RGBA32F, gl.NEAREST));
        let phi = [0, 1].map(() => full(gl.RGBA32F, gl.NEAREST));
        const history = [0, 1, 2].map(() => full(gl.RGBA32F, gl.NEAREST));
        let spare = full(gl.RGBA32F, gl.NEAREST);
        const strips = gpu.target(NX, NY / 16, gl.RGBA32F, gl.NEAREST), means = gpu.target(NX, 1, gl.RGBA32F, gl.NEAREST);
        let burst = [0, 1].map(() => gpu.target(1, 1, gl.RGBA32F, gl.NEAREST));
        const shared = full(gl.RGBA16F);
        const grids = Array.from({ length: LEVELS }, (_, i) => {
            const w = NX >> (i + 1), h = NY >> (i + 1);
            const make = () => repeating(gpu.target(w, h, gl.RGBA16F));
            return { grid: [w, h, 2 << i, 0], right: make(), spare: i === LEVELS - 1 ? make() : null, out: make() };
        });
        const nothing = gpu.target(1, 1);
        const FINE = [NX, NY, 1, 0], THIRD = [0, 0, 1, 0], FIRST = [1, 0, 0, 0];
        let begun = 0;
        repeating(shared);

        // The y direction wraps.
        function repeating (target) {
            gl.bindTexture(gl.TEXTURE_2D, target.texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            return target;
        }

        function run (program, uniforms, dest) {
            programs[program].use(uniforms);
            gpu.draw(dest);
        }

        // One V-cycle from the last potential. The largest scales change slowly,
        // so every other step stops two grids short of the coarsest.
        function invert (levels) {
            const right = fields[0], end = levels - 1, last = grids[end];
            run('smooth', { guess: phi[0], right, pick: THIRD, grid: FINE }, phi[1]);
            phi.reverse();
            run('restrict', { guess: phi[0], right, pick: THIRD, fresh: 0, grid: FINE }, grids[0].right);
            for (let i = 0; i < end; i++)
                run('restrict', { right: grids[i].right, pick: FIRST, fresh: 1, grid: grids[i].grid }, grids[i + 1].right);
            run('prolong', { right: last.right, coarse: nothing, pick: FIRST, fresh: 1, grid: last.grid }, last.out);
            for (let i = 0; i < 2 && levels === LEVELS; i++) {
                run('smooth', { guess: last.out, right: last.right, pick: FIRST, grid: last.grid }, last.spare);
                [last.out, last.spare] = [last.spare, last.out];
            }
            for (let i = end - 1; i >= 0; i--)
                run('prolong', { right: grids[i].right, coarse: grids[i + 1].out, pick: FIRST, fresh: 1, grid: grids[i].grid }, grids[i].out);
            run('prolong', { guess: phi[0], right, coarse: grids[0].out, pick: THIRD, fresh: 0, grid: FINE }, phi[1]);
            phi.reverse();
        }

        function average () {
            run('average', { source: fields[0], potential: phi[0], rows: 16, stage: 0 }, strips);
            run('average', { source: strips, potential: phi[0], rows: NY / 16, stage: 1 }, means);
        }

        function start (ripples, drive) {
            const array = new Float32Array(48);
            ripples.forEach((r, i) => array.set(r, 4 * i));
            run('start', { ripples: { array }, drive }, fields[0]);
            [...phi, ...history, ...burst].forEach(target => target.clear());
            average();
            run('burst', { means, burst: burst[0], crash: [1e9, 0, 1, 0] }, burst[1]);
            burst.reverse();
            begun = 0;
        }

        function puff (puffs) {
            const array = new Float32Array(4 * MAX_PUFFS);
            puffs.forEach((p, i) => array.set([p.x, p.y, p.radius, p.amount], 4 * i));
            // The oldest step is about to be overwritten.
            for (let i = 0; i < 2; i++) {
                run('puff', { fields: fields[0], target: history[i], past: 1, puffs: { array } }, spare);
                [history[i], spare] = [spare, history[i]];
            }
            run('puff', { fields: fields[0], target: fields[0], past: 0, puffs: { array } }, fields[1]);
            fields.reverse();
        }

        function advance (steps, drive, crash) {
            for (let i = 0; i < steps; i++) {
                history.unshift(history.pop());
                run('rates', { fields: fields[0], potential: phi[0], means, burst: burst[0], drive }, history[0]);
                run('combine', { now: history[0], before: history[1], earlier: history[2], means, burst: burst[0], first: begun < 2 ? 1 : 0 }, fields[1]);
                fields.reverse();
                if (begun < 2) for (let j = 0; j < 3; j++) invert(LEVELS);
                else invert(begun % 2 ? LEVELS : LEVELS - 2);
                if (begun % 2 || begun < 2) {
                    average();
                    run('burst', { means, burst: burst[0], crash }, burst[1]);
                    burst.reverse();
                }
                begun++;
            }
        }

        function share () {
            run('share', { fields: fields[0], means }, shared);
            return shared;
        }

        return { start, puff, advance, share };
    };
})(window);

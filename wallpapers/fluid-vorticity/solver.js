'use strict';
// Periodic 2D Navier-Stokes. Store both components as one complex field
// u + i v so the pressure projection needs just one FFT pair per step.
Vortex.createSolver = function ({ gl, program, target, draw, sampling }) {
    const { spectrum, SIZE } = Vortex.controller;
    const transport = `
        uniform sampler2D src0;
        uniform vec2 stepUV;
        out vec2 result;
        ${sampling}
        vec2 trace (float sense) {
            vec2 dt = sense * stepUV;
            vec2 mid = uv + 0.5 * dt * sampleAt(src0, uv);
            return uv + dt * sampleAt(src0, mid);
        }
    `;
    const predict = program(transport + `
        void main () {
            result = sampleAt(src0, trace(-1.));
        }
    `);
    const correct = program(transport + `
        uniform sampler2D src1;
        uniform vec4 impulse;
        uniform vec2 domain;
        void main () {
            vec2 back = sampleAt(src1, trace(1.));
            vec2 value = sampleAt(src1, uv) + 0.5 * (sampleAt(src0, uv) - back);
            // Limit the MacCormack correction to the four donors.
            ivec2 n = textureSize(src0,0);
            ivec2 i = ivec2(floor(trace(-1.) * vec2(n) - 0.5));
            ivec2 mask = n - 1;
            vec2 a = texelFetch(src0, i & mask, 0).xy;
            vec2 b = texelFetch(src0, (i+ivec2(1,0)) & mask, 0).xy;
            vec2 c = texelFetch(src0, (i+ivec2(0,1)) & mask, 0).xy;
            vec2 d = texelFetch(src0, (i+1) & mask, 0).xy;
            result = clamp(value, min(min(a,b),min(c,d)), max(max(a,b),max(c,d)));
            vec2 r = (fract(uv - impulse.xy + 0.5) - 0.5) * domain;
            result += impulse.zw * exp(-dot(r,r) / 0.0009);
        }
    `);

    // Stockham autosort. Normalize on the forward transform only.
    const butterfly = program(`
        uniform sampler2D src0;
        uniform int span;
        uniform bool vertical;
        uniform bool inversePass;
        out vec2 result;
        void main () {
            ivec2 p = ivec2(gl_FragCoord.xy);
            int j = vertical ? p.y : p.x;
            int i = (j / span) * (span / 2) + j % (span / 2);
            ivec2 axis = vertical ? ivec2(0,1) : ivec2(1,0);
            ivec2 base = p + (i-j) * axis;
            vec2 a = texelFetch(src0, base, 0).xy;
            vec2 b = texelFetch(src0, base + axis * (textureSize(src0,0)/2), 0).xy;
            float phi = (inversePass ? 1. : -1.) * 6.28318530718 * float(j % span) / float(span);
            result = (a + cos(phi)*b + sin(phi)*vec2(-b.y,b.x)) * (inversePass ? 1. : 0.5);
        }
    `);

    const project = program(`
        uniform sampler2D src0;
        uniform sampler2D src1;
        uniform vec2 domain;
        uniform vec2 decay;
        uniform bool initial;
        out vec2 result;
        void main () {
            ivec2 p = ivec2(gl_FragCoord.xy);
            ivec2 n = textureSize(src0,0);
            ivec2 mode = (p + n/2) % n - n/2;
            // Fix the mean velocity and discard ambiguous Nyquist axes.
            if (all(equal(mode, ivec2(0))) || any(equal(p,n/2))) {
                result = vec2(0.);
                return;
            }
            vec2 k = 6.28318530718 * vec2(mode) / domain;
            vec2 f = vec2(0.);
            ivec2 radius = textureSize(src1,0)/2;
            if (all(lessThan(abs(mode),radius)))
                f = texelFetch(src1, mode+radius, 0).xy;
            if (initial) {
                result = f;
                return;
            }
            // Recover the two complex velocity coefficients from F(k), F(-k).
            vec2 a = texelFetch(src0, p, 0).xy;
            vec2 b = texelFetch(src0, (n-p)%n, 0).xy;
            vec2 u = 0.5 * vec2(a.x+b.x, a.y-b.y);
            vec2 v = 0.5 * vec2(a.y+b.y, b.x-a.x);
            vec2 parallel = (k.x*u + k.y*v) / dot(k,k);
            u -= k.x * parallel;
            v -= k.y * parallel;
            // Exact linear viscous and drag decay for this Fourier mode.
            result = (vec2(u.x-v.y, u.y+v.x) + f) * exp(-decay.x*dot(k,k) - decay.y);
        }
    `);

    const copy = program(sampling + `
        uniform sampler2D src0;
        out vec2 result;
        void main () { result = sampleAt(src0, uv); }
    `);

    // Final velocity diagnostics, with physical grid spacings on both axes.
    const diagnose = program(`
        uniform sampler2D src0;
        uniform vec2 domain;
        uniform int field;
        out vec2 result;
        void main () {
            ivec2 n = textureSize(src0, 0);
            ivec2 p = ivec2(gl_FragCoord.xy);
            ivec2 dx = ivec2(1,0), dy = ivec2(0,1);
            ivec2 mask = n-1;
            vec2 invH = vec2(n) / domain;
            float dvdx = texelFetch(src0,(p+dx)&mask,0).y - texelFetch(src0,(p-dx)&mask,0).y;
            float dudy = texelFetch(src0,(p+dy)&mask,0).x - texelFetch(src0,(p-dy)&mask,0).x;
            float omega = 0.5 * (dvdx*invH.x - dudy*invH.y);
            float value = field == 1 ? length(texelFetch(src0,p,0).xy)
                        : field == 2 ? 0.5 * omega * omega : omega;
            result = vec2(value, 0.);
        }
    `);

    let grid, velocity, predicted, a, b, fields, force;
    const coefficients = target(SIZE, SIZE);
    const noForce = new Float32Array(2 * SIZE * SIZE);
    const zero = [0, 0, 0, 0];

    function transform (inverse) {
        const u = butterfly(a);
        gl.uniform1i(u.inversePass, inverse);
        for (const vertical of [false, true]) {
            gl.uniform1i(u.vertical, vertical);
            for (let span = 2; span <= (vertical ? grid.h : grid.w); span *= 2) {
                gl.uniform1i(u.span, span);
                gl.bindTexture(gl.TEXTURE_2D, a.texture);
                draw(b);
                [a, b] = [b, a];
            }
        }
    }

    function solve (data, viscosity, drag, initial) {
        gl.bindTexture(gl.TEXTURE_2D, coefficients.texture);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SIZE, SIZE, gl.RG, gl.FLOAT, data);
        if (!initial) transform(false);
        const u = project(a, coefficients);
        gl.uniform1i(u.initial, initial);
        gl.uniform2f(u.domain, grid.x, grid.y);
        gl.uniform2f(u.decay, viscosity, drag);
        draw(b);
        [a, b] = [b, a];
        transform(true);
        [velocity, a] = [a, velocity];
    }

    function resize (next, seed, restart) {
        const changed = !grid || grid.x !== next.x || grid.y !== next.y;
        const reallocate = !grid || grid.w !== next.w || grid.h !== next.h;
        if (reallocate) {
            const old = [velocity, predicted, fields, a, b];
            const { w, h } = next;
            velocity = target(w, h, true);
            predicted = target(w, h, true);
            fields = target(w, h, true);
            a = target(w, h, true);
            b = target(w, h, true);
            if (old[0] && !restart) {
                copy(old[0]);
                draw(velocity);
            }
            old.forEach(t => t?.dispose());
        }
        grid = next;
        if (restart || changed) force = spectrum(seed, grid);
        if (restart) solve(force('initial', 0, 0.045), 0, 0, true);
        else if (changed || reallocate) {
            // Stretching the picture changes physical derivatives. Re-project
            // even if a host resize arrives between simulation steps.
            copy(velocity);
            draw(a);
            solve(noForce, 0, 0, false);
        }
    }

    function step (settings, dt, impulse) {
        const u = predict(velocity);
        gl.uniform2f(u.stepUV, dt / grid.x, dt / grid.y);
        draw(predicted);
        const v = correct(velocity, predicted);
        gl.uniform2f(v.stepUV, dt / grid.x, dt / grid.y);
        gl.uniform2f(v.domain, grid.x, grid.y);
        gl.uniform4fv(v.impulse, impulse || zero);
        draw(a);
        const rms = 0.012 * settings.flow_vitality / 50;
        solve(force(settings.forcing_scale, dt, dt * rms),
            dt * settings.viscosity * 1e-6, dt * settings.drag * 0.01, false);
    }

    function measure (field) {
        const u = diagnose(velocity);
        gl.uniform2f(u.domain, grid.x, grid.y);
        gl.uniform1i(u.field, field === 'speed' ? 1 : field === 'enstrophy' ? 2 : 0);
        draw(fields);
        return fields;
    }

    return { resize, step, measure, get velocity () { return velocity; } };
};

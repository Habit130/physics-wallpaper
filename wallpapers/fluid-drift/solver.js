/*
MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// Fluid Drift: GPU Navier-Stokes velocity solver. The passes (curl, vorticity
// confinement, divergence, pressure, gradient subtraction, advection) are the
// upstream script.js solver; the splat pass takes up to eight splats at once.
// A Driving Field force pass runs first in every step: it adds the curl of
// the controller's analytic stream function to the velocity, after the
// splats and before curl, vorticity, projection and advection (Stable Fluids
// operator splitting, Stam 1999), so projection removes any residual
// discrete divergence.
//
// There is no dye: colour is the marbling medium's (medium.js), which reads
// this solver's velocity.
//
// Interface (FluidDrift.solver.create(gpu, quality)):
//   quality         optional Power Mode budgets { simResolution,
//                   pressureIterations }; CONFIG (the High budgets) supplies
//                   anything missing or invalid
//   resize()        fit the fields to the canvas, keeping the flow
//   setQuality(q)   adopt new budgets live: fields are resized only when
//                   their dimensions change (the resize copies the picture
//                   across and frees what it replaces); true if they changed
//   clear()         stop all motion
//   splat(splats)   apply the controller's pointer impulses ({ x, y, dx, dy, sigma })
//   step(dt, field) advance the fluid by dt seconds under the controller's
//                   Driving Field descriptor ({ margin, primitives }; see
//                   controller.js); a missing or empty field adds no force
//   fields          read-only views { velocity, dithering }; velocity is in
//                   velocity texels per second
//   dispose()

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift = root.FluidDrift || {};

    // Calm settings (upstream: velocity dissipation 0.2, curl 30), as
    // accepted on the ticket #18 prototype.
    const CONFIG = {
        SIM_RESOLUTION: 128,
        VELOCITY_DISSIPATION: 0.5,
        PRESSURE: 0.8,
        PRESSURE_ITERATIONS: 20,
        CURL: 8,
    };
    const MAX_SPLATS = 8;
    const MAX_PRIMITIVES = 24;
    const PRIMITIVE_KINDS = { gauss: 0, mode: 1 };

    function budgetOr (value, fallback) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
    }

    function create (gpu, quality) {
        const budgets = quality || {};
        let simResolution = budgetOr(budgets.simResolution, CONFIG.SIM_RESOLUTION);
        let pressureIterations = budgetOr(budgets.pressureIterations, CONFIG.PRESSURE_ITERATIONS);
        const gl = gpu.gl;
        const ext = gpu.ext;
        const vertex = gpu.baseVertexShader;
        const fragment = (source, keywords) => gpu.compileShader(gl.FRAGMENT_SHADER, source, keywords);

        const clearProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            uniform sampler2D uTexture;
            uniform float value;

            void main () {
                gl_FragColor = value * texture2D(uTexture, vUv);
            }
        `));

        const splatProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uTarget;
            uniform float aspectRatio;
            uniform int count;
            uniform vec3 points[${MAX_SPLATS}];
            uniform vec3 values[${MAX_SPLATS}];

            void main () {
                vec3 sum = vec3(0.0);
                for (int i = 0; i < ${MAX_SPLATS}; i++) {
                    if (i >= count) break;
                    vec2 p = vUv - points[i].xy;
                    p.x *= aspectRatio;
                    sum += exp(-dot(p, p) / points[i].z) * values[i];
                }
                vec3 base = texture2D(uTarget, vUv).xyz;
                gl_FragColor = vec4(base + sum, 1.0);
            }
        `));

        const advectionProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uVelocity;
            uniform sampler2D uSource;
            uniform vec2 texelSize;
            uniform float dt;
            uniform float dissipation;

            vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {
                vec2 st = uv / tsize - 0.5;

                vec2 iuv = floor(st);
                vec2 fuv = fract(st);

                vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);
                vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);
                vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);
                vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);

                return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
            }

            void main () {
            #ifdef MANUAL_FILTERING
                vec2 coord = vUv - dt * bilerp(uVelocity, vUv, texelSize).xy * texelSize;
                vec4 result = bilerp(uSource, coord, texelSize);
            #else
                vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
                vec4 result = texture2D(uSource, coord);
            #endif
                float decay = 1.0 + dissipation * dt;
                gl_FragColor = result / decay;
            }
        `, ext.supportLinearFiltering ? null : ['MANUAL_FILTERING']));

        const divergenceProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            varying highp vec2 vL;
            varying highp vec2 vR;
            varying highp vec2 vT;
            varying highp vec2 vB;
            uniform sampler2D uVelocity;

            void main () {
                float L = texture2D(uVelocity, vL).x;
                float R = texture2D(uVelocity, vR).x;
                float T = texture2D(uVelocity, vT).y;
                float B = texture2D(uVelocity, vB).y;

                vec2 C = texture2D(uVelocity, vUv).xy;
                if (vL.x < 0.0) { L = -C.x; }
                if (vR.x > 1.0) { R = -C.x; }
                if (vT.y > 1.0) { T = -C.y; }
                if (vB.y < 0.0) { B = -C.y; }

                float div = 0.5 * (R - L + T - B);
                gl_FragColor = vec4(div, 0.0, 0.0, 1.0);
            }
        `));

        const curlProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            varying highp vec2 vL;
            varying highp vec2 vR;
            varying highp vec2 vT;
            varying highp vec2 vB;
            uniform sampler2D uVelocity;

            void main () {
                float L = texture2D(uVelocity, vL).y;
                float R = texture2D(uVelocity, vR).y;
                float T = texture2D(uVelocity, vT).x;
                float B = texture2D(uVelocity, vB).x;
                float vorticity = R - L - T + B;
                gl_FragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);
            }
        `));

        const vorticityProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform sampler2D uVelocity;
            uniform sampler2D uCurl;
            uniform float curl;
            uniform float dt;

            void main () {
                float L = texture2D(uCurl, vL).x;
                float R = texture2D(uCurl, vR).x;
                float T = texture2D(uCurl, vT).x;
                float B = texture2D(uCurl, vB).x;
                float C = texture2D(uCurl, vUv).x;

                vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
                force /= length(force) + 0.0001;
                force *= curl * C;
                force.y *= -1.0;

                vec2 velocity = texture2D(uVelocity, vUv).xy;
                velocity += force * dt;
                velocity = min(max(velocity, -1000.0), 1000.0);
                gl_FragColor = vec4(velocity, 0.0, 1.0);
            }
        `));

        const pressureProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            varying highp vec2 vL;
            varying highp vec2 vR;
            varying highp vec2 vT;
            varying highp vec2 vB;
            uniform sampler2D uPressure;
            uniform sampler2D uDivergence;

            void main () {
                float L = texture2D(uPressure, vL).x;
                float R = texture2D(uPressure, vR).x;
                float T = texture2D(uPressure, vT).x;
                float B = texture2D(uPressure, vB).x;
                float divergence = texture2D(uDivergence, vUv).x;
                float pressure = (L + R + B + T - divergence) * 0.25;
                gl_FragColor = vec4(pressure, 0.0, 0.0, 1.0);
            }
        `));

        const gradientSubtractProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            varying highp vec2 vL;
            varying highp vec2 vR;
            varying highp vec2 vT;
            varying highp vec2 vB;
            uniform sampler2D uPressure;
            uniform sampler2D uVelocity;

            void main () {
                float L = texture2D(uPressure, vL).x;
                float R = texture2D(uPressure, vR).x;
                float T = texture2D(uPressure, vT).x;
                float B = texture2D(uPressure, vB).x;
                vec2 velocity = texture2D(uVelocity, vUv).xy;
                velocity.xy -= vec2(R - L, T - B);
                gl_FragColor = vec4(velocity, 0.0, 1.0);
            }
        `));

        // Two vec4 uniforms per primitive; WebGL 1 guarantees only 16
        // fragment vectors, so take what this GPU allows, up to 24.
        const uniformVectors = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) || 16;
        const maxPrimitives = Math.max(1, Math.min(MAX_PRIMITIVES, Math.floor((uniformVectors - 8) / 2)));

        // Driving Field: velocity += curl(E * psi) * dt, curl psi = (dpsi/dy,
        // -dpsi/dx), psi the sum of the primitives in physical coordinates
        // (shorter axis 1, origin at the centre) and E the separable quintic
        // smootherstep (C2, zero slope) four-edge envelope. The curl is a
        // central difference of the analytic psi, so the force is
        // divergence-free up to that difference.
        const forceProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uVelocity;
            uniform vec2 dims;
            uniform float margin;
            uniform float dt;
            uniform int count;
            uniform vec4 heads[${maxPrimitives}];
            uniform vec4 shapes[${maxPrimitives}];

            const float PI = 3.14159265;

            float edge (float d) {
                float t = clamp(d / margin, 0.0, 1.0);
                return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
            }

            float psiAt (vec2 uv) {
                vec2 p = (uv - 0.5) * dims;
                // keeps cell modes' psi ~ d^2 at the walls: no wall-band jets
                float window = sin(PI * uv.x) * sin(PI * uv.y);
                float total = 0.0;
                for (int i = 0; i < ${maxPrimitives}; i++) {
                    if (i >= count) break;
                    vec4 h = heads[i];
                    vec4 q = shapes[i];
                    float v;
                    if (h.x < 0.5) {
                        vec2 d = p - q.xy;
                        v = exp(-dot(d, d) / (q.z * q.z));
                    } else {
                        v = sin(q.x * PI * uv.x) * sin(q.y * PI * uv.y) * window;
                    }
                    total += h.y * v;
                }
                vec2 wall = min(uv, 1.0 - uv) * dims;
                return total * edge(wall.x) * edge(wall.y);
            }

            void main () {
                const float eps = 1.0 / 256.0;
                vec2 ex = vec2(eps / dims.x, 0.0);
                vec2 ey = vec2(0.0, eps / dims.y);
                float dpdx = (psiAt(vUv + ex) - psiAt(vUv - ex)) / (2.0 * eps);
                float dpdy = (psiAt(vUv + ey) - psiAt(vUv - ey)) / (2.0 * eps);
                vec2 velocity = texture2D(uVelocity, vUv).xy;
                velocity += vec2(dpdy, -dpdx) * dt;
                velocity = min(max(velocity, -1000.0), 1000.0);
                gl_FragColor = vec4(velocity, 0.0, 1.0);
            }
        `));
        const heads = new Float32Array(maxPrimitives * 4);
        const shapes = new Float32Array(maxPrimitives * 4);

        const programs = [clearProgram, splatProgram, advectionProgram, divergenceProgram,
            curlProgram, vorticityProgram, pressureProgram, gradientSubtractProgram, forceProgram];

        const dithering = gpu.createTextureAsync('LDR_LLL1_0.png');

        let velocity;
        let divergence;
        let curl;
        let pressure;

        function resize () {
            const simRes = gpu.getResolution(simResolution);
            gl.disable(gl.BLEND);

            if (velocity == null)
                velocity = gpu.createDoubleFBO(simRes.width, simRes.height, ext.formatRG, gpu.linear);
            else
                velocity = gpu.resizeDoubleFBO(velocity, simRes.width, simRes.height, ext.formatRG, gpu.linear);

            if (divergence && divergence.width === simRes.width && divergence.height === simRes.height)
                return;
            [divergence, curl, pressure].forEach(target => target && target.dispose());
            divergence = gpu.createFBO(simRes.width, simRes.height, ext.formatR, gl.NEAREST);
            curl = gpu.createFBO(simRes.width, simRes.height, ext.formatR, gl.NEAREST);
            pressure = gpu.createDoubleFBO(simRes.width, simRes.height, ext.formatR, gl.NEAREST);
        }

        function clearField (target) {
            clearProgram.bind();
            gl.uniform1i(clearProgram.uniforms.uTexture, target.read.attach(0));
            gl.uniform1f(clearProgram.uniforms.value, 0.0);
            gpu.blit(target.write);
            target.swap();
        }

        function clear () {
            gl.disable(gl.BLEND);
            [velocity, pressure].forEach(clearField);
        }

        // Adds `values` (three floats per splat) into `target` round `points`.
        function splatInto (target, count, points, values) {
            gl.uniform1i(splatProgram.uniforms.uTarget, target.read.attach(0));
            gl.uniform1i(splatProgram.uniforms.count, count);
            gl.uniform3fv(splatProgram.uniforms.points, points);
            gl.uniform3fv(splatProgram.uniforms.values, values);
            gpu.blit(target.write);
            target.swap();
        }

        const points = new Float32Array(MAX_SPLATS * 3);
        const forces = new Float32Array(MAX_SPLATS * 3);

        function splat (splats) {
            if (!splats.length) return;
            gl.disable(gl.BLEND);
            const aspectRatio = gl.drawingBufferWidth / gl.drawingBufferHeight;
            splatProgram.bind();
            gl.uniform1f(splatProgram.uniforms.aspectRatio, aspectRatio);
            for (let start = 0; start < splats.length; start += MAX_SPLATS) {
                const batch = splats.slice(start, start + MAX_SPLATS);
                points.fill(0);
                forces.fill(0);
                batch.forEach((s, i) => {
                    // sigma is in shorter-axis units; the shader measures
                    // distance in height units (x scaled by the aspect).
                    const scale = aspectRatio < 1 ? aspectRatio : 1;
                    points.set([s.x, s.y, s.sigma * s.sigma * scale * scale], i * 3);
                    forces.set([s.dx, s.dy, 0], i * 3);
                });
                splatInto(velocity, batch.length, points, forces);
            }
        }

        // The Driving Field force pass, at simulation resolution in place on
        // the velocity double framebuffer (no extra memory).
        function drive (field, dt) {
            if (!field || !field.primitives || !field.primitives.length || !(dt > 0)) return;
            let primitives = field.primitives;
            if (primitives.length > maxPrimitives) {
                primitives = primitives.slice()
                    .sort((a, b) => Math.abs(b.amplitude) - Math.abs(a.amplitude))
                    .slice(0, maxPrimitives);
            }
            heads.fill(0);
            shapes.fill(0);
            primitives.forEach((p, i) => {
                heads.set([PRIMITIVE_KINDS[p.kind], p.amplitude, 0, 0], i * 4);
                if (p.kind === 'gauss') shapes.set([p.x, p.y, p.size, 0], i * 4);
                else shapes.set([p.m, p.n, 0, 0], i * 4);
            });
            const shorter = Math.min(velocity.width, velocity.height);
            forceProgram.bind();
            gl.uniform1i(forceProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform2f(forceProgram.uniforms.dims, velocity.width / shorter, velocity.height / shorter);
            gl.uniform1f(forceProgram.uniforms.margin, Math.max(0.005, field.margin));
            gl.uniform1f(forceProgram.uniforms.dt, dt);
            gl.uniform1i(forceProgram.uniforms.count, primitives.length);
            gl.uniform4fv(forceProgram.uniforms.heads, heads);
            gl.uniform4fv(forceProgram.uniforms.shapes, shapes);
            gpu.blit(velocity.write);
            velocity.swap();
        }

        function step (dt, field) {
            gl.disable(gl.BLEND);
            drive(field, dt);

            curlProgram.bind();
            gl.uniform2f(curlProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(curlProgram.uniforms.uVelocity, velocity.read.attach(0));
            gpu.blit(curl);

            vorticityProgram.bind();
            gl.uniform2f(vorticityProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(vorticityProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform1i(vorticityProgram.uniforms.uCurl, curl.attach(1));
            gl.uniform1f(vorticityProgram.uniforms.curl, CONFIG.CURL);
            gl.uniform1f(vorticityProgram.uniforms.dt, dt);
            gpu.blit(velocity.write);
            velocity.swap();

            divergenceProgram.bind();
            gl.uniform2f(divergenceProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(divergenceProgram.uniforms.uVelocity, velocity.read.attach(0));
            gpu.blit(divergence);

            clearProgram.bind();
            gl.uniform1i(clearProgram.uniforms.uTexture, pressure.read.attach(0));
            gl.uniform1f(clearProgram.uniforms.value, CONFIG.PRESSURE);
            gpu.blit(pressure.write);
            pressure.swap();

            pressureProgram.bind();
            gl.uniform2f(pressureProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(pressureProgram.uniforms.uDivergence, divergence.attach(0));
            for (let i = 0; i < pressureIterations; i++) {
                gl.uniform1i(pressureProgram.uniforms.uPressure, pressure.read.attach(1));
                gpu.blit(pressure.write);
                pressure.swap();
            }

            gradientSubtractProgram.bind();
            gl.uniform2f(gradientSubtractProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(gradientSubtractProgram.uniforms.uPressure, pressure.read.attach(0));
            gl.uniform1i(gradientSubtractProgram.uniforms.uVelocity, velocity.read.attach(1));
            gpu.blit(velocity.write);
            velocity.swap();

            advectionProgram.bind();
            gl.uniform2f(advectionProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            const velocityId = velocity.read.attach(0);
            gl.uniform1i(advectionProgram.uniforms.uVelocity, velocityId);
            gl.uniform1i(advectionProgram.uniforms.uSource, velocityId);
            gl.uniform1f(advectionProgram.uniforms.dt, dt);
            gl.uniform1f(advectionProgram.uniforms.dissipation, CONFIG.VELOCITY_DISSIPATION);
            gpu.blit(velocity.write);
            velocity.swap();
        }

        // Read-only views of the current fields; take them afresh each frame,
        // because the solver swaps its buffers as it steps.
        const fields = {
            get velocity () { return velocity.read.view; },
            get dithering () { return dithering; },
        };

        function dispose () {
            [velocity, divergence, curl, pressure].forEach(target => target && target.dispose());
            dithering.dispose();
            programs.forEach(p => p.dispose());
        }

        function setQuality (next) {
            if (!next || typeof next !== 'object') return false;
            const sim = budgetOr(next.simResolution, simResolution);
            const pressure = budgetOr(next.pressureIterations, pressureIterations);
            if (sim === simResolution && pressure === pressureIterations)
                return false;
            simResolution = sim;
            pressureIterations = pressure;
            resize();
            return true;
        }

        resize();
        return { resize, setQuality, clear, splat, step, fields, dispose };
    }

    FluidDrift.solver = { create, CONFIG };
})(window);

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

// Fluid Flow: GPU Navier-Stokes fluid solver. The passes (curl, vorticity
// confinement, divergence, pressure, gradient subtraction, advection) are the
// upstream script.js solver; the splat pass takes up to eight splats at once.
// A Driving Field force pass runs first in every step: it adds the curl of
// the controller's analytic stream function to the velocity, after the
// splats and before curl, vorticity, projection and advection (Stable Fluids
// operator splitting, Stam 1999), so projection removes any residual
// discrete divergence and the curl field renderers read is current.
//
// The dye field is palette-free: red holds dye density and green holds density
// times the gradient coordinate (hue), so advection and dissipation, being
// linear, keep hue = green / red meaningful wherever dyes mix. Renderers map
// it to colour.
//
// Interface (FluidFlow.solver.create(gpu, quality)):
//   quality         optional Power Mode budgets { simResolution,
//                   dyeResolution, pressureIterations }; CONFIG (the High
//                   budgets) supplies anything missing or invalid
//   resize()        fit the fields to the canvas, keeping the fluid
//   setQuality(q)   adopt new budgets live: fields are resized only when
//                   their dimensions change (the resize copies the picture
//                   across and frees what it replaces); true if they changed
//   clear()         empty every field
//   splat(splats)   apply the controller's splats ({ x, y, dx, dy, dye, hue, sigma });
//                   a batch with no velocity skips the velocity pass, one
//                   with no dye skips the high-resolution dye pass
//   step(dt, field) advance the fluid by dt seconds under the controller's
//                   Driving Field descriptor ({ margin, primitives }; see
//                   controller.js); a missing or empty field adds no force.
//                   A field with regime 'turbulence' instead stirs with its
//                   Fourier modes under the forced-dissipative dynamics
//                   (TURBULENCE below); curl is not updated in that regime
//   discharge(list) stamp a batch of Lightning paths once into both fields
//   flash(tint) composite their fading light after Silk Dye
//   fields          read-only views { velocity, curl, dye, dithering } for renderers
//   dispose()

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow = root.FluidFlow || {};

    // Calm, long-lived settings (upstream: dissipation 1 and 0.2, curl 30).
    // Dye lives about 6 s (half-life 5.8 s) so the Driving Field can stretch
    // it into ribbons.
    const CONFIG = {
        SIM_RESOLUTION: 128,
        DYE_RESOLUTION: 1024,
        DENSITY_DISSIPATION: 0.12,
        VELOCITY_DISSIPATION: 0.5,
        PRESSURE: 0.8,
        PRESSURE_ITERATIONS: 20,
        CURL: 8,
    };
    const MAX_SPLATS = 8;
    const MAX_PRIMITIVES = 24;
    const MAX_MODES = 24;
    // The Turbulence regime's forced-dissipative dynamics, validated by habit
    // on the Turbulence Lab prototype: weak linear drag (large-scale
    // friction) and explicit viscosity (small scales) instead of the strong
    // uniform drag, no vorticity confinement, a fully warm-started and
    // longer pressure solve (1.5 x the Power Mode iterations: 30 in High)
    // and MacCormack velocity advection.
    const TURBULENCE = {
        VELOCITY_DISSIPATION: 0.12,
        VISCOSITY: 1.5,          // texels^2 / s
        PRESSURE: 1.0,
        PRESSURE_SCALE: 1.5,
    };
    // RGBA16F dye stops decaying once a step's relative decay, dissipation x
    // dt, falls below half an fp16 ULP (2^-11): every value would round back
    // to itself and freeze into bands. Dye dissipation never goes below 0.08,
    // nor below 1.25 x 2^-11 / dt, so the floor follows the frame rate
    // (CONFIG's 0.12 is above it up to about 196 Hz).
    const DENSITY_FLOOR = 0.08;
    const HALF_ULP = Math.pow(2, -11);
    const PRIMITIVE_KINDS = { gauss: 0, mode: 1, ring: 2, gyre: 3 };

    function dyeDissipation (dt) {
        const frameFloor = dt > 0 ? 1.25 * HALF_ULP / dt : 0;
        return Math.max(CONFIG.DENSITY_DISSIPATION, DENSITY_FLOOR, frameFloor);
    }

    function budgetOr (value, fallback) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? Math.round(number) : fallback;
    }

    // Rasterize a line integral of Gaussian splats as additive point sprites.
    // The same buffer draws into both fields and briefly lights the canvas.
    // Cost scales with path length instead of a full-screen pass per segment.
    function createBrush (gpu) {
        const gl = gpu.gl;
        const vertex = gpu.compileShader(gl.VERTEX_SHADER, `
            precision highp float;
            attribute vec4 aPosition; // texture xy and weighted tangent
            uniform float diameter;
            uniform float push;
            uniform vec3 color;
            varying vec3 amount;
            void main () {
                gl_Position = vec4(2.0 * aPosition.xy - 1.0, 0.0, 1.0);
                gl_PointSize = diameter;
                amount = vec3(push * aPosition.zw, 0.0) + color * length(aPosition.zw);
            }
        `);
        const program = gpu.program(vertex, gpu.compileShader(gl.FRAGMENT_SHADER, `
            precision highp float;
            varying vec3 amount;
            void main () {
                vec2 d = 5.0 * (gl_PointCoord - 0.5);
                gl_FragColor = vec4(amount * exp(-dot(d, d)), 0.0);
            }
        `));
        gl.deleteShader(vertex);
        const buffer = gl.createBuffer();
        const scaledColor = new Float32Array(3);
        const u = program.uniforms;
        function draw (points, target, sigma, push, rgb) {
            const w = target ? target.width : gl.drawingBufferWidth;
            const h = target ? target.height : gl.drawingBufferHeight;
            gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
            gl.viewport(0, 0, w, h);
            program.bind();
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, points, gl.STREAM_DRAW);
            gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
            gl.uniform1f(u.diameter, 5 * sigma * Math.min(w, h));
            // Normalize by the Gaussian line integral, independent of the
            // vertex count or the target's resolution.
            const scale = 1 / (sigma * Math.sqrt(Math.PI));
            scaledColor[0] = rgb[0] * scale;
            scaledColor[1] = rgb[1] * scale;
            scaledColor[2] = rgb[2] * scale;
            gl.uniform1f(u.push, push * scale);
            gl.uniform3fv(u.color, scaledColor);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.drawArrays(gl.POINTS, 0, points.length / 4);
            gl.disable(gl.BLEND);
            gpu.bindQuad();
        }
        function dispose () {
            gl.deleteBuffer(buffer);
            program.dispose();
        }
        return { draw, dispose };
    }

    // Midpoint quadrature along each segment. Pack tangent times arc length
    // into zw so a short segment can't inject as much as a long one.
    function brushPoints (paths, aspect) {
        const points = [];
        for (const path of paths) {
            for (let i = 1; i < path.points.length; i++) {
                const [x, y] = path.points[i - 1];
                const dx = path.points[i][0] - x;
                const dy = path.points[i][1] - y;
                const sx = dx * Math.max(1, aspect);
                const sy = dy * Math.max(1, 1 / aspect);
                const count = Math.ceil(Math.hypot(sx, sy) / 0.0015);
                for (let j = 0; j < count; j++) {
                    const t = (j + 0.5) / count;
                    points.push(x + dx * t, y + dy * t, sx * path.gain / count, sy * path.gain / count);
                }
            }
        }
        return new Float32Array(points);
    }

    function create (gpu, quality) {
        const budgets = quality || {};
        let simResolution = budgetOr(budgets.simResolution, CONFIG.SIM_RESOLUTION);
        let dyeResolution = budgetOr(budgets.dyeResolution, CONFIG.DYE_RESOLUTION);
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
            uniform vec2 dyeTexelSize;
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
                vec4 result = bilerp(uSource, coord, dyeTexelSize);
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

        // Three vec4 uniforms per primitive; WebGL 1 guarantees only 16
        // fragment vectors, so take what this GPU allows, up to 24.
        const uniformVectors = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) || 16;
        const maxPrimitives = Math.max(1, Math.min(MAX_PRIMITIVES, Math.floor((uniformVectors - 8) / 3)));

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
            uniform vec4 waves[${maxPrimitives}];

            const float PI = 3.14159265;

            float tanhApprox (float x) {
                float t = exp(-2.0 * abs(x));
                return sign(x) * (1.0 - t) / (1.0 + t);
            }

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
                    } else if (h.x < 1.5) {
                        v = sin(q.x * PI * uv.x) * sin(q.y * PI * uv.y) * window;
                    } else if (h.x < 2.5) {
                        vec4 w = waves[i];
                        vec2 d = p - q.xy;
                        float r = length(d);
                        float angle = r > 1e-4 ? atan(d.y, d.x) : 0.0;
                        float radius = q.z * (1.0 + w.x * sin(3.0 * angle + w.y) + w.z * sin(5.0 * angle + w.w));
                        v = q.w * (tanhApprox((r - radius) / q.w) - 1.0);
                    } else {
                        float X = q.y < 0.5 ? uv.x : uv.y;
                        float Y = q.y < 0.5 ? uv.y : uv.x;
                        float x2 = 2.0 * X;
                        float f = q.x * x2 * x2 + (1.0 - 2.0 * q.x) * x2;
                        v = sin(PI * f) * sin(PI * Y) * window;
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
        const waves = new Float32Array(maxPrimitives * 4);

        // ---- the Turbulence regime ----

        // One vec4 uniform per mode, within what this GPU allows.
        const maxModes = Math.max(1, Math.min(MAX_MODES, uniformVectors - 8));

        // Stochastic forcing: velocity += curl(E * psi) * dt with psi the sum
        // of the controller's Fourier modes, ar cos(2 pi k.p) - ai sin(2 pi k.p),
        // under the same envelope and central-difference curl as the Driving
        // Field pass.
        const turbulenceForceProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uVelocity;
            uniform vec2 dims;
            uniform float margin;
            uniform float dt;
            uniform int count;
            uniform vec4 modes[${maxModes}];

            const float TWO_PI = 6.28318531;

            float edge (float d) {
                float t = clamp(d / margin, 0.0, 1.0);
                return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
            }

            float psiAt (vec2 uv) {
                vec2 p = (uv - 0.5) * dims;
                float total = 0.0;
                for (int i = 0; i < ${maxModes}; i++) {
                    if (i >= count) break;
                    vec4 m = modes[i];
                    float phase = TWO_PI * dot(m.xy, p);
                    total += m.z * cos(phase) - m.w * sin(phase);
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

        // Explicit viscosity, one forward-Euler substep:
        // u += k lap u with k = nu dt / substeps (texel units, k <= 0.2).
        const viscosityProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform sampler2D uVelocity;
            uniform float k;

            void main () {
                vec2 C = texture2D(uVelocity, vUv).xy;
                vec2 L = texture2D(uVelocity, vL).xy;
                vec2 R = texture2D(uVelocity, vR).xy;
                vec2 T = texture2D(uVelocity, vT).xy;
                vec2 B = texture2D(uVelocity, vB).xy;
                gl_FragColor = vec4(C + k * (L + R + T + B - 4.0 * C), 0.0, 1.0);
            }
        `));

        // MacCormack correction of a semi-Lagrangian step (Selle et al.
        // 2008): forward + (source - back) / 2, clamped to the source texels
        // round the back-traced point so it adds no new extrema.
        const macCormackProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uVelocity;
            uniform sampler2D uSource;
            uniform sampler2D uForward;
            uniform sampler2D uBack;
            uniform vec2 texelSize;
            uniform vec2 sourceTexelSize;
            uniform float dt;
            uniform float dissipation;

            void main () {
                vec2 coord = vUv - dt * texture2D(uVelocity, vUv).xy * texelSize;
                vec4 forward = texture2D(uForward, vUv);
                vec4 result = forward + 0.5 * (texture2D(uSource, vUv) - texture2D(uBack, vUv));
                vec2 st = coord / sourceTexelSize - 0.5;
                vec2 i = floor(st);
                vec4 a = texture2D(uSource, (i + vec2(0.5, 0.5)) * sourceTexelSize);
                vec4 b = texture2D(uSource, (i + vec2(1.5, 0.5)) * sourceTexelSize);
                vec4 c = texture2D(uSource, (i + vec2(0.5, 1.5)) * sourceTexelSize);
                vec4 d = texture2D(uSource, (i + vec2(1.5, 1.5)) * sourceTexelSize);
                result = clamp(result, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
                gl_FragColor = result / (1.0 + dissipation * dt);
            }
        `));
        const modeValues = new Float32Array(maxModes * 4);

        const programs = [clearProgram, splatProgram, advectionProgram, divergenceProgram,
            curlProgram, vorticityProgram, pressureProgram, gradientSubtractProgram, forceProgram,
            turbulenceForceProgram, viscosityProgram, macCormackProgram];

        const dithering = gpu.createTextureAsync('LDR_LLL1_0.png');

        let dye;
        let velocity;
        let divergence;
        let curl;
        let pressure;
        let scratch = {};   // MacCormack intermediates, made on first use

        function scratchLike (name, target, format) {
            const held = scratch[name];
            if (held && held.width === target.width && held.height === target.height) return held;
            if (held) held.dispose();
            scratch[name] = gpu.createFBO(target.width, target.height, format, gpu.linear);
            return scratch[name];
        }

        function resize () {
            const simRes = gpu.getResolution(simResolution);
            const dyeRes = gpu.getResolution(dyeResolution);
            gl.disable(gl.BLEND);

            if (dye == null)
                dye = gpu.createDoubleFBO(dyeRes.width, dyeRes.height, ext.formatRGBA, gpu.linear);
            else
                dye = gpu.resizeDoubleFBO(dye, dyeRes.width, dyeRes.height, ext.formatRGBA, gpu.linear);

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

        let brush = null;
        const FLASH_PEAK = 2 / 60;
        const FLASH_DURATION = 0.26;
        let flashes = [];

        function discharge (strikes) {
            for (const strike of strikes) {
                if (!brush) brush = createBrush(gpu);
                const points = brushPoints(strike.paths, gl.drawingBufferWidth / gl.drawingBufferHeight);
                brush.draw(points, velocity.read, 0.016, strike.push, [0, 0, 0]);
                brush.draw(points, dye.read, 0.0045, 0, [strike.dye, strike.dye * strike.hue, 0]);
                flashes.push({ points, age: 0, firstDraw: null });
            }
        }

        // Only light persists at the discharge site. No more dye or momentum
        // is added as the independent fluid trace rolls up underneath it.
        function flash (tint) {
            if (!flashes.length) return;
            for (const f of flashes) {
                // Keep the same decay phase at common simulation times.
                // Hold the peak for two steps, or until first presentation
                // if an unusually low host cap skipped the entire peak.
                if (f.firstDraw === null) f.firstDraw = f.age;
                const fade = f.age === f.firstDraw ? 0 : Math.max(0, f.age - FLASH_PEAK);
                const light = Math.pow(1 - fade / (FLASH_DURATION - FLASH_PEAK), 2);
                brush.draw(f.points, null, 0.0018, 0, [light, light, light]);
                brush.draw(f.points, null, 0.012, 0, tint.map(c => c * light * 0.45));
            }
        }

        function clear () {
            flashes = [];
            gl.disable(gl.BLEND);
            [dye, velocity, pressure].forEach(clearField);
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
        const dyes = new Float32Array(MAX_SPLATS * 3);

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
                dyes.fill(0);
                let anyForce = false;
                let anyDye = false;
                batch.forEach((s, i) => {
                    // sigma is in shorter-axis units; the shader measures
                    // distance in height units (x scaled by the aspect).
                    // controller.js's pointerSigma inverts this for the
                    // pointer's upstream radius: change both together.
                    const scale = aspectRatio < 1 ? aspectRatio : 1;
                    points.set([s.x, s.y, s.sigma * s.sigma * scale * scale], i * 3);
                    forces.set([s.dx, s.dy, 0], i * 3);
                    dyes.set([s.dye, s.dye * s.hue, 0], i * 3);
                    if (s.dx || s.dy) anyForce = true;
                    if (s.dye) anyDye = true;
                });
                if (anyForce) splatInto(velocity, batch.length, points, forces);
                if (anyDye) splatInto(dye, batch.length, points, dyes);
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
            waves.fill(0);
            primitives.forEach((p, i) => {
                const kind = PRIMITIVE_KINDS[p.kind];
                heads.set([kind, p.amplitude, 0, 0], i * 4);
                if (p.kind === 'gauss') shapes.set([p.x, p.y, p.size, 0], i * 4);
                else if (p.kind === 'mode') shapes.set([p.m, p.n, 0, 0], i * 4);
                else if (p.kind === 'ring') {
                    shapes.set([p.x, p.y, p.radius, p.width], i * 4);
                    waves.set(p.waves, i * 4);
                } else shapes.set([p.e, p.vertical ? 1 : 0, 0, 0], i * 4);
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
            gl.uniform4fv(forceProgram.uniforms.waves, waves);
            gpu.blit(velocity.write);
            velocity.swap();
        }

        // The Turbulence forcing pass, in place on the velocity like drive().
        function stir (field, dt) {
            const modes = field.modes;
            if (!modes || !modes.length || !(dt > 0)) return;
            const count = Math.min(modes.length, maxModes);
            modeValues.fill(0);
            for (let i = 0; i < count; i++)
                modeValues.set([modes[i].kx, modes[i].ky, modes[i].ar, modes[i].ai], i * 4);
            const shorter = Math.min(velocity.width, velocity.height);
            turbulenceForceProgram.bind();
            gl.uniform1i(turbulenceForceProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform2f(turbulenceForceProgram.uniforms.dims, velocity.width / shorter, velocity.height / shorter);
            gl.uniform1f(turbulenceForceProgram.uniforms.margin, Math.max(0.005, field.margin));
            gl.uniform1f(turbulenceForceProgram.uniforms.dt, dt);
            gl.uniform1i(turbulenceForceProgram.uniforms.count, count);
            gl.uniform4fv(turbulenceForceProgram.uniforms.modes, modeValues);
            gpu.blit(velocity.write);
            velocity.swap();
        }

        function diffuse (dt) {
            if (!(dt > 0)) return;
            const substeps = Math.max(1, Math.ceil(TURBULENCE.VISCOSITY * dt / 0.2));
            viscosityProgram.bind();
            gl.uniform2f(viscosityProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1f(viscosityProgram.uniforms.k, TURBULENCE.VISCOSITY * dt / substeps);
            for (let i = 0; i < substeps; i++) {
                gl.uniform1i(viscosityProgram.uniforms.uVelocity, velocity.read.attach(0));
                gpu.blit(velocity.write);
                velocity.swap();
            }
        }

        // One semi-Lagrangian pass of `source` (sized like `like`) through
        // the current velocity into `out`.
        function advectInto (out, source, like, dt, dissipation) {
            advectionProgram.bind();
            gl.uniform2f(advectionProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            if (!ext.supportLinearFiltering)
                gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, like.texelSizeX, like.texelSizeY);
            gl.uniform1i(advectionProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform1i(advectionProgram.uniforms.uSource, source.attach(1));
            gl.uniform1f(advectionProgram.uniforms.dt, dt);
            gl.uniform1f(advectionProgram.uniforms.dissipation, dissipation);
            gpu.blit(out);
        }

        // MacCormack self-advection of the velocity: a forward and a backward
        // semi-Lagrangian pass, then the clamped correction. The velocity
        // read stays unchanged until the final swap.
        function advectVelocityMacCormack (dt) {
            const forward = scratchLike('forward', velocity, ext.formatRG);
            const back = scratchLike('back', velocity, ext.formatRG);
            advectInto(forward, velocity.read, velocity, dt, 0);
            advectInto(back, forward, velocity, -dt, 0);
            macCormackProgram.bind();
            gl.uniform2f(macCormackProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform2f(macCormackProgram.uniforms.sourceTexelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1f(macCormackProgram.uniforms.dt, dt);
            gl.uniform1f(macCormackProgram.uniforms.dissipation, TURBULENCE.VELOCITY_DISSIPATION);
            gl.uniform1i(macCormackProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform1i(macCormackProgram.uniforms.uSource, velocity.read.attach(1));
            gl.uniform1i(macCormackProgram.uniforms.uForward, forward.attach(2));
            gl.uniform1i(macCormackProgram.uniforms.uBack, back.attach(3));
            gpu.blit(velocity.write);
            velocity.swap();
        }

        // Projection: divergence, a warm-started Jacobi pressure solve, and
        // gradient subtraction.
        function project (warmStart, iterations) {
            divergenceProgram.bind();
            gl.uniform2f(divergenceProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(divergenceProgram.uniforms.uVelocity, velocity.read.attach(0));
            gpu.blit(divergence);

            clearProgram.bind();
            gl.uniform1i(clearProgram.uniforms.uTexture, pressure.read.attach(0));
            gl.uniform1f(clearProgram.uniforms.value, warmStart);
            gpu.blit(pressure.write);
            pressure.swap();

            pressureProgram.bind();
            gl.uniform2f(pressureProgram.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1i(pressureProgram.uniforms.uDivergence, divergence.attach(0));
            for (let i = 0; i < iterations; i++) {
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
        }

        // The forced-dissipative step: the same operator splitting as the
        // Driving Field step (forces, viscosity, projection, advection), with
        // no vorticity confinement. Nothing reads the curl field in this
        // regime, so it is not computed.
        function turbulentStep (dt, field) {
            // One presentation can span many fixed steps. Never expire an
            // unseen flash, even when the host presents just once a second.
            if (flashes.length) {
                flashes = flashes.filter(f => {
                    f.age += dt;
                    return f.firstDraw === null || f.age < FLASH_DURATION;
                });
            }
            gl.disable(gl.BLEND);
            stir(field, dt);
            diffuse(dt);
            project(TURBULENCE.PRESSURE, Math.round(pressureIterations * TURBULENCE.PRESSURE_SCALE));
            advectVelocityMacCormack(dt);
            advectInto(dye.write, dye.read, dye, dt, dyeDissipation(dt));
            dye.swap();
        }

        function step (dt, field) {
            if (field && field.regime === 'turbulence') {
                turbulentStep(dt, field);
                return;
            }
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
            if (!ext.supportLinearFiltering)
                gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, velocity.texelSizeX, velocity.texelSizeY);
            const velocityId = velocity.read.attach(0);
            gl.uniform1i(advectionProgram.uniforms.uVelocity, velocityId);
            gl.uniform1i(advectionProgram.uniforms.uSource, velocityId);
            gl.uniform1f(advectionProgram.uniforms.dt, dt);
            gl.uniform1f(advectionProgram.uniforms.dissipation, CONFIG.VELOCITY_DISSIPATION);
            gpu.blit(velocity.write);
            velocity.swap();

            if (!ext.supportLinearFiltering)
                gl.uniform2f(advectionProgram.uniforms.dyeTexelSize, dye.texelSizeX, dye.texelSizeY);
            gl.uniform1i(advectionProgram.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform1i(advectionProgram.uniforms.uSource, dye.read.attach(1));
            gl.uniform1f(advectionProgram.uniforms.dissipation, dyeDissipation(dt));
            gpu.blit(dye.write);
            dye.swap();
        }

        // Read-only views of the current fields; take them afresh each frame,
        // because the solver swaps its buffers as it steps.
        const fields = {
            get velocity () { return velocity.read.view; },
            get curl () { return curl.view; },
            get dye () { return dye.read.view; },
            get dithering () { return dithering; },
        };

        function dispose () {
            [dye, velocity, divergence, curl, pressure].forEach(target => target && target.dispose());
            Object.keys(scratch).forEach(name => scratch[name].dispose());
            scratch = {};
            if (brush) brush.dispose();
            dithering.dispose();
            programs.forEach(p => p.dispose());
        }

        function setQuality (next) {
            if (!next || typeof next !== 'object') return false;
            const sim = budgetOr(next.simResolution, simResolution);
            const dye = budgetOr(next.dyeResolution, dyeResolution);
            const pressure = budgetOr(next.pressureIterations, pressureIterations);
            if (sim === simResolution && dye === dyeResolution && pressure === pressureIterations)
                return false;
            simResolution = sim;
            dyeResolution = dye;
            pressureIterations = pressure;
            resize();
            return true;
        }

        resize();
        return { resize, setQuality, clear, splat, discharge, flash, step, fields, dispose };
    }

    FluidFlow.solver = { create, CONFIG };
})(window);

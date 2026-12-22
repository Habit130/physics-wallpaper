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

// Shared open-dye GPU Navier-Stokes fluid solver (SilkEngine.solver).
//
// Supports both the calm damped regime (analytic Driving Field + vorticity
// confinement, used by Fluid Flow) and the forced-dissipative turbulent regime
// (Fourier forcing + explicit viscosity + MacCormack advection, compiled
// lazily on first turbulent step so calm wallpapers never compile turbulent
// shaders). Optional Lightning discharges plug in via `SilkEngine.lightning`
// when `lightning.js` is loaded alongside the solver.
//
// The dye field is palette-free: red holds dye density and green holds density
// times the gradient coordinate (hue), so advection and dissipation, being
// linear, keep hue = green / red meaningful wherever dyes mix.
//
// Interface (SilkEngine.solver.create(gpu, quality)):
//   resize()          fit the fields to the canvas, keeping the fluid
//   setQuality(q)     adopt new Power Mode budgets live; true if sizes changed
//   clear()           empty every field
//   splat(splats)     { x, y, dx, dy, dye, hue, sigma }; the controller's
//                     pointer sigma relies on this pass's shape, so change both
//   step(dt, field)   advance under the controller's force descriptor
//   discharge(list)   stamp Lightning paths once into velocity and dye
//   flash(tint)       composite their fading light, on the dye and by itself
//   fields            read-only views for renderers
//   dispose()

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine = root.SilkEngine || {};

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
    const TURBULENCE = {
        VELOCITY_DISSIPATION: 0.12,
        VISCOSITY: 1.5,          // texels^2 / s
        PRESSURE: 1.0,
        PRESSURE_SCALE: 1.5,
    };
    // Half-float dye stops decaying once a step's relative decay falls below
    // half an ULP (2^-11): values would round back to themselves and freeze
    // into bands. Dissipation therefore never drops below this floor, nor
    // below a small multiple of HALF_ULP / dt.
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

        const uniformVectors = gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) || 16;
        const maxPrimitives = Math.max(1, Math.min(MAX_PRIMITIVES, Math.floor((uniformVectors - 8) / 3)));
        const maxModes = Math.max(1, Math.min(MAX_MODES, uniformVectors - 8));

        let forceProgram = null;
        let heads = null;
        let shapes = null;
        let waves = null;

        let turbulencePrograms = null;
        let modeValues = null;

        const programs = [clearProgram, splatProgram, advectionProgram, divergenceProgram,
            curlProgram, vorticityProgram, pressureProgram, gradientSubtractProgram];

        function ensureCalmForce () {
            if (forceProgram) return;
            forceProgram = gpu.program(vertex, fragment(`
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
            programs.push(forceProgram);
            heads = new Float32Array(maxPrimitives * 4);
            shapes = new Float32Array(maxPrimitives * 4);
            waves = new Float32Array(maxPrimitives * 4);
        }

        function ensureTurbulence () {
            if (turbulencePrograms) return turbulencePrograms;
            const force = gpu.program(vertex, fragment(`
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
            const viscosity = gpu.program(vertex, fragment(`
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
            const macCormack = gpu.program(vertex, fragment(`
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
            programs.push(force, viscosity, macCormack);
            modeValues = new Float32Array(maxModes * 4);
            turbulencePrograms = { force, viscosity, macCormack };
            return turbulencePrograms;
        }

        const dithering = gpu.createTextureAsync('LDR_LLL1_0.png');
        const lightningFactory = SilkEngine.lightning || (root.FluidFlow && root.FluidFlow.lightning);
        const lightning = lightningFactory ? lightningFactory.create(gpu) : null;

        let dye;
        let velocity;
        let divergence;
        let curl;
        let pressure;
        let scratch = {};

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

        function discharge (strikes) {
            if (lightning) lightning.discharge(strikes, velocity.read, dye.read);
        }

        function flash (tint) {
            if (lightning) lightning.flash(tint, dye.read);
        }

        function clear () {
            if (lightning) lightning.clear();
            gl.disable(gl.BLEND);
            [dye, velocity, pressure].forEach(clearField);
        }

        function splatInto (target, count, pts, values) {
            gl.uniform1i(splatProgram.uniforms.uTarget, target.read.attach(0));
            gl.uniform1i(splatProgram.uniforms.count, count);
            gl.uniform3fv(splatProgram.uniforms.points, pts);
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

        function drive (field, dt) {
            if (!field || !field.primitives || !field.primitives.length || !(dt > 0)) return;
            ensureCalmForce();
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

        function stir (field, dt) {
            const modes = field.modes;
            if (!modes || !modes.length || !(dt > 0)) return;
            const { force } = ensureTurbulence();
            const count = Math.min(modes.length, maxModes);
            modeValues.fill(0);
            for (let i = 0; i < count; i++)
                modeValues.set([modes[i].kx, modes[i].ky, modes[i].ar, modes[i].ai], i * 4);
            const shorter = Math.min(velocity.width, velocity.height);
            force.bind();
            gl.uniform1i(force.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform2f(force.uniforms.dims, velocity.width / shorter, velocity.height / shorter);
            gl.uniform1f(force.uniforms.margin, Math.max(0.005, field.margin));
            gl.uniform1f(force.uniforms.dt, dt);
            gl.uniform1i(force.uniforms.count, count);
            gl.uniform4fv(force.uniforms.modes, modeValues);
            gpu.blit(velocity.write);
            velocity.swap();
        }

        function diffuse (dt) {
            if (!(dt > 0)) return;
            const { viscosity } = ensureTurbulence();
            const substeps = Math.max(1, Math.ceil(TURBULENCE.VISCOSITY * dt / 0.2));
            viscosity.bind();
            gl.uniform2f(viscosity.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1f(viscosity.uniforms.k, TURBULENCE.VISCOSITY * dt / substeps);
            for (let i = 0; i < substeps; i++) {
                gl.uniform1i(viscosity.uniforms.uVelocity, velocity.read.attach(0));
                gpu.blit(velocity.write);
                velocity.swap();
            }
        }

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

        function advectVelocityMacCormack (dt) {
            const { macCormack } = ensureTurbulence();
            const forward = scratchLike('forward', velocity, ext.formatRG);
            const back = scratchLike('back', velocity, ext.formatRG);
            advectInto(forward, velocity.read, velocity, dt, 0);
            advectInto(back, forward, velocity, -dt, 0);
            macCormack.bind();
            gl.uniform2f(macCormack.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform2f(macCormack.uniforms.sourceTexelSize, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1f(macCormack.uniforms.dt, dt);
            gl.uniform1f(macCormack.uniforms.dissipation, TURBULENCE.VELOCITY_DISSIPATION);
            gl.uniform1i(macCormack.uniforms.uVelocity, velocity.read.attach(0));
            gl.uniform1i(macCormack.uniforms.uSource, velocity.read.attach(1));
            gl.uniform1i(macCormack.uniforms.uForward, forward.attach(2));
            gl.uniform1i(macCormack.uniforms.uBack, back.attach(3));
            gpu.blit(velocity.write);
            velocity.swap();
        }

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

        function turbulentStep (dt, field) {
            if (lightning) lightning.advance(dt);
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

            project(CONFIG.PRESSURE, pressureIterations);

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
            if (lightning) lightning.dispose();
            dithering.dispose();
            programs.forEach(p => p.dispose());
        }

        function setQuality (next) {
            if (!next || typeof next !== 'object') return false;
            const sim = budgetOr(next.simResolution, simResolution);
            const dyeRes = budgetOr(next.dyeResolution, dyeResolution);
            const pressureRes = budgetOr(next.pressureIterations, pressureIterations);
            if (sim === simResolution && dyeRes === dyeResolution && pressureRes === pressureIterations)
                return false;
            simResolution = sim;
            dyeResolution = dyeRes;
            pressureIterations = pressureRes;
            resize();
            return true;
        }

        resize();
        return { resize, setQuality, clear, splat, discharge, flash, step, fields, dispose };
    }

    const exported = { create, CONFIG };
    SilkEngine.solver = exported;
    if (root.FluidFlow) root.FluidFlow.solver = exported;
})(typeof window !== 'undefined' ? window : globalThis);

// Fluid Drift: the marbling medium, two conserved immiscible pigments on the GPU.
//
// One RGBA texture holds the phase field: red = cA (rose), green = cB (the
// second pigment), each 0..1, with dark water 1 - cA - cB. Every step:
//
//   1. Advection: a semi-Lagrangian RK2 back-trace through the solver's
//      velocity. Both pigments ride the same velocity, so neither can outrun
//      and dissolve the other.
//   2. Relaxation in n substeps (n = ceil(max(gA, gB) dt / 0.09), h = dt / n,
//      so every substep stays explicitly stable), per pigment s in texel units:
//        c += g_s h (W2 lap c - 2 c (1 - c) (1 - 2 c))        phase separation
//           - (gA + gB) / 2 h chi c c_other                    immiscibility
//           + h growth_s shape_s                               mass regulation
//           - 3 h wall c                                       calm walls
//           + h drop_s (1 - cA - cB)                           re-seed drops
//      with zero-flux walls in the Laplacian (clamp-to-edge sampling), then
//      each pigment clamped to 0..1 and both scaled down if cA + cB > 1.
//      shape = 4 c (1 - c), times `thin` while growing: regrowth favours thin
//      ribbons over wide calm pools, so colour does not drain to the walls.
//   3. Reading: every readSeconds (the active Power Mode's mass-readback
//      interval) the field is box-averaged into a small RGBA8 target and read
//      back (asynchronously through a pixel buffer and a fence on WebGL 2)
//      as the mean cA and cB the controller regulates.
//
// The phase field's storage follows the active Power Mode: RGBA32F where the
// profile prefers float and the GPU can render to it, else RGBA16F (values
// live in 0..1, so half floats are adequate). Every pass samples it with
// NEAREST filtering and manual bilinear interpolation. Its grid follows the
// display and the profile: the shorter side is phaseScale x the canvas's
// shorter side in device pixels, clamped to phaseMin..phaseMax texels.
//
// Interface (FluidDrift.medium.create(gpu, quality)):
//   quality              optional Power Mode budgets { phaseScale, phaseMin,
//                        phaseMax, preferFloatPhase, readSeconds }; CONFIG
//                        (the High budgets) supplies anything missing/invalid
//   resize()             fit the grid to the canvas, keeping the picture
//   setQuality(q)        adopt new budgets live: any in-flight readback is
//                        cancelled first, then the phase field is reallocated
//                        and copied across when its grid or format changes;
//                        true if any budget changed
//   reset(layout, targets)          lay both pigments out afresh from the
//                                   controller's layout and targets
//   step(dt, velocity, medium)      advance by dt seconds through the solver's
//                                   velocity view, with the controller's medium
//                                   descriptor (see controller.js)
//   reading() -> [a, b] or null     a finished coverage reading, once
//   phase                           read-only view of the phase field
//   dispose()

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift = root.FluidDrift || {};

    // The High Power Mode budgets (the pre-Stage-3 behaviour); create() and
    // setQuality fall back to the current values for anything invalid.
    const CONFIG = { phaseScale: 0.55, phaseMin: 448, phaseMax: 960, preferFloatPhase: true, readSeconds: 0.2 };
    const PHASE = {
        WIDTH2: 1.3,             // interface width squared, texels^2
        CHI: 2.5,                // immiscibility
        MAX_RATE_STEP: 0.09,     // largest g h per substep
        WALL: 3,                 // wall repulsion rate, 1/s
        WALL_BAND: 0.06,         // its reach, shorter-axis units
        THIN_REACH: 6,           // texels to the ribbon-width taps
    };
    const LAYOUT = { scale: 3.6, fill: 1.6, fadeFrom: 0.01, fadeTo: 0.06 };
    const READ = { short: 80 };
    const MAX_DROPS = 4;

    function budgetOr (value, fallback) {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number : fallback;
    }

    function create (gpu, quality) {
        const budgets = quality || {};
        let phaseScale = budgetOr(budgets.phaseScale, CONFIG.phaseScale);
        let phaseMin = Math.round(budgetOr(budgets.phaseMin, CONFIG.phaseMin));
        let phaseMax = Math.max(phaseMin, Math.round(budgetOr(budgets.phaseMax, CONFIG.phaseMax)));
        let preferFloatPhase = typeof budgets.preferFloatPhase === 'boolean'
            ? budgets.preferFloatPhase : CONFIG.preferFloatPhase;
        let readSeconds = budgetOr(budgets.readSeconds, CONFIG.readSeconds);
        const gl = gpu.gl;
        const ext = gpu.ext;
        const vertex = gpu.baseVertexShader;
        const fragment = (source, keywords) => gpu.compileShader(gl.FRAGMENT_SHADER, source, keywords);

        // Manual bilinear interpolation of a NEAREST texture, clamped to its
        // texel centres so nothing outside the grid is ever read.
        const BILERP = `
            vec4 bilerp (sampler2D sam, vec2 uv, vec2 tsize) {
                vec2 st = clamp(uv / tsize - 0.5, vec2(0.0), 1.0 / tsize - 1.0);
                vec2 iuv = floor(st);
                vec2 fuv = fract(st);
                vec4 a = texture2D(sam, (iuv + vec2(0.5, 0.5)) * tsize);
                vec4 b = texture2D(sam, (iuv + vec2(1.5, 0.5)) * tsize);
                vec4 c = texture2D(sam, (iuv + vec2(0.5, 1.5)) * tsize);
                vec4 d = texture2D(sam, (iuv + vec2(1.5, 1.5)) * tsize);
                return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
            }
        `;

        // Value-noise fbm per pigment: A where its noise clears 1 - 1.6 tA,
        // B likewise where A is not, both faded out near the walls.
        const layoutProgram = gpu.program(vertex, fragment(`
            precision highp float;

            varying vec2 vUv;
            uniform vec2 dims;
            uniform vec2 offsetA;
            uniform vec2 offsetB;
            uniform vec2 thresholds;

            float hash (vec2 p) {
                vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                p3 += dot(p3, p3.yzx + 33.33);
                return fract((p3.x + p3.y) * p3.z);
            }

            float noise (vec2 p) {
                vec2 i = floor(p);
                vec2 f = fract(p);
                vec2 u = f * f * (3.0 - 2.0 * f);
                return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                           mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
            }

            float fbm (vec2 p) {
                float sum = 0.0;
                float amplitude = 0.5;
                for (int i = 0; i < 4; i++) {
                    sum += amplitude * noise(p);
                    p = p * 2.03 + vec2(17.1, 9.7);
                    amplitude *= 0.5;
                }
                return sum / 0.9375;
            }

            void main () {
                vec2 p = vUv * dims * ${LAYOUT.scale.toFixed(2)};
                float a = step(thresholds.x, fbm(p + offsetA));
                float b = step(thresholds.y, fbm(p + offsetB)) * (1.0 - a);
                vec2 wall = min(vUv, 1.0 - vUv) * dims;
                float keep = smoothstep(${LAYOUT.fadeFrom.toFixed(2)}, ${LAYOUT.fadeTo.toFixed(2)}, min(wall.x, wall.y));
                gl_FragColor = vec4(a * keep, b * keep, 0.0, 1.0);
            }
        `));

        const advectProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uVelocity;
            uniform sampler2D uPhase;
            uniform vec2 velocityTexel;
            uniform vec2 phaseTexel;
            uniform float dt;

            ${BILERP}

            vec2 velocityAt (vec2 uv) {
            #ifdef MANUAL_FILTERING
                return bilerp(uVelocity, uv, velocityTexel).xy;
            #else
                return texture2D(uVelocity, uv).xy;
            #endif
            }

            void main () {
                // Velocity is in velocity-grid texels per second.
                vec2 mid = vUv - 0.5 * dt * velocityAt(vUv) * velocityTexel;
                vec2 from = vUv - dt * velocityAt(mid) * velocityTexel;
                gl_FragColor = vec4(bilerp(uPhase, from, phaseTexel).xy, 0.0, 1.0);
            }
        `, ext.supportLinearFiltering ? null : ['MANUAL_FILTERING']));

        const relaxProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uPhase;
            uniform vec2 phaseTexel;
            uniform vec2 dims;
            uniform float h;
            uniform vec2 cohesion;
            uniform vec2 growth;
            uniform int dropCount;
            uniform vec4 drops[${MAX_DROPS}];      // x, y, radius, rate
            uniform float dropPigment[${MAX_DROPS}];

            vec2 at (vec2 uv) {
                return texture2D(uPhase, uv).xy;
            }

            void main () {
                vec2 c = at(vUv);
                vec2 dx = vec2(phaseTexel.x, 0.0);
                vec2 dy = vec2(0.0, phaseTexel.y);
                // Clamp-to-edge sampling repeats the edge texel past a wall:
                // zero flux through it.
                vec2 lap = at(vUv + dx) + at(vUv - dx) + at(vUv + dy) + at(vUv - dy) - 4.0 * c;
                vec2 reach = ${PHASE.THIN_REACH.toFixed(1)} * phaseTexel;
                vec2 wide = 0.25 * (at(vUv + vec2(reach.x, 0.0)) + at(vUv - vec2(reach.x, 0.0)) +
                                    at(vUv + vec2(0.0, reach.y)) + at(vUv - vec2(0.0, reach.y)));

                vec2 well = 2.0 * c * (1.0 - c) * (1.0 - 2.0 * c);
                vec2 change = cohesion * h * (${PHASE.WIDTH2.toFixed(2)} * lap - well);
                change -= 0.5 * (cohesion.x + cohesion.y) * h * ${PHASE.CHI.toFixed(2)} * c * c.yx;

                vec2 thin = 0.3 + 1.6 * clamp(1.0 - wide, 0.0, 1.0);
                vec2 shape = 4.0 * c * (1.0 - c);
                shape *= vec2(growth.x >= 0.0 ? thin.x : 1.0, growth.y >= 0.0 ? thin.y : 1.0);
                change += h * growth * shape;

                vec2 side = min(vUv, 1.0 - vUv) * dims;
                float wall = 1.0 - smoothstep(0.0, ${PHASE.WALL_BAND.toFixed(2)}, min(side.x, side.y));
                change -= ${PHASE.WALL.toFixed(1)} * h * wall * c;

                vec2 pour = vec2(0.0);
                for (int i = 0; i < ${MAX_DROPS}; i++) {
                    if (i >= dropCount) break;
                    vec4 d = drops[i];
                    vec2 off = (vUv - d.xy) * dims;
                    float amount = d.w * exp(-dot(off, off) / (d.z * d.z));
                    pour += dropPigment[i] < 0.5 ? vec2(amount, 0.0) : vec2(0.0, amount);
                }
                change += h * pour * max(1.0 - c.x - c.y, 0.0);

                c = clamp(c + change, 0.0, 1.0);
                float total = c.x + c.y;
                if (total > 1.0) c /= total;
                gl_FragColor = vec4(c, 0.0, 1.0);
            }
        `));

        // Box-averages the phase field into the small read-back target.
        const reduceProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uPhase;
            uniform vec2 cell;

            void main () {
                vec2 sum = vec2(0.0);
                for (int j = 0; j < 4; j++)
                    for (int i = 0; i < 4; i++)
                        sum += texture2D(uPhase, vUv + cell * (vec2(float(i), float(j)) - 1.5) / 4.0).xy;
                gl_FragColor = vec4(sum / 16.0, 0.0, 1.0);
            }
        `));

        const programs = [layoutProgram, advectProgram, relaxProgram, reduceProgram];

        let phase = null;        // double framebuffer
        let target = null;       // read-back framebuffer
        let dims = [1, 1];       // grid size in shorter-axis units
        let sinceRead = 0;
        let pendingRead = null;  // WebGL 2: { buffer, sync, width, height }
        let finished = null;     // a reading not yet collected
        let bytes = null;

        // The phase storage for the active profile: RGBA32F when the profile
        // prefers float and the GPU passed the probe, else RGBA16F.
        function phaseFormat () {
            return preferFloatPhase && ext.formatPhaseFloat ? ext.formatPhaseFloat : ext.formatPhaseHalf;
        }

        function gridSize () {
            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            const shortPx = Math.min(width, height);
            const short = Math.min(phaseMax, Math.max(phaseMin, Math.round(phaseScale * shortPx)));
            const long = Math.max(short, Math.round(short * Math.max(width, height) / shortPx));
            return width >= height ? [long, short] : [short, long];
        }

        function resize () {
            const [w, h] = gridSize();
            const format = phaseFormat();
            const short = Math.min(w, h);
            const tw = Math.max(1, Math.round(READ.short * w / short));
            const th = Math.max(1, Math.round(READ.short * h / short));
            // A readback in flight describes the old grid/target: cancel it
            // before anything is reallocated or disposed.
            if (!target || target.width !== tw || target.height !== th) dropRead();
            gl.disable(gl.BLEND);
            if (phase == null)
                phase = gpu.createDoubleFBO(w, h, format, gl.NEAREST);
            else
                phase = gpu.resizeDoubleFBO(phase, w, h, format, gl.NEAREST);
            dims = [w / short, h / short];

            if (!target || target.width !== tw || target.height !== th) {
                if (target) target.dispose();
                target = gpu.createFBO(tw, th, ext.formatBytes, gl.NEAREST);
                bytes = new Uint8Array(tw * th * 4);
            }
        }

        function dropRead () {
            if (pendingRead) {
                gl.deleteSync(pendingRead.sync);
                gl.deleteBuffer(pendingRead.buffer);
                pendingRead = null;
            }
            finished = null;
        }

        function reset (layout, targets) {
            gl.disable(gl.BLEND);
            layoutProgram.bind();
            gl.uniform2f(layoutProgram.uniforms.dims, dims[0], dims[1]);
            gl.uniform2f(layoutProgram.uniforms.offsetA, layout.offsets[0][0], layout.offsets[0][1]);
            gl.uniform2f(layoutProgram.uniforms.offsetB, layout.offsets[1][0], layout.offsets[1][1]);
            gl.uniform2f(layoutProgram.uniforms.thresholds,
                1 - LAYOUT.fill * targets[0], 1 - LAYOUT.fill * targets[1]);
            gpu.blit(phase.write);
            phase.swap();
            // A reading in flight describes the old layout.
            dropRead();
            sinceRead = 0;
        }

        const dropVectors = new Float32Array(MAX_DROPS * 4);
        const dropPigments = new Float32Array(MAX_DROPS);

        function step (dt, velocity, medium) {
            if (!(dt > 0)) return;
            gl.disable(gl.BLEND);

            advectProgram.bind();
            gl.uniform1i(advectProgram.uniforms.uVelocity, velocity.attach(0));
            gl.uniform1i(advectProgram.uniforms.uPhase, phase.read.attach(1));
            gl.uniform2f(advectProgram.uniforms.velocityTexel, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform2f(advectProgram.uniforms.phaseTexel, phase.texelSizeX, phase.texelSizeY);
            gl.uniform1f(advectProgram.uniforms.dt, dt);
            gpu.blit(phase.write);
            phase.swap();

            const [gA, gB] = medium.cohesion;
            const substeps = Math.max(1, Math.ceil(Math.max(gA, gB) * dt / PHASE.MAX_RATE_STEP));
            const drops = medium.drops.slice(0, MAX_DROPS);
            dropVectors.fill(0);
            dropPigments.fill(0);
            drops.forEach((drop, i) => {
                dropVectors.set([drop.x, drop.y, drop.radius, drop.rate], i * 4);
                dropPigments[i] = drop.pigment;
            });
            relaxProgram.bind();
            gl.uniform2f(relaxProgram.uniforms.phaseTexel, phase.texelSizeX, phase.texelSizeY);
            gl.uniform2f(relaxProgram.uniforms.dims, dims[0], dims[1]);
            gl.uniform1f(relaxProgram.uniforms.h, dt / substeps);
            gl.uniform2f(relaxProgram.uniforms.cohesion, gA, gB);
            gl.uniform2f(relaxProgram.uniforms.growth, medium.growth[0], medium.growth[1]);
            gl.uniform1i(relaxProgram.uniforms.dropCount, drops.length);
            gl.uniform4fv(relaxProgram.uniforms.drops, dropVectors);
            gl.uniform1fv(relaxProgram.uniforms.dropPigment, dropPigments);
            for (let i = 0; i < substeps; i++) {
                gl.uniform1i(relaxProgram.uniforms.uPhase, phase.read.attach(0));
                gpu.blit(phase.write);
                phase.swap();
            }

            sinceRead += dt;
            collect();
            if (sinceRead >= readSeconds && !pendingRead) {
                sinceRead = 0;
                startRead();
            }
        }

        function startRead () {
            reduceProgram.bind();
            gl.uniform1i(reduceProgram.uniforms.uPhase, phase.read.attach(0));
            gl.uniform2f(reduceProgram.uniforms.cell, 1 / target.width, 1 / target.height);
            gpu.blit(target);
            if (!gpu.isWebGL2) {
                gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
                finished = average(bytes);
                return;
            }
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
            gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes.byteLength, gl.STREAM_READ);
            gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
            gl.flush();
            pendingRead = { buffer, sync };
        }

        // Collects a WebGL 2 reading once its fence has passed, without waiting.
        function collect () {
            if (!pendingRead) return;
            if (gl.getSyncParameter(pendingRead.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return;
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pendingRead.buffer);
            gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
            gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            gl.deleteSync(pendingRead.sync);
            gl.deleteBuffer(pendingRead.buffer);
            pendingRead = null;
            finished = average(bytes);
        }

        function average (data) {
            let a = 0;
            let b = 0;
            for (let i = 0; i < data.length; i += 4) {
                a += data[i];
                b += data[i + 1];
            }
            const n = data.length / 4;
            return [a / n / 255, b / n / 255];
        }

        function reading () {
            const result = finished;
            finished = null;
            return result;
        }

        // Adopts new Power Mode budgets live. An in-flight PBO/fence readback
        // is cancelled before any reallocation, and resize copies the phase
        // picture into the new grid/format pair, freeing the replaced pair.
        function setQuality (next) {
            if (!next || typeof next !== 'object') return false;
            const scale = budgetOr(next.phaseScale, phaseScale);
            const min = Math.round(budgetOr(next.phaseMin, phaseMin));
            const max = Math.max(min, Math.round(budgetOr(next.phaseMax, phaseMax)));
            const preferFloat = typeof next.preferFloatPhase === 'boolean'
                ? next.preferFloatPhase : preferFloatPhase;
            const seconds = budgetOr(next.readSeconds, readSeconds);
            if (scale === phaseScale && min === phaseMin && max === phaseMax &&
                    preferFloat === preferFloatPhase && seconds === readSeconds)
                return false;
            phaseScale = scale;
            phaseMin = min;
            phaseMax = max;
            preferFloatPhase = preferFloat;
            readSeconds = seconds;
            dropRead();
            resize();
            return true;
        }

        function dispose () {
            dropRead();
            if (phase) phase.dispose();
            if (target) target.dispose();
            programs.forEach(p => p.dispose());
        }

        resize();
        return {
            resize,
            setQuality,
            reset,
            step,
            reading,
            get phase () { return phase.read.view; },
            dispose,
        };
    }

    FluidDrift.medium = { create, CONFIG };
})(window);

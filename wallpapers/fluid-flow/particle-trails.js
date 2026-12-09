// Fluid Flow: the Flow-Field Particle Trails renderer (visual_mode
// "particle-trails").
//
// Fine luminous particles ride the live velocity field. Their positions live
// on the GPU in a float state texture (x, y, age, lifespan) that a fragment
// pass advects each frame with a midpoint step. Each particle then draws a
// one-pixel line over the distance it just travelled into a half-float trail
// buffer that fades with a fixed time constant, so every particle leaves a
// medium-length streamline whose length does not depend on the frame rate.
//
// Particles are lit by the local flow speed, so still water stays dark (Blank
// Start before its first stroke, or Flow Vitality 0 once the flow settles),
// and fade in and out over their lifespan, respawning at random places so
// they never clump. The palette tints the trails: the gradient stop picked by
// the dye's hue coordinate, mixed with the palette's glow tint.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow = root.FluidFlow || {};

    const LOOK = {
        PIXELS_PER_PARTICLE: 150, // particle density on the canvas
        MIN_SIDE: 128,           // the state texture is SIDE x SIDE particles
        MAX_SIDE: 512,
        LIFE_MIN: 4.0,           // seconds a particle lives
        LIFE_MAX: 9.0,
        TRAIL_SECONDS: 0.55,     // time constant of the trail fade
        SPEED_LOW: 1.5,          // flow speed (sim texels/s) where particles start to show
        SPEED_HIGH: 16.0,        // and where they reach full brightness
        GAIN: 0.22,              // light one segment adds
        EXPOSURE: 1.5,           // trail light to display brightness
        TINT_GLOW: 0.5,          // share of the palette glow tint in the trail colour
        DYE_UNDERLAY: 0.07,      // faint dye glow behind the trails
    };

    function create (gpu) {
        const gl = gpu.gl;
        const ext = gpu.ext;
        const vertex = gpu.baseVertexShader;
        const fragment = source => gpu.compileShader(gl.FRAGMENT_SHADER, source);

        const HASH = `
            float hash (vec2 p) {
                vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                p3 += dot(p3, p3.yzx + 33.33);
                return fract((p3.x + p3.y) * p3.z);
            }
        `;

        // Writes (x, y, age, lifespan): a fresh particle where one has run out
        // of life or left the canvas, else the old one moved along the flow.
        const advanceProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uState;
            uniform sampler2D uVelocity;
            uniform vec2 velocityTexel;
            uniform float dt;
            uniform float seed;
            uniform float scatter;    // 1 on the first pass: ages start spread out
            uniform vec2 life;

            ${HASH}

            vec4 spawn () {
                vec2 key = vUv * 431.0 + seed;
                vec2 position = mix(vec2(0.005), vec2(0.995), vec2(hash(key), hash(key + 17.31)));
                float span = mix(life.x, life.y, hash(key + 41.7));
                return vec4(position, scatter * span * hash(key + 63.1), span);
            }

            void main () {
                vec4 p = texture2D(uState, vUv);
                if (scatter > 0.5) {
                    gl_FragColor = spawn();
                    return;
                }
                vec2 v1 = texture2D(uVelocity, p.xy).xy * velocityTexel;
                vec2 v2 = texture2D(uVelocity, p.xy + 0.5 * dt * v1).xy * velocityTexel;
                vec2 position = p.xy + dt * v2;
                float age = p.z + dt;
                bool outside = any(lessThan(position, vec2(0.002))) || any(greaterThan(position, vec2(0.998)));
                gl_FragColor = (age > p.w || outside) ? spawn() : vec4(position, age, p.w);
            }
        `));

        // Two vertices per particle: aPosition is its texel in the state
        // texture, with 2 added to x for the head end of its segment.
        const segmentVertex = gpu.compileShader(gl.VERTEX_SHADER, `
            precision highp float;
            precision highp sampler2D;

            attribute vec2 aPosition;
            uniform sampler2D uState;
            uniform sampler2D uVelocity;
            uniform sampler2D uDye;
            uniform vec2 velocityTexel;
            uniform float span;       // seconds of travel one segment covers
            uniform vec2 speedGate;
            varying float vLight;
            varying float vHue;

            void main () {
                float head = step(1.5, aPosition.x);
                vec4 p = texture2D(uState, vec2(aPosition.x - 2.0 * head, aPosition.y));
                vec2 raw = texture2D(uVelocity, p.xy).xy;
                vec2 position = p.xy - raw * velocityTexel * span * (1.0 - head);
                float fade = smoothstep(0.0, 0.8, p.z) * (1.0 - smoothstep(p.w - 1.2, p.w, p.z));
                vLight = fade * smoothstep(speedGate.x, speedGate.y, length(raw));
                vec4 d = texture2D(uDye, p.xy);
                vHue = clamp(d.g / max(d.r, 0.0001), 0.0, 1.0);
                gl_Position = vec4(position * 2.0 - 1.0, 0.0, 1.0);
            }
        `);
        const segmentProgram = gpu.program(segmentVertex, fragment(`
            precision mediump float;

            varying float vLight;
            varying float vHue;
            uniform float gain;

            void main () {
                float light = vLight * gain;
                gl_FragColor = vec4(light, light * vHue, 0.0, 1.0);
            }
        `));
        gl.deleteShader(segmentVertex);   // freed with its program

        // Output is ignored: the fade is done by the blend factors.
        const fadeProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            void main () {
                gl_FragColor = vec4(0.0);
            }
        `));

        const displayProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uTrails;
            uniform sampler2D uDye;
            uniform sampler2D uDithering;
            uniform vec2 ditherScale;
            uniform vec3 base;
            uniform vec3 stops[4];
            uniform vec3 glowTint;
            uniform float exposure;
            uniform float tintGlow;
            uniform float underlay;

            vec3 gradient (float t) {
                t = clamp(t, 0.0, 1.0) * 3.0;
                vec3 c = mix(stops[0], stops[1], clamp(t, 0.0, 1.0));
                c = mix(c, stops[2], clamp(t - 1.0, 0.0, 1.0));
                return mix(c, stops[3], clamp(t - 2.0, 0.0, 1.0));
            }

            vec3 shoulder (vec3 c) {
                vec3 over = max(c - 0.8, 0.0);
                return min(c, 0.8) + 0.2 * (1.0 - exp(-over / 0.2));
            }

            void main () {
                vec4 t = texture2D(uTrails, vUv);
                float light = 1.0 - exp(-max(t.r, 0.0) * exposure);
                float hue = clamp(t.g / max(t.r, 0.0001), 0.0, 1.0);
                vec3 tint = mix(gradient(0.6 + 0.4 * hue), glowTint, tintGlow);

                vec4 d = texture2D(uDye, vUv);
                float cover = 1.0 - exp(-max(d.r, 0.0) * 2.0);
                float dyeHue = clamp(d.g / max(d.r, 0.0001), 0.0, 1.0);

                vec3 color = base + gradient(0.25 + 0.35 * dyeHue) * cover * underlay;
                color += tint * light;
                color = shoulder(color);
                float noise = texture2D(uDithering, vUv * ditherScale).r * 2.0 - 1.0;
                color += noise / 255.0;
                gl_FragColor = vec4(color, 1.0);
            }
        `));

        const programs = [advanceProgram, segmentProgram, fadeProgram, displayProgram];
        let side = 0;
        let state = null;
        let segments = null;
        let trails = null;
        let scatter = true;

        function particleSide () {
            const pixels = gl.drawingBufferWidth * gl.drawingBufferHeight;
            const wanted = Math.round(Math.sqrt(pixels / LOOK.PIXELS_PER_PARTICLE));
            return Math.min(LOOK.MAX_SIDE, Math.max(LOOK.MIN_SIDE, wanted));
        }

        function allocateParticles (n) {
            if (state) state.dispose();
            if (segments) gl.deleteBuffer(segments);
            side = n;
            state = gpu.createDoubleFBO(n, n, ext.formatPrecise, gl.NEAREST);
            const vertices = new Float32Array(n * n * 4);
            for (let j = 0, k = 0; j < n; j++) {
                for (let i = 0; i < n; i++, k += 4) {
                    const u = (i + 0.5) / n;
                    const v = (j + 0.5) / n;
                    vertices[k] = u;
                    vertices[k + 1] = v;
                    vertices[k + 2] = u + 2;
                    vertices[k + 3] = v;
                }
            }
            segments = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, segments);
            gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
            scatter = true;
        }

        function resize () {
            const n = particleSide();
            if (n !== side) allocateParticles(n);
            if (trails) trails.dispose();
            trails = gpu.createFBO(gl.drawingBufferWidth, gl.drawingBufferHeight, ext.formatRGBA, gpu.linear);
        }

        function update (fields, dt) {
            const velocity = fields.velocity;
            gl.disable(gl.BLEND);
            advanceProgram.bind();
            const a = advanceProgram.uniforms;
            gl.uniform2f(a.texelSize, 1 / side, 1 / side);
            gl.uniform1i(a.uState, state.read.attach(0));
            gl.uniform1i(a.uVelocity, velocity.attach(1));
            gl.uniform2f(a.velocityTexel, velocity.texelSizeX, velocity.texelSizeY);
            gl.uniform1f(a.dt, dt);
            gl.uniform1f(a.seed, Math.random() * 97.0);
            gl.uniform1f(a.scatter, scatter ? 1 : 0);
            gl.uniform2f(a.life, LOOK.LIFE_MIN, LOOK.LIFE_MAX);
            gpu.blit(state.write);
            state.swap();
            scatter = false;

            // Fade the trails by e^(-dt / TRAIL_SECONDS), whatever the frame rate.
            gl.enable(gl.BLEND);
            fadeProgram.bind();
            gl.blendColor(0, 0, 0, Math.exp(-dt / LOOK.TRAIL_SECONDS));
            gl.blendFunc(gl.ZERO, gl.CONSTANT_ALPHA);
            gpu.blit(trails);

            if (dt > 0) {
                segmentProgram.bind();
                const s = segmentProgram.uniforms;
                gl.uniform1i(s.uState, state.read.attach(0));
                gl.uniform1i(s.uVelocity, velocity.attach(1));
                gl.uniform1i(s.uDye, fields.dye.attach(2));
                gl.uniform2f(s.velocityTexel, velocity.texelSizeX, velocity.texelSizeY);
                gl.uniform1f(s.span, dt * 1.25);
                gl.uniform2f(s.speedGate, LOOK.SPEED_LOW, LOOK.SPEED_HIGH);
                gl.uniform1f(s.gain, LOOK.GAIN);
                gl.blendFunc(gl.ONE, gl.ONE);
                gpu.drawArrays(segments, gl.LINES, side * side * 2);
            }
            gl.disable(gl.BLEND);
        }

        function render (fields, palette) {
            const dithering = fields.dithering;
            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            const u = displayProgram.uniforms;
            displayProgram.bind();
            gl.uniform2f(u.texelSize, 1 / width, 1 / height);
            gl.uniform1i(u.uTrails, trails.attach(0));
            gl.uniform1i(u.uDye, fields.dye.attach(1));
            gl.uniform1i(u.uDithering, dithering.attach(2));
            gl.uniform2f(u.ditherScale, width / dithering.width, height / dithering.height);
            gl.uniform3fv(u.base, palette.base);
            gl.uniform3fv(u.stops, [].concat.apply([], palette.gradient));
            gl.uniform3fv(u.glowTint, palette.glow);
            gl.uniform1f(u.exposure, LOOK.EXPOSURE);
            gl.uniform1f(u.tintGlow, LOOK.TINT_GLOW);
            gl.uniform1f(u.underlay, LOOK.DYE_UNDERLAY);
            gpu.blit(null);
        }

        function dispose () {
            if (state) state.dispose();
            if (segments) gl.deleteBuffer(segments);
            if (trails) trails.dispose();
            state = null;
            segments = null;
            trails = null;
            programs.forEach(p => p.dispose());
        }

        resize();
        return { resize, update, render, dispose };
    }

    FluidFlow.renderers.register('particle-trails', create);
})(window);

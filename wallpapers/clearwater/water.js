// Clearwater: the water surface and the light it focuses.
//
// Three small textures per frame, all covering the screen plus a margin:
//   ripples  RG16F  height and its rate, stepped by the wave equation
//   surface  RGBA16F  slope of swell plus ripples, where the eye looks
//            through it (xy) and where the slanting sun comes in (zw)
//   light    R16F-like  sunlight on the floor: a grid of rays bent by the
//            surface and drawn where they land, each cell as bright as it
//            was squeezed (the area method of Evan Wallace's WebGL Water)

(function (root) {
    'use strict';

    const Clearwater = root.Clearwater = root.Clearwater || {};
    const { RIPPLE, WAVES, MAX_DROPS } = Clearwater.controller;
    const MARGIN = 0.12;       // in shorter sides, so edges stay lit and calm
    const RAY_SCALE = 2;       // rays per ripple cell
    const LIGHT_SCALE = 2;     // light texels per ripple cell

    const STEP = `
        uniform sampler2D state;
        uniform vec2 cell;
        uniform vec4 step;      // courant^2, 1 - damping dt, smoothing, unused
        uniform vec2 span;      // field size in shorter sides
        out vec4 result;
        void main () {
            vec2 s = texture(state, uv).xy;
            vec2 lap = texture(state, uv + vec2(cell.x, 0.0)).xy + texture(state, uv - vec2(cell.x, 0.0)).xy
                + texture(state, uv + vec2(0.0, cell.y)).xy + texture(state, uv - vec2(0.0, cell.y)).xy - 4.0 * s;
            // Rate is kept per step, so half floats hold both numbers well. A
            // little viscosity kills waves of a few cells, which the grid would
            // carry too slowly and the light would magnify.
            float rate = (s.y + step.x * lap.x + step.z * lap.y) * step.y;
            vec2 edge = min(uv, 1.0 - uv) * span;
            float calm = smoothstep(0.0, 0.1, min(edge.x, edge.y));
            result = vec4((s.x + rate) * mix(0.96, 0.99985, calm), rate * mix(0.9, 1.0, calm), 0.0, 1.0);
        }
    `;
    const DROP = `
        uniform sampler2D state;
        uniform vec2 span;
        uniform vec4 drops[${MAX_DROPS}];   // x, y, radius, push
        out vec4 result;
        void main () {
            vec2 s = texture(state, uv).xy;
            for (int i = 0; i < ${MAX_DROPS}; i++) {
                vec2 d = (uv * span - drops[i].xy) / max(drops[i].z, 1e-4);
                float q = dot(d, d);
                // A dent with a raised rim: no water is made or lost.
                if (q < 16.0) s.x += drops[i].w * drops[i].z * (1.0 - q) * exp(-q);
            }
            result = vec4(s, 0.0, 1.0);
        }
    `;
    const SURFACE = `
        uniform sampler2D state;
        uniform vec2 cell;
        uniform vec2 span;
        uniform vec2 stretch;            // 0.5 / cell size
        uniform vec2 slant;              // from a floor point to where its light enters
        uniform vec4 waves[${WAVES}];    // kx, ky, slope, phase
        out vec4 result;
        void main () {
            vec2 p = uv * span;
            // Sobel slopes: smoothed across each difference.
            #define H(i, j) texture(state, uv + cell * vec2(i, j)).x
            float a = H(-1, -1), b = H(1, -1), c = H(-1, 1), d = H(1, 1);
            vec2 ring = 0.25 * vec2(b + d - a - c + 2.0 * (H(1, 0) - H(-1, 0)),
                c + d - a - b + 2.0 * (H(0, 1) - H(0, -1))) * stretch;
            vec4 slope = vec4(ring, ring);
            for (int i = 0; i < ${WAVES}; i++) {
                vec2 k = waves[i].xy, face = normalize(k) * waves[i].z;
                float at = dot(k, p) - waves[i].w;
                slope += vec4(face * cos(at), face * cos(at + dot(k, slant)));
            }
            result = slope;
        }
    `;
    // One triangle strip per row of cells, from the vertex number alone.
    const RAY_VERTEX = `
        uniform sampler2D surface;
        uniform vec2 rays;
        uniform vec2 span;
        uniform float bend;
        out vec2 before;
        out vec2 after;
        void main () {
            vec2 uv = vec2(gl_VertexID / 2, gl_InstanceID + gl_VertexID % 2) / rays;
            before = uv * span;
            after = before - bend * textureLod(surface, uv, 0.0).zw;
            gl_Position = vec4(after / span * 2.0 - 1.0, 0.0, 1.0);
        }
    `;
    const RAY_FRAGMENT = `
        in vec2 before;
        in vec2 after;
        out vec4 result;
        void main () {
            vec2 a = dFdx(before), b = dFdy(before), c = dFdx(after), d = dFdy(after);
            float squeeze = abs(a.x * b.y - a.y * b.x) / max(abs(c.x * d.y - c.y * d.x), 1e-9);
            result = vec4(min(squeeze, 24.0), 0.0, 0.0, 1.0);
        }
    `;

    Clearwater.createWater = function (gpu) {
        const { gl } = gpu;
        const stepper = gpu.program(STEP), dropper = gpu.program(DROP), shaper = gpu.program(SURFACE);
        const caster = gpu.program(RAY_FRAGMENT, RAY_VERTEX);
        let ripples = null, surface, light, span, cells, rays;

        function free () {
            if (!ripples) return;
            for (const each of [...ripples, surface, light]) each.dispose();
            ripples = null;
        }

        function resize (aspect, grid) {
            free();
            span = [Math.max(1, aspect) + 2 * MARGIN, Math.max(1, 1 / aspect) + 2 * MARGIN];
            cells = span.map(side => Math.round(side * grid));
            rays = cells.map(n => Math.round(n * RAY_SCALE));
            ripples = [0, 1].map(() => gpu.target(cells[0], cells[1], gl.RGBA16F));
            surface = gpu.target(cells[0], cells[1], gl.RGBA16F);
            light = gpu.target(Math.round(cells[0] * LIGHT_SCALE), Math.round(cells[1] * LIGHT_SCALE), gl.RGBA16F);
            clear();
        }

        function clear () { ripples.forEach(each => each.clear()); }

        function pass (uniforms, program) {
            program.use(Object.assign({ state: ripples[0], cell: cells.map(n => 1 / n), span }, uniforms));
            gpu.draw(ripples[1]);
            ripples.reverse();
        }

        function advance (frame, bend, slant) {
            if (frame.clear) clear();
            if (frame.drops.length) {
                const array = new Float32Array(4 * MAX_DROPS);
                frame.drops.forEach((d, i) => array.set([d.x + MARGIN, d.y + MARGIN, d.radius, d.push * 0.3], 4 * i));
                pass({ drops: { array } }, dropper);
            }
            const dt = 1 / RIPPLE.hz, courant = RIPPLE.speed * dt * cells[1] / span[1];
            for (let i = 0; i < frame.steps; i++)
                pass({ step: [courant * courant, 1 - RIPPLE.damping * dt, RIPPLE.smoothing, 0] }, stepper);

            const array = new Float32Array(4 * WAVES);
            frame.waves.forEach((w, i) => array.set([w.kx, w.ky, w.slope, w.phase], 4 * i));
            shaper.use({ state: ripples[0], cell: cells.map(n => 1 / n), span, slant,
                stretch: [cells[0] / span[0] / 2, cells[1] / span[1] / 2], waves: { array } });
            gpu.draw(surface);

            light.clear();
            caster.use({ surface, rays, span, bend });
            gl.bindFramebuffer(gl.FRAMEBUFFER, light.fbo);
            gl.viewport(0, 0, light.w, light.h);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (rays[0] + 1), rays[1]);
            gl.disable(gl.BLEND);
        }

        return { resize, advance, get surface () { return surface; }, get light () { return light; },
            get span () { return span; }, MARGIN };
    };
})(window);

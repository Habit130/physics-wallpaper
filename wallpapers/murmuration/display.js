// Murmuration: the birds, one small winged quad each, over the evening sky.

(function (root) {
    'use strict';

    const Murmuration = root.Murmuration = root.Murmuration || {};
    const { VIEW, EYE, MIDDLE } = Murmuration.flock;
    const { PALETTES, HORIZON, blend } = Murmuration.sky;
    const WIDE = 128;          // birds per row of the data texture

    const VERTEX = `
        uniform sampler2D birds;     // rows of x y z beat, then of vx vy vz size
        uniform float aspect, mirror, horizon, pixel;
        out vec2 at;
        out float beat;
        out float fade;
        out float soft;
        void main () {
            ivec2 slot = ivec2(gl_InstanceID % ${WIDE}, gl_InstanceID / ${WIDE} * 2);
            vec4 p = texelFetch(birds, slot, 0), v = texelFetch(birds, slot + ivec2(0, 1), 0);
            float near = ${EYE.toFixed(1)} / (${EYE.toFixed(1)} - p.z);
            vec2 middle = vec2(p.x, p.y - ${MIDDLE.toFixed(1)}) * near;
            vec2 heading = normalize(v.xy + vec2(1e-3, 0.0));
            float side = length(v.xy) / length(v.xyz);
            vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
            float size = max(v.w * near, 1.35 * pixel);
            at = corner * 1.25;
            // Foreshortened when it flies towards or away from the viewer.
            middle += size * 1.25 * (heading * corner.x * mix(0.45, 1.0, side) + vec2(-heading.y, heading.x) * corner.y);
            beat = p.w;
            soft = pixel / size;
            fade = clamp(0.80 + 0.012 * p.z, 0.45, 1.0);
            vec2 screen = middle / ${MIDDLE.toFixed(1)};
            if (mirror > 0.5) {
                float line = horizon * 2.0 - 1.0;
                screen.y = line - (screen.y - line) / 2.4;
                fade *= 0.45 * smoothstep(line, line - 0.06, screen.y);
            }
            gl_Position = vec4(screen.x / aspect, screen.y, 0.0, 1.0);
        }
    `;
    const FRAGMENT = `
        uniform vec3 bird;
        in vec2 at;
        in float beat;
        in float fade;
        in float soft;
        out vec4 result;
        void main () {
            // Body along x, wings swept back from it and beating.
            float body = length(at * vec2(1.0, 4.2)) - 0.62;
            float lift = 0.35 + 0.65 * abs(cos(beat));
            float reach = abs(at.y) / lift;
            float wing = max(abs(at.x - 0.12 + 0.55 * reach * reach) - 0.27 * (1.0 - reach), reach - 1.0);
            float d = min(body * 0.35, wing);
            float cover = smoothstep(soft, -soft, d);
            result = vec4(bird, cover * fade);
        }
    `;

    Murmuration.createDisplay = function (gpu) {
        const { gl } = gpu;
        const sky = Murmuration.createSky(gpu), flyer = gpu.program(FRAGMENT, VERTEX);
        const paletteFor = root.WallpaperShell.createPaletteFader({ byId: PALETTES, blend }, 'amber', 1.5);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        let rows = 0, data = null;

        function upload (frame) {
            const { flock, blend: k, falcon } = frame, { positions: p, velocities: v, before, beat, count } = flock;
            const wanted = 2 * Math.ceil((count + 1) / WIDE);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            if (rows !== wanted) {
                rows = wanted;
                data = new Float32Array(4 * WIDE * rows);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, WIDE, rows, 0, gl.RGBA, gl.FLOAT, null);
            }
            const put = (i, x, y, z, flap, vx, vy, vz, size) => {
                const at = 4 * (i % WIDE + 2 * WIDE * Math.floor(i / WIDE)), below = at + 4 * WIDE;
                data[at] = x; data[at + 1] = y; data[at + 2] = z; data[at + 3] = flap;
                data[below] = vx; data[below + 1] = vy; data[below + 2] = vz; data[below + 3] = size;
            };
            for (let i = 0; i < count; i++) {
                const a = 3 * i;
                put(i, before[a] + (p[a] - before[a]) * k, before[a + 1] + (p[a + 1] - before[a + 1]) * k,
                    before[a + 2] + (p[a + 2] - before[a + 2]) * k,
                    (frame.time * (9 + 3 * beat[i]) + 6.283 * beat[i]) % 6.283185, v[a], v[a + 1], v[a + 2], 0.33);
            }
            if (falcon) {
                const [x, y, z] = falcon.before;
                put(count, x + (falcon.x - x) * k, y + (falcon.y - y) * k, z + (falcon.z - z) * k,
                    (frame.time * 5) % 6.283185, falcon.vx, falcon.vy, falcon.vz, 1.1);
            }
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WIDE, rows, gl.RGBA, gl.FLOAT, data);
            return count + (falcon ? 1 : 0);
        }

        function draw (frame, aspect) {
            const { settings } = frame;
            const palette = paletteFor(settings.color_palette, frame.dt), horizon = HORIZON[settings.landscape];
            sky.draw(settings.landscape, palette, aspect, frame.time);
            const count = upload(frame);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
            const pixel = VIEW / gl.drawingBufferHeight;
            for (const mirror of settings.landscape === 'hills' ? [0] : [1, 0]) {
                flyer.use({ birds: { texture }, aspect, mirror, horizon, pixel, bird: palette.bird });
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
            }
            gl.disable(gl.BLEND);
        }
        return { draw };
    };
})(window);

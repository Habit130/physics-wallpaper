// Clearwater: the floor under the water. Drawn once per size and kind, as
// colour (rgb) and a height (a) that the display lights together with the sun.

(function (root) {
    'use strict';

    const Clearwater = root.Clearwater = root.Clearwater || {};

    const NOISE = `
        uniform vec2 span;
        uniform vec2 origin;
        out vec4 result;
        vec2 hash2 (vec2 p) {
            uvec2 q = uvec2(ivec2(p) + 32768) * uvec2(1597334673u, 3812015801u);
            uint n = (q.x ^ q.y) * 1597334673u;
            return vec2(n & 65535u, n >> 16) / 65535.0;
        }
        float noise (vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash2(i).x, hash2(i + vec2(1, 0)).x, f.x),
                mix(hash2(i + vec2(0, 1)).x, hash2(i + vec2(1, 1)).x, f.x), f.y);
        }
        float fbm (vec2 p) {
            float sum = 0.0, weight = 0.5;
            for (int i = 0; i < 5; i++) {
                sum += weight * noise(p);
                p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
                weight *= 0.5;
            }
            return sum;
        }
        // One layer of rounded stones: height, and the stone's own number.
        vec3 stones (vec2 p, float share) {
            vec2 i = floor(p), f = fract(p);
            float best = 0.0; vec2 id = vec2(0.0);
            for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
                vec2 g = vec2(x, y), h = hash2(i + g), more = hash2(i + g + 91.0);
                if (more.x > share) continue;
                vec2 d = f - g - 0.2 - 0.6 * h;
                float turn = 6.2832 * more.y;
                d = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * d;
                d *= vec2(1.0, 1.25 + 0.5 * h.y);
                float angle = atan(d.y, d.x);
                float size = 0.3 + 0.22 * h.x + 0.02 * sin(angle * 3.0 + 9.0 * h.y);
                float dome = 1.0 - pow(length(d) / size, 2.6);
                if (dome > best) { best = dome; id = i + g; }
            }
            return vec3(sqrt(best), id);
        }
    `;
    const KINDS = {
        sand: `
            float bend = fbm(p * 1.7) * 3.4 + fbm(p * 5.0) * 0.5;
            float ridge = 0.5 + 0.5 * sin(p.y * 40.0 + p.x * 11.0 + bend * 7.0);
            ridge = pow(ridge, 1.6) * smoothstep(0.2, 0.62, fbm(p * 2.3 + 4.0));
            float grain = noise(p * 900.0) - 0.5, speck = hash2(floor(p * 620.0)).x;
            vec3 color = mix(vec3(0.80, 0.63, 0.42), vec3(0.98, 0.86, 0.66), 0.35 + 0.5 * ridge + 0.5 * (fbm(p * 3.0) - 0.4));
            color *= 1.0 + 0.10 * grain;
            color = mix(color, vec3(0.42, 0.34, 0.27), 0.45 * step(0.985, speck));
            float height = 0.010 * ridge + 0.0006 * grain;
            vec3 pebble = stones(p * 16.0 + 3.0, 0.035);
            if (pebble.x > 0.0) {
                vec2 h = hash2(pebble.yz + 7.0);
                vec3 tone = mix(vec3(0.50, 0.46, 0.43), vec3(0.93, 0.89, 0.83), h.x);
                color = mix(color, tone * (0.9 + 0.2 * fbm(p * 60.0 + h * 40.0)), smoothstep(0.0, 0.4, pebble.x));
                height += 0.014 * pebble.x;
            }
        `,
        pebbles: `
            vec3 color = vec3(0.23, 0.20, 0.17) * (0.7 + 0.6 * noise(p * 300.0));
            float height = 0.0;
            float scales[4] = float[4](34.0, 21.0, 13.0, 7.5);
            float shares[4] = float[4](1.0, 0.85, 0.62, 0.2);
            for (int layer = 0; layer < 4; layer++) {
                vec3 s = stones(p * scales[layer] + 19.0 * float(layer), shares[layer]);
                if (s.x <= 0.0) continue;
                vec2 h = hash2(s.yz + 31.0 * float(layer));
                vec3 tone = mix(vec3(0.34, 0.35, 0.37), vec3(0.78, 0.75, 0.70), h.x);
                tone = mix(tone, vec3(0.62, 0.42, 0.32), step(0.78, h.y) * 0.7);
                tone = mix(tone, vec3(0.38, 0.47, 0.44), step(h.y, 0.16) * 0.6);
                float vein = smoothstep(0.03, 0.0, abs(fbm(p * 22.0 + h * 60.0) - 0.5)) * step(0.6, h.x);
                tone = tone * (0.8 + 0.4 * fbm(p * 70.0 + h * 50.0)) + 0.18 * vein;
                float cover = smoothstep(0.0, 0.35, s.x);
                color = mix(color * (1.0 - 0.5 * smoothstep(0.0, 0.1, s.x)), tone, cover);
                height = max(height, (0.012 + 0.006 * float(layer)) * (0.4 + s.x));
            }
        `,
        tiles: `
            vec2 q = p * 11.0, id = floor(q), f = abs(fract(q) - 0.5);
            float side = max(f.x, f.y);
            float body = smoothstep(0.476, 0.455, side);
            vec2 h = hash2(id + 11.0);
            vec3 tone = mix(vec3(0.62, 0.82, 0.88), vec3(0.80, 0.92, 0.94), h.x);
            tone = mix(tone, vec3(0.36, 0.64, 0.78), step(0.9, h.y) * 0.8);
            vec3 color = mix(vec3(0.93, 0.95, 0.94), tone * (0.96 + 0.08 * noise(p * 40.0)), body);
            float height = 0.0035 * smoothstep(0.49, 0.43, side) + 0.0006 * h.x;
        `,
    };

    Clearwater.createFloor = function (gpu) {
        const programs = {};
        let target = null, key = '';

        function draw (kind, w, h, span, origin) {
            const wanted = [kind, w, h].join('/');
            if (wanted === key) return target;
            if (target) target.dispose();
            target = gpu.target(w, h, gpu.gl.RGBA16F);
            programs[kind] = programs[kind] || gpu.program(NOISE + `
                void main () {
                    vec2 p = origin + uv * span;
                    ${KINDS[kind]}
                    result = vec4(color, height);
                }`);
            programs[kind].use({ span, origin });
            gpu.draw(target);
            key = wanted;
            return target;
        }
        return { draw };
    };
})(window);

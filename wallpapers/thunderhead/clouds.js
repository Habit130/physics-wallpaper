// Thunderhead: ray-marched cloud images.
//
// createClouds(gpu) builds the tiling noise volume once, then offers
//   buildKeyframe(target, scene, from, to)  rows [from, to) of the cloud image
//   buildFlash(target, key, scene, emitters, from, to)  the same cloud lit by
//       three lightning emitters, one per colour channel
//   drawBolt(target, key, event, aspect)  the visible channel, if there is one
//
// A cloud image holds, per pixel: light from the sun or Moon, light from the
// sky, transmittance, and mean distance. Colour is applied at display time, so
// the hour and the palette never force a new march.

(function (root) {
    'use strict';
    const Thunderhead = root.Thunderhead = root.Thunderhead || {};

    // Perlin-Worley shape, billows (octaves of inverted Worley), finer billows.
    const NOISE = `
        uniform float depth;
        out vec4 color;

        vec3 hash (ivec3 cell, int period) {
            uvec3 q = uvec3(((cell % period) + period) % period) + uvec3(17u, 59u, 113u) * uint(period);
            q = q * 1664525u + 1013904223u;
            q.x += q.y * q.z; q.y += q.z * q.x; q.z += q.x * q.y;
            q ^= q >> 16u;
            q.x += q.y * q.z; q.y += q.z * q.x; q.z += q.x * q.y;
            return vec3(q & 0xffffffu) / float(0xffffff);
        }

        float worley (vec3 p, int period) {
            p *= float(period);
            ivec3 cell = ivec3(floor(p));
            vec3 f = fract(p);
            float nearest = 1.0;
            for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) for (int z = -1; z < 2; z++) {
                ivec3 offset = ivec3(x, y, z);
                vec3 d = vec3(offset) + hash(cell + offset, period) - f;
                nearest = min(nearest, dot(d, d));
            }
            return 1.0 - sqrt(nearest);
        }

        void main () {
            vec3 p = vec3(uv, depth);
            float billows = worley(p, 4) * 0.6 + worley(p, 8) * 0.27 + worley(p, 16) * 0.13;
            float fine = worley(p, 10) * 0.6 + worley(p, 20) * 0.27 + worley(p, 40) * 0.13;
            color = vec4(billows, fine, 0.0, 1.0);
        }
    `;

    // Shared by every shader that needs the view or the cloud density.
    const VIEW = `
        uniform vec2 aspect;
        uniform float horizon;
        uniform float fov;
        const float OVERSCAN = 0.03;

        vec3 rayAt (vec2 p) {
            float scale = 2.0 * tan(fov * 0.5);
            return normalize(vec3((p.x - 0.5) * scale * aspect.x, (p.y - horizon) * scale, 1.0));
        }
        // Cloud images extend a little past the screen edges, so gliding and
        // the pointer's parallax never reach an unmarched border.
        vec2 toImage (vec2 p) { return (p + OVERSCAN) / (1.0 + 2.0 * OVERSCAN); }
        vec2 fromImage (vec2 p) { return p * (1.0 + 2.0 * OVERSCAN) - OVERSCAN; }
    `;

    const DENSITY = VIEW + `
        uniform sampler3D noise;
        uniform vec4 shape[8];   // x, z, vigour, radius
        uniform vec4 form[8];    // top, anvil spread, downwind lean, rain
        uniform vec4 drift[4];   // noise offsets, wrapped on the CPU
        uniform float eye;
        const float BASE = 1.1;
        const float TOP = 12.9;
        const float SIGMA = 3.2; // extinction per km at full density

        // Signed depth inside the storm's smooth outline, in km.
        float outline (vec3 p) {
            float depth = -3.0;
            for (int i = 0; i < 8; i++) {
                vec4 s = shape[i], f = form[i];
                float tall = f.x - BASE;
                float h = (p.y - BASE) / tall;
                if (h > 1.25 || h < -0.1 || s.z < -2.0) continue;
                vec2 q = p.xz - s.xy - vec2(f.z * h * h, 0.0);
                float r = length(q * vec2(1.0, 0.85));
                // Broad at the base, narrowing upwards, domed unless an anvil caps it.
                float wide = s.w * (1.0 - 0.36 * smoothstep(0.05, 0.7, h)
                    - 0.45 * smoothstep(0.7, 1.05, h) * (1.0 - f.y));
                float tower = min((1.0 - r / wide) * s.w * 0.46, (1.0 - h) * tall * 0.55);
                if (f.y > 0.0) {
                    // The anvil: a disc under the tropopause, drawn out downwind.
                    vec2 a = q - vec2(s.w * 0.75 * f.y, 0.0);
                    float ra = length(a * vec2(0.62, 1.0)) / (s.w * (0.6 + 1.0 * f.y));
                    float thick = mix(2.3, 0.35, smoothstep(0.1, 1.0, ra)) * smoothstep(0.0, 0.35, f.y);
                    tower = max(tower, min((1.0 - ra) * 1.6, (thick - abs(h - 0.89) * tall) * 0.9));
                }
                depth = max(depth, min(tower, (p.y - BASE) * 1.6 + 0.25) + s.z);
            }
            return depth;
        }

        float density (vec3 p, float lod) {
            float d = outline(p);
            float height = clamp((p.y - BASE) / (TOP - BASE), 0.0, 1.0);
            // A broken line of low cloud along the far horizon.
            float deck = (p.y - 1.55) / 0.42;
            float cover = textureLod(noise, vec3(p.xz * 0.013, 0.37) + drift[0].xyz, 0.0).x;
            d = max(d, (cover - 0.60) * 4.2 * smoothstep(40.0, 58.0, p.z) - deck * deck * 0.5 - 0.1);
            if (d < -1.05) return 0.0;

            // The anvil is ice: flatter billows, wispier edges, thinner.
            float ice = smoothstep(0.70, 0.86, height);
            float large = textureLod(noise, p * 0.055 + drift[0].xyz, lod * 0.6).x;
            float middle = textureLod(noise, p * 0.135 + drift[1].xyz, lod).x;
            d += (large - 0.60) * mix(2.7, 1.1, ice) + (middle - 0.60) * mix(1.9, 0.8, ice);
            if (d <= -0.05) return 0.0;
            float fine = textureLod(noise, p * vec3(0.34, mix(0.34, 0.7, ice), 0.34) + drift[2].xyz, lod).y;
            d -= (1.0 - fine) * mix(0.95, 1.1, ice) * (1.0 - smoothstep(0.0, 1.1, d)) - 0.12;
            if (d <= 0.0) return 0.0;
            if (lod < 2.0) {
                float finest = textureLod(noise, p * 0.93 + drift[3].xyz, lod).y;
                d -= (1.0 - finest) * 0.34 * (1.0 - smoothstep(0.0, 0.5, d));
            }
            return clamp(d * 2.4, 0.0, 1.0) * mix(1.0, 0.4, ice);
        }

        // Interleaved gradient noise: a dither that a 2x2 average removes.
        float dither (vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
    `;

    const KEYFRAME = DENSITY + `
        uniform vec3 light;
        out vec4 color;

        float phase (float mu, float g) {
            float g2 = g * g;
            return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
        }

        float shade (vec3 p) {
            float t = 0.04, size = 0.09, depth = 0.0;
            for (int i = 0; i < 7; i++) {
                depth += density(p + light * (t + size * 0.5), 1.0 + float(i) * 0.4) * size;
                t += size;
                size *= 1.8;
            }
            return depth * SIGMA;
        }

        // Rain hangs from mature cells as faint streaked veils.
        vec2 rain (vec3 ray) {
            float depth = 0.0, far = 0.0;
            for (int i = 0; i < 8; i++) {
                float amount = form[i].w;
                if (amount <= 0.0) continue;
                vec3 p = vec3(0.0, eye, 0.0) + ray * (shape[i].y / ray.z);
                if (p.y > BASE + 0.4) continue;
                float slant = (BASE - p.y) * 0.35;
                float x = (p.x + slant - shape[i].x - 0.25 * shape[i].w) / (shape[i].w * 0.62);
                float streak = textureLod(noise, vec3((p.x + slant) * 0.16, 0.31 + p.y * 0.012, float(i) * 0.13) + drift[0].xyz, 0.0).x;
                float fall = smoothstep(0.0, 0.9, p.y) * 0.55 + 0.45;
                float veil = amount * exp(-x * x * 2.2) * smoothstep(0.34, 0.86, streak) * fall * 0.95;
                far = veil > depth ? shape[i].y : far;
                depth = max(depth, veil);
            }
            return vec2(depth, far);
        }

        void main () {
            vec3 ray = rayAt(fromImage(uv));
            vec3 origin = vec3(0.0, eye, 0.0);
            float through = 1.0, direct = 0.0, ambient = 0.0, reach = 0.0, weight = 0.0;
            if (ray.y > -0.002) {
                float mu = dot(ray, light);
                float end = min(95.0, (TOP + 0.6 - eye) / max(ray.y, 0.0005));
                float t = 14.0 + dither(gl_FragCoord.xy) * 0.12;
                bool inside = false;
                int misses = 0;
                for (int i = 0; i < 260; i++) {
                    if (t > end || through < 0.012) break;
                    vec3 p = origin + ray * t;
                    if (p.y < BASE - 0.35) {
                        t += max(0.2, (BASE - 0.35 - p.y) / max(ray.y, 0.012));
                        continue;
                    }
                    float coarse = t * 0.0075 + 0.1;
                    if (p.y > 9.0) coarse *= 0.6; // thin ice edges
                    float fine = t * 0.0018 + 0.035 + 0.10 * (1.0 - through);
                    if (!inside && (p.y > 3.0 || p.z < 38.0)) {
                        float depth = outline(p);
                        if (depth < -1.2) {
                            t += max(coarse, (-depth - 1.0) * 0.7);
                            continue;
                        }
                    }
                    float lod = clamp(log2(t * 0.02), 0.0, 3.0);
                    float d = density(p, lod);
                    if (d > 0.0) {
                        misses = 0;
                        if (!inside) {
                            inside = true;
                            t -= coarse - fine;
                            continue;
                        }
                        // Multiple scattering as octaves of ever softer single scattering.
                        float depth = shade(p);
                        float glow = 0.0, a = 1.0, b = 1.0, c = 1.0;
                        for (int j = 0; j < 4; j++) {
                            glow += a * exp(-depth * b) * mix(phase(mu, 0.8 * c), phase(mu, -0.2 * c), 0.5);
                            a *= 0.55; b *= 0.34; c *= 0.5;
                        }
                        float height = clamp((p.y - BASE) / (TOP - BASE), 0.0, 1.0);
                        float open = (0.10 + 0.90 * pow(height, 0.8)) * mix(1.0, 0.18, smoothstep(0.0, 1.0, d));
                        float taken = through * (1.0 - exp(-d * SIGMA * fine));
                        direct += taken * glow;
                        ambient += taken * open;
                        reach += taken * t;
                        weight += taken;
                        through -= taken;
                        t += fine;
                    } else if (inside) {
                        t += fine * 1.5;
                        if (++misses > 5) inside = false;
                    } else t += coarse;
                }
                vec2 veil = rain(ray);
                float taken = through * (1.0 - exp(-veil.x));
                ambient += taken * 0.13;
                reach += taken * veil.y;
                weight += taken;
                through -= taken;
            }
            color = vec4(direct, ambient, through < 0.013 ? 0.0 : through, weight > 0.0 ? reach / weight : 95.0);
        }
    `;

    const FLASH = DENSITY + `
        uniform sampler2D key;
        uniform vec4 emitters[3];
        out vec4 color;

        float reaching (vec3 p, vec3 source) {
            vec3 v = source - p;
            float far = length(v);
            v /= far;
            float size = far * 0.2, t = size * 0.5, depth = 0.0;
            for (int i = 0; i < 5; i++) {
                depth += density(p + v * t, 1.5) * size;
                t += size;
            }
            depth *= SIGMA;
            float light = exp(-depth * 0.55) + 0.35 * exp(-depth * 0.16) + 0.06 * exp(-depth * 0.03);
            return light / (far * far + 0.35) * exp(-far * 0.12);
        }

        void main () {
            vec4 cloud = texture(key, uv);
            vec3 ray = rayAt(fromImage(uv));
            vec3 light = vec3(0.0);
            if (cloud.z < 0.995 && ray.y > -0.002) {
                float through = 1.0;
                float t = max(14.0, cloud.w - 9.0) + dither(gl_FragCoord.xy) * 0.2;
                float end = min(cloud.w + 16.0, (TOP + 0.6 - eye) / max(ray.y, 0.0005));
                for (int i = 0; i < 140; i++) {
                    if (t > end || through < 0.02) break;
                    vec3 p = vec3(0.0, eye, 0.0) + ray * t;
                    float size = t * 0.004 + 0.06 + 0.12 * (1.0 - through);
                    if (p.y < BASE - 0.35) { t += 0.4; continue; }
                    float depth = outline(p);
                    if (depth < -1.2) { t += max(size, (-depth - 1.0) * 0.7); continue; }
                    float d = density(p, clamp(log2(t * 0.03), 0.0, 3.0));
                    if (d > 0.002) {
                        float taken = through * (1.0 - exp(-d * SIGMA * size));
                        light += taken * vec3(reaching(p, emitters[0].xyz),
                            reaching(p, emitters[1].xyz), reaching(p, emitters[2].xyz));
                        through -= taken;
                        t += size;
                    } else t += size * 1.6;
                }
                // Rain veils near the discharge catch a little of its light.
                vec3 p = ray * (emitters[0].z / ray.z) + vec3(0.0, eye, 0.0);
                float below = 1.0 - smoothstep(BASE - 0.5, BASE + 0.1, p.y);
                float near = length(p - emitters[0].xyz);
                light.x += below * (1.0 - cloud.z) * 0.22 / (near * near + 1.2);
            }
            color = vec4(light, 1.0);
        }
    `;

    // Each segment is a quad with a soft cross-section: a hot core plus a halo.
    const BOLT_VERTEX = `
        layout(location = 0) in vec4 from;   // image x, y of both ends
        layout(location = 1) in vec2 along;  // width, corner index
        uniform vec2 size;                   // image size in pixels
        uniform float spread;
        out float across;
        out float weight;
        void main () {
            vec2 a = from.xy * size, b = from.zw * size;
            vec2 d = normalize(b - a + vec2(1e-4));
            vec2 n = vec2(-d.y, d.x);
            int corner = int(along.y);
            float side = (corner == 0 || corner == 3 || corner == 5) ? -1.0 : 1.0;
            float end = (corner == 0 || corner == 1 || corner == 3) ? 0.0 : 1.0;
            float wide = spread * (0.35 + 0.65 * along.x);
            vec2 p = mix(a - d * wide * 0.4, b + d * wide * 0.4, end) + n * side * wide * 2.2;
            across = side * 2.2;
            weight = along.x;
            gl_Position = vec4(p / size * 2.0 - 1.0, 0.0, 1.0);
        }
    `;
    const BOLT = `
        uniform sampler2D key;
        uniform vec2 size;
        uniform float distance;
        uniform vec2 gain;                   // core, halo
        in float across;
        in float weight;
        out vec4 color;
        void main () {
            vec4 cloud = texture(key, gl_FragCoord.xy / size);
            float seen = cloud.w < distance ? cloud.z : mix(cloud.z, 1.0, 0.75);
            float line = exp(-across * across * 1.6) * (0.25 + 0.75 * weight) * seen;
            color = vec4(line * gain, 0.0, 0.0);
        }
    `;

    const SCALES = [0.055, 0.135, 0.34, 0.93];
    const RISE = [0.012, 0.016, 0.021, 0.028]; // km of updraft per storm second

    Thunderhead.createClouds = function (gpu) {
        const gl = gpu.gl;
        const noiseProgram = gpu.program(NOISE);
        const keyProgram = gpu.program(KEYFRAME);
        const flashProgram = gpu.program(FLASH);
        const boltProgram = gpu.program(BOLT, BOLT_VERTEX);
        if (gpu.broken) return null;
        const noise = gpu.volume(128, 6, depth => noiseProgram.use({ depth }));
        noiseProgram.dispose();
        const buffer = gl.createBuffer();
        const view = Thunderhead.controller.VIEW;
        const { DRIFT } = Thunderhead.weather;

        // The billows travel with the wind and rise through the cloud. Offsets
        // are wrapped to one noise tile here, in double precision, so days of
        // storm time never erode the shader's coordinates.
        function drift (time) {
            const out = new Float32Array(16);
            SCALES.forEach((scale, i) => {
                const wrap = v => v - Math.floor(v);
                out.set([wrap(-DRIFT * time * scale), wrap(-RISE[i] * time * scale), wrap(i * 0.31), 0], i * 4);
            });
            return out;
        }

        function uniforms (scene) {
            return {
                noise, aspect: [scene.aspect, 1], horizon: view.horizon, fov: view.fov, eye: view.eye,
                shape: { array: scene.shape }, form: { array: scene.form }, drift: { array: drift(scene.time) },
            };
        }

        function buildKeyframe (target, scene, from, to) {
            if (to <= from) return;
            keyProgram.use(Object.assign(uniforms(scene), { light: scene.light }));
            gpu.drawRows(target, from, to);
        }

        function buildFlash (target, key, scene, emitters, from, to) {
            if (to <= from) return;
            const packed = new Float32Array(12);
            emitters.forEach((e, i) => packed.set(e, i * 4));
            flashProgram.use(Object.assign(uniforms(scene), { key, emitters: { array: packed } }));
            gpu.drawRows(target, from, to);
        }

        function drawBolt (target, key, event, aspect) {
            target.clear();
            if (!event.paths.length) return;
            const scale = 2 * Math.tan(view.fov / 2);
            const over = 0.03;
            const project = ([x, y]) => [
                (x / event.z / (scale * aspect) + 0.5 + over) / (1 + 2 * over),
                ((y - view.eye) / event.z / scale + view.horizon + over) / (1 + 2 * over),
            ];
            const data = [];
            for (const { points, width } of event.paths) {
                for (let i = 1; i < points.length; i++) {
                    const a = project(points[i - 1]), b = project(points[i]);
                    const taper = width * (width < 1 ? 1 - 0.6 * i / points.length : 1);
                    for (let corner = 0; corner < 6; corner++) data.push(...a, ...b, taper, corner);
                }
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
            gl.viewport(0, 0, target.w, target.h);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
            gl.enableVertexAttribArray(0);
            gl.enableVertexAttribArray(1);
            gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
            gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
            gl.enable(gl.BLEND);
            gl.blendEquation(gl.MAX); // overlapping joints must not add up to beads
            const short = Math.min(target.w, target.h);
            const common = { key, size: [target.w, target.h], distance: event.z };
            for (const [spread, gain] of [[Math.max(1, short / 760), [1, 0]], [short / 70, [0, 1]]]) {
                boltProgram.use(Object.assign({ spread, gain }, common));
                gl.drawArrays(gl.TRIANGLES, 0, data.length / 6);
            }
            gl.blendEquation(gl.FUNC_ADD);
            gl.disable(gl.BLEND);
            gl.disableVertexAttribArray(0);
            gl.disableVertexAttribArray(1);
        }

        return { buildKeyframe, buildFlash, drawBolt };
    };
    Thunderhead.VIEW_GLSL = VIEW;
})(typeof window !== 'undefined' ? window : globalThis);

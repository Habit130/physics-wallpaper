// Event Horizon: the lensed picture.
//
// For each pixel the light path's plane is found, the path is read from the
// geodesic table, and its crossings of the disk are shaded nearest first: the
// near side, the far side bent up over the shadow, the underside bent below
// it, and the thin photon ring. What escapes lands on a distorted star field.
// Bloom and a film curve finish the image.

(function (root) {
    'use strict';
    const EventHorizon = root.EventHorizon = root.EventHorizon || {};

    // A tiling texture of stretched turbulence: x runs around the disk, y
    // across it. Two octave sets allow independent layers.
    const NOISE = `
        out vec4 color;
        float hash (ivec2 cell, ivec2 period, uint salt) {
            uvec2 q = uvec2(((cell % period) + period) % period);
            uint h = q.x * 374761393u + q.y * 668265263u + salt * 2246822519u;
            h = (h ^ (h >> 13u)) * 1274126177u;
            return float((h ^ (h >> 16u)) & 0xffffffu) / float(0xffffff);
        }
        float value (vec2 p, ivec2 period, uint salt) {
            p *= vec2(period);
            ivec2 i = ivec2(floor(p));
            vec2 f = fract(p);
            f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
            return mix(mix(hash(i, period, salt), hash(i + ivec2(1, 0), period, salt), f.x),
                       mix(hash(i + ivec2(0, 1), period, salt), hash(i + 1, period, salt), f.x), f.y);
        }
        float layered (vec2 p, ivec2 period, uint salt) {
            float sum = 0.0, size = 0.5;
            for (int i = 0; i < 6; i++) {
                sum += size * value(p, period, salt + uint(i));
                period *= 2;
                size *= 0.56;
            }
            return sum;
        }
        void main () {
            color = vec4(layered(uv, ivec2(4, 14), 3u), layered(uv, ivec2(7, 9), 29u),
                layered(uv, ivec2(3, 40), 71u), layered(uv, ivec2(6, 6), 113u));
        }
    `;

    const SCENE = `
        uniform sampler2D paths;
        uniform sampler2D noise;
        uniform vec4 lens;       // camera distance, shadow edge angle, largest angle, largest psi
        uniform vec4 frameAt;    // aspect x, aspect y, horizontal offset, zoom
        uniform vec3 eye;        // unit vector from the hole to the camera
        uniform vec3 spin;       // axis the disk turns about
        uniform vec3 right;
        uniform vec3 up;
        uniform vec4 disk;       // inner, outer, time, turn
        uniform vec3 cool;       // disk colours from rim to inner edge
        uniform vec3 warm;
        uniform vec3 hot;
        uniform vec3 space;      // faint nebula tint
        uniform float fov;
        uniform float pixel;     // angle covered by one pixel
        uniform vec4 clumps[6];  // radius, angle, spread, brightness
        out vec4 color;

        const float PI = 3.14159265;
        const float TURN = 6.2831853;

        float orbit (float r) { return sqrt(0.5 / (r * r * r)); }

        // Gas shears because inner orbits run faster. Two copies of the pattern
        // wind up in turn and hand over while unwound, so it streams for ever
        // without ever winding into noise.
        float streams (float r, float angle, float lod, out float wisps) {
            const float SPAN = 90.0;
            float across = log(r) * 0.42;
            float sum = 0.0;
            wisps = 0.0;
            for (int i = 0; i < 2; i++) {
                float at = disk.z / SPAN + float(i) * 0.5;
                float age = fract(at);
                float turned = (angle - orbit(r) * (age - 0.35) * SPAN * 1.0) / TURN + floor(at) * 0.37;
                float share = 1.0 - abs(2.0 * age - 1.0);
                vec4 n = textureLod(noise, vec2(turned, across + float(i) * 0.43), lod);
                vec4 m = textureLod(noise, vec2(turned * 3.0, across * 2.7 + 0.21), lod + 1.4);
                sum += share * (n.x * 0.52 + n.z * 0.26 + m.y * 0.22);
                wisps += share * m.w;
            }
            return sum;
        }

        // Emission (rgb) and opacity of the disk where a path crosses it.
        vec4 gas (float r, float angle, float lz, int order) {
            if (r < disk.x * 0.985 || r > disk.y) return vec4(0.0);
            float wisps;
            // Texels of the pattern under one pixel; higher images are squeezed thin.
            float squeeze = order == 0 ? 1.0 / max(0.10, abs(eye.y)) : (order == 1 ? 9.0 : 200.0);
            float n = streams(r, angle, log2(max(1.0, 430.0 * pixel * lens.x / r * squeeze)), wisps);
            float s = (r - disk.x) / (disk.y - disk.x);
            float rim = smoothstep(0.0, 0.035, s) * (1.0 - smoothstep(0.42, 1.0, s + (wisps - 0.5) * 0.38));
            float body = smoothstep(0.30, 0.74, n + 0.20 * (1.0 - s));
            // Thin-disk temperature: hot inside, zero torque at the inner edge.
            float heat = pow(disk.x / r, 0.75) * pow(max(1.0 - sqrt(disk.x / (r + 0.35)), 0.0), 0.25) * 2.05;
            float g = sqrt(1.0 - 1.5 / r) / (1.0 - orbit(r) * lz);
            float tone = heat * g;
            float glow = pow(heat, 2.6) * pow(g, 2.7);
            vec3 tint = mix(cool, warm, smoothstep(0.28, 0.85, tone));
            tint = mix(tint, hot, smoothstep(0.85, 1.75, tone));
            float density = rim * mix(0.10, 1.0, body);
            vec3 light = tint * glow * density * (0.35 + 1.25 * n * n);
            for (int i = 0; i < 6; i++) {
                vec4 c = clumps[i];
                if (c.w <= 0.0) continue;
                float dr = (r - c.x) / (0.32 + 0.35 * c.z);
                // Older clumps trail along their orbit, inner edge leading.
                float da = mod(angle - c.y + (r - c.x) * c.z * 0.9 + PI, TURN) - PI;
                float along = da * c.x / (0.45 + 5.0 * c.z);
                light += mix(warm, hot, 0.75) * exp(-dr * dr - along * along) * c.w * pow(g, 2.0);
            }
            return vec4(light, clamp(density * 0.93, 0.0, 1.0));
        }

        float hash (vec3 p) {
            p = fract(p * 0.1031);
            p += dot(p, p.zyx + 31.32);
            return fract((p.x + p.y) * p.z);
        }

        // Stars on the faces of a cube around the scene.
        vec3 heavens (vec3 d, float blur) {
            vec3 a = abs(d);
            float face = a.x > a.y && a.x > a.z ? 0.0 : (a.y > a.z ? 1.0 : 2.0);
            vec3 q = face == 0.0 ? d.yzx : (face == 1.0 ? d.zxy : d);
            vec2 at = q.xy / abs(q.z);
            face = face * 2.0 + step(0.0, q.z);
            vec3 sum = vec3(0.0);
            float size = 34.0;
            for (int layer = 0; layer < 2; layer++) {
                vec2 grid = at * size;
                vec2 cell = floor(grid);
                vec3 id = vec3(cell + 200.0, face + 9.0 * float(layer) + 3.0);
                float pick = hash(id);
                if (pick > 0.84) {
                    float bright = pow((pick - 0.84) / 0.16, 9.0);
                    vec2 f = fract(grid) - 0.5 - (vec2(hash(id + 17.0), hash(id + 41.0)) - 0.5) * 0.7;
                    // Never narrower than a pixel; light spreads instead.
                    float wide = max(0.020 + 0.016 * bright, blur * size * 0.62);
                    float keep = (0.026 * 0.026) / (wide * wide);
                    vec3 tone = mix(vec3(1.0, 0.80, 0.62), vec3(0.70, 0.84, 1.0), hash(id + 5.0));
                    sum += tone * (0.05 + 3.2 * bright) * min(1.0, keep * 2.2) * exp(-dot(f, f) / (wide * wide));
                }
                size *= 2.3;
            }
            // A dim band of unresolved stars, there to show the space being bent.
            float band = exp(-pow(dot(d, normalize(vec3(0.35, 0.85, 0.30))) * 3.2, 2.0));
            vec2 sweep = vec2(atan(d.z, d.x) / TURN, d.y * 0.5);
            float cloud = textureLod(noise, sweep * vec2(1.0, 1.4) + 0.3, 1.0).w * textureLod(noise, sweep * vec2(3.0, 2.0), 1.0).y;
            return sum + space * 0.6 * band * smoothstep(0.10, 0.46, cloud);
        }

        float column (float angle) {
            float edge = lens.y;
            return angle < edge ? 0.5 - 0.5 * sqrt(max(0.0, 1.0 - angle / edge))
                : 0.5 + 0.5 * sqrt(clamp((angle - edge) / (lens.z - edge), 0.0, 1.0));
        }

        vec3 lookAlong (vec2 p) {
            vec3 ray = normalize(-eye + right * p.x + up * p.y);
            // The path's plane: from the hole to the eye, then towards the ray.
            vec3 side = ray + eye * dot(ray, -eye);
            float sine = length(side);
            float angle = atan(sine, dot(ray, -eye));
            side = sine > 1e-6 ? side / sine : right;
            float s = column(angle);
            // Angular momentum, about the axis the gas turns on, of light flying
            // to the eye: positive where the gas comes towards the viewer.
            float b = lens.x * sine / sqrt(1.0 - 1.0 / lens.x);
            float lz = b * dot(cross(eye, -side), spin);

            // First crossing of the plane y = 0, then every half turn after it.
            float psi = atan(-eye.y, side.y);
            if (psi < 0.0) psi += PI;
            float escape = texture(paths, vec2(s, 0.5)).y;
            float through = 1.0;
            vec3 light = vec3(0.0);
            for (int i = 0; i < 3; i++) {
                float at = psi + float(i) * PI;
                if (at > lens.w || (escape > 0.0 && at > escape)) break;
                float u = texture(paths, vec2(s, (at / lens.w * 383.0 + 0.5) / 384.0)).x;
                if (u >= 1.0) break;
                if (u <= 0.0) continue;
                vec3 hit = eye * cos(at) + side * sin(at);
                vec4 g = gas(1.0 / u, atan(hit.z, hit.x) - disk.w, lz, i);
                light += g.rgb * through;
                through *= 1.0 - g.a;
            }
            if (escape > 0.0 && through > 0.01) {
                // How far the lens spreads one pixel across the sky, along and
                // around the path: stars there are drawn wider and fainter.
                float step_ = 0.002;
                float bent = texture(paths, vec2(column(angle + step_), 0.5)).y;
                float along = bent > 0.0 ? abs(bent - escape) / step_ : 60.0;
                float around = abs(sin(escape)) / max(sine, 1e-4);
                vec3 out_ = eye * cos(escape) + side * sin(escape);
                float calm = smoothstep(lens.y * 1.01, lens.y * 1.08, angle);
                light += heavens(out_, pixel * clamp(max(along, around), 1.0, 60.0)) * through * calm;
            }
            return min(light, vec3(40.0));
        }

        void main () {
            vec2 p = (uv - 0.5) * frameAt.xy;
            p.x -= frameAt.z;
            float scale = 2.0 * tan(fov * 0.5) / frameAt.w;
            p *= scale;
            // The photon rings are thinner than a pixel, so close to the shadow's
            // edge several rays across it are averaged. The disk's sharp inner
            // edge, a little further out, needs only four.
            float near = length(p) / tan(lens.y);
            float reach = 2.0 * pixel / tan(lens.y);
            if (near > 0.995 - reach && near < 1.015 + reach) {
                vec2 outward = normalize(p) * pixel / 12.0;
                vec3 sum = vec3(0.0);
                for (int i = 0; i < 12; i++) sum += lookAlong(p + outward * (float(i) - 5.5));
                color = vec4(sum / 12.0, 1.0);
            } else if (near > 0.94 && near < 1.10) {
                vec2 d = vec2(0.125, 0.375) * pixel;
                color = vec4(0.25 * (lookAlong(p + d) + lookAlong(p + vec2(-d.y, d.x))
                    + lookAlong(p - d) + lookAlong(p + vec2(d.y, -d.x))), 1.0);
            } else color = vec4(lookAlong(p), 1.0);
        }
    `;

    const DOWN = `
        uniform sampler2D image;
        uniform vec2 texel;
        uniform float first;
        out vec4 color;
        void main () {
            vec3 sum = texture(image, uv).rgb * 4.0;
            sum += texture(image, uv + texel * vec2(1.0, 1.0)).rgb;
            sum += texture(image, uv + texel * vec2(-1.0, 1.0)).rgb;
            sum += texture(image, uv + texel * vec2(1.0, -1.0)).rgb;
            sum += texture(image, uv + texel * vec2(-1.0, -1.0)).rgb;
            sum /= 8.0;
            // The first pass tames single hot pixels so the glow never sparkles.
            if (first > 0.5) sum /= 1.0 + 0.25 * max(sum.r, max(sum.g, sum.b));
            color = vec4(sum, 1.0);
        }
    `;
    const UP = `
        uniform sampler2D image;
        uniform vec2 texel;
        uniform float gain;
        out vec4 color;
        void main () {
            vec3 sum = vec3(0.0);
            sum += texture(image, uv + texel * vec2(-1.0, 0.0)).rgb * 2.0;
            sum += texture(image, uv + texel * vec2(1.0, 0.0)).rgb * 2.0;
            sum += texture(image, uv + texel * vec2(0.0, 1.0)).rgb * 2.0;
            sum += texture(image, uv + texel * vec2(0.0, -1.0)).rgb * 2.0;
            sum += texture(image, uv + texel * vec2(-1.0, 1.0)).rgb + texture(image, uv + texel * vec2(1.0, 1.0)).rgb;
            sum += texture(image, uv + texel * vec2(-1.0, -1.0)).rgb + texture(image, uv + texel * vec2(1.0, -1.0)).rgb;
            color = vec4(sum / 12.0 * gain, 1.0);
        }
    `;
    const FINISH = `
        uniform sampler2D image;
        uniform sampler2D bloom;
        uniform float exposure;
        uniform float grain;
        out vec4 color;
        float hash (vec2 p) {
            vec3 q = fract(vec3(p.xyx) * 0.1031);
            q += dot(q, q.yzx + 33.33);
            return fract((q.x + q.y) * q.z);
        }
        void main () {
            vec3 c = texture(image, uv).rgb + texture(bloom, uv).rgb * 0.075;
            c *= exposure;
            c = clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
            c = pow(c, vec3(1.0 / 2.2));
            c += (hash(gl_FragCoord.xy + grain * 61.0) - 0.5) / 255.0;
            color = vec4(c, 1.0);
        }
    `;

    // Linear light: the disk from its cool rim to its hot inner edge.
    const PALETTES = {
        'amber-ember': { cool: [0.62, 0.115, 0.022], warm: [1.0, 0.40, 0.105], hot: [1.0, 0.80, 0.52], space: [0.010, 0.012, 0.022] },
        'aurora': { cool: [0.12, 0.09, 0.52], warm: [0.06, 0.50, 0.66], hot: [0.62, 1.0, 0.94], space: [0.008, 0.014, 0.024] },
        'rose-dusk': { cool: [0.42, 0.040, 0.16], warm: [0.95, 0.24, 0.36], hot: [1.0, 0.74, 0.76], space: [0.014, 0.009, 0.020] },
        'moonlit-silver': { cool: [0.17, 0.20, 0.28], warm: [0.48, 0.54, 0.66], hot: [0.94, 0.97, 1.0], space: [0.010, 0.012, 0.017] },
    };

    EventHorizon.createDisplay = function (gpu) {
        const { gl } = gpu;
        const { VIEW, DISK, SPIN, CLUMPS, CLUMP_LIFE } = EventHorizon.controller;
        const noiseProgram = gpu.program(NOISE);
        const sceneProgram = gpu.program(SCENE);
        const down = gpu.program(DOWN), up = gpu.program(UP), finish = gpu.program(FINISH);
        if (gpu.broken) return null;

        const table = EventHorizon.geodesics.createTable(VIEW.distance);
        const paths = { texture: gl.createTexture() };
        gl.bindTexture(gl.TEXTURE_2D, paths.texture);
        for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
            gl.texParameteri(gl.TEXTURE_2D, name, value);
        // Half floats would shake the stars by a pixel or two.
        const format = gl.getExtension('OES_texture_float_linear') ? gl.RGBA32F : gl.RGBA16F;
        gl.texImage2D(gl.TEXTURE_2D, 0, format, table.width, table.height, 0, gl.RGBA, gl.FLOAT, table.data);

        const SIZE = 1024;
        const noise = { texture: gl.createTexture() };
        gl.bindTexture(gl.TEXTURE_2D, noise.texture);
        gl.texStorage2D(gl.TEXTURE_2D, 11, gl.RGBA8, SIZE, SIZE);
        for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
            [gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.REPEAT]])
            gl.texParameteri(gl.TEXTURE_2D, name, value);
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, noise.texture, 0);
        noiseProgram.use({});
        gpu.draw({ fbo, w: SIZE, h: SIZE });
        gl.deleteFramebuffer(fbo);
        noiseProgram.dispose();
        gl.bindTexture(gl.TEXTURE_2D, noise.texture);
        gl.generateMipmap(gl.TEXTURE_2D);

        let scene = null, chain = [];
        let tone = null;

        function resize (w, h, levels) {
            if (scene) [scene, ...chain].forEach(t => t.dispose());
            scene = gpu.target(w, h);
            chain = [];
            // At least one level, even while a host reports a tiny page.
            for (let i = 0; i === 0 || (i < levels && Math.min(w, h) >> (i + 1) >= 4); i++)
                chain.push(gpu.target(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))));
        }

        function glow () {
            let source = scene;
            chain.forEach((dest, i) => {
                down.use({ image: source, texel: [1 / source.w, 1 / source.h], first: i ? 0 : 1 });
                gpu.draw(dest);
                source = dest;
            });
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            for (let i = chain.length - 2; i >= 0; i--) {
                const wider = chain[i + 1];
                up.use({ image: wider, texel: [1 / wider.w, 1 / wider.h], gain: 0.95 });
                gpu.draw(chain[i]);
            }
            gl.disable(gl.BLEND);
        }

        // Switches fade over about a second and a half.
        function toneFor (id, dt) {
            const target = PALETTES[id] || PALETTES['amber-ember'];
            if (!tone) tone = JSON.parse(JSON.stringify(target));
            const k = 1 - Math.exp(-dt * 2);
            for (const role of Object.keys(target))
                tone[role] = tone[role].map((v, i) => v + (target[role][i] - v) * k);
            return tone;
        }

        function draw (frame, framing, aspect) {
            const { tilt, roll, turn } = frame.camera;
            const eye = [0, Math.sin(tilt), -Math.cos(tilt)];
            const flat = [1, 0, 0];
            const lifted = [0, Math.cos(tilt), Math.sin(tilt)];
            const c = Math.cos(roll), s = Math.sin(roll);
            const right = flat.map((v, i) => v * c + lifted[i] * -s);
            const upward = flat.map((v, i) => v * s + lifted[i] * c);
            const packed = new Float32Array(CLUMPS * 4);
            frame.clumps.forEach((clump, i) => {
                const age = clump.age / CLUMP_LIFE;
                const bright = 9 * Math.min(1, clump.age / 0.35) * Math.pow(1 - age, 1.8) / (1 + 5 * age);
                packed.set([clump.radius, clump.angle, age * 1.4, bright], i * 4);
            });
            const short = Math.min(1, aspect);
            const colours = toneFor(frame.palette, frame.dt);
            sceneProgram.use({
                paths, noise,
                lens: [table.distance, table.edge, table.maxAngle, table.maxPsi],
                frameAt: [aspect / short, 1 / short, framing.offset, framing.zoom],
                eye, spin: SPIN, right, up: upward,
                disk: [DISK.inner, DISK.outer, frame.time % 9000, turn % (2 * Math.PI)],
                cool: colours.cool, warm: colours.warm, hot: colours.hot, space: colours.space,
                fov: VIEW.fov, pixel: 2 * Math.tan(VIEW.fov / 2) / framing.zoom / Math.min(scene.w, scene.h),
                clumps: { array: packed },
            });
            gpu.draw(scene);
            glow();
            finish.use({ image: scene, bloom: chain[0], exposure: 0.95, grain: frame.time % 1 });
            gpu.draw(null);
        }

        return { resize, draw };
    };
    EventHorizon.PALETTE_IDS = Object.keys(PALETTES);
})(typeof window !== 'undefined' ? window : globalThis);

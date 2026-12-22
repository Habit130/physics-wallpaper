// Thunderhead: the final picture. Glides between two cloud images, colours
// them for the hour, adds stars, the Moon, lightning and the sea, and grades.

(function (root) {
    'use strict';
    const Thunderhead = root.Thunderhead = root.Thunderhead || {};

    const DISPLAY = Thunderhead.VIEW_GLSL + `
        uniform sampler2D from;
        uniform sampler2D to;
        uniform sampler2D flashA;
        uniform sampler2D flashB;
        uniform sampler2D boltA;
        uniform sampler2D boltB;
        uniform vec4 glowA;      // three emitters, visible channel
        uniform vec4 glowB;
        uniform vec4 glide;      // drift from the first image, to the second (km), blend, parallax
        uniform vec3 light;
        uniform vec3 sun;
        uniform vec3 zenith;
        uniform vec3 haze;
        uniform vec3 ambient;
        uniform vec3 bolt;
        uniform vec4 moon;       // visible, phase angle, stars, exposure
        uniform vec4 ripples[8]; // water x, z, age, strength
        uniform float time;    // wraps; rates below are multiples of 0.01
        out vec4 color;

        float hash (vec2 p) {
            vec3 q = fract(vec3(p.xyx) * 0.1031);
            q += dot(q, q.yzx + 33.33);
            return fract((q.x + q.y) * q.z);
        }

        vec3 sky (vec3 ray) {
            vec3 c = mix(haze, zenith, 1.0 - exp(-max(ray.y, 0.0) * 5.0));
            float mu = max(dot(ray, light), 0.0);
            return c + sun * (0.007 * pow(mu, 10.0) + 0.030 * pow(mu, 110.0));
        }

        vec3 stars (vec2 p) {
            vec2 grid = p * vec2(aspect.x, 1.0) * 210.0;
            vec2 cell = floor(grid);
            float pick = hash(cell);
            if (pick < 0.985) return vec3(0.0);
            float size = (pick - 0.985) / 0.015;
            vec2 d = fract(grid) - 0.5 - (vec2(hash(cell + 7.1), hash(cell + 3.7)) - 0.5) * 0.6;
            float twinkle = 0.86 + 0.14 * sin(time * floor(70.0 + 190.0 * hash(cell + 1.3)) * 0.01 + 40.0 * pick);
            vec3 tone = mix(vec3(1.0, 0.86, 0.72), vec3(0.72, 0.85, 1.0), hash(cell + 9.2));
            return tone * (0.02 + 0.75 * size * size * size * size) * exp(-dot(d, d) * 55.0) * twinkle
                * smoothstep(0.02, 0.32, p.y - horizon);
        }

        // The real phase tonight, with a trace of earthshine. Drawn round on
        // the screen, whatever the lens would do to it.
        vec3 moonDisc (vec2 p) {
            const float RADIUS = 0.0135;
            float scale = 2.0 * tan(fov * 0.5);
            vec2 centre = vec2(light.x / light.z / (scale * aspect.x) + 0.5, light.y / light.z / scale + horizon);
            vec2 d = (p - centre) * vec2(aspect.x, 1.0) / RADIUS;
            float r = length(d);
            if (r > 1.15) return vec3(0.0);
            vec3 n = vec3(d, sqrt(max(0.0, 1.0 - r * r)));
            float lit = smoothstep(-0.06, 0.16, dot(n, vec3(sin(moon.y), 0.0, -cos(moon.y))));
            float mare = 0.80 + 0.20 * sin(d.x * 4.1 + 1.0) * sin(d.y * 3.3 + d.x * 1.7);
            return sun * (0.035 + 1.25 * lit * mare) * (1.0 - smoothstep(0.92, 1.04, r));
        }

        // One cloud image, moved along the wind to the present moment.
        vec4 cloudAt (sampler2D image, vec2 p, vec2 travel) {
            vec2 q = toImage(p);
            float far = texture(image, q).w;
            float scale = 2.0 * tan(fov * 0.5) * far;
            q -= travel / (vec2(aspect.x, 1.0) * scale) / (1.0 + 2.0 * OVERSCAN);
            return texture(image, q);
        }

        vec3 scene (vec2 p) {
            // Nearer clouds slip further than far ones as the pointer moves.
            float far = texture(to, toImage(p)).w;
            p.x += glide.w * (1.0 / far - 1.0 / 95.0);
            const vec2 WIND = vec2(1.0, 3.2);
            vec4 cloud = mix(cloudAt(from, p, WIND * glide.x), cloudAt(to, p, WIND * -glide.y), glide.z);
            vec3 ray = rayAt(p);
            vec3 back = sky(ray);
            if (cloud.z > 0.01) {
                if (moon.z > 0.0) back += stars(p) * moon.z;
                if (moon.x > 0.0) back += moonDisc(p);
            }
            vec2 q = toImage(p);
            vec3 body = cloud.x * sun + cloud.y * ambient;
            // Distance fades the cloud into the haze, but lightning cuts through.
            float fade = 1.0 - exp(-max(cloud.w - 8.0, 0.0) / 70.0);
            body = mix(body, sky(vec3(ray.x, 0.03, ray.z)) * (1.0 - cloud.z), fade * 0.75);
            vec3 c = back * cloud.z + body;
            if (glowA.x + glowA.y + glowA.z > 0.0) {
                c += bolt * 1.5 * dot(texture(flashA, q).rgb, glowA.rgb);
                vec2 line = texture(boltA, q).xy * glowA.w;
                c += (bolt * 0.4 + 0.5) * line.x * 6.0 + bolt * line.y * 0.32;
                c += bolt * 0.012 * dot(glowA.rgb, vec3(1.0)) * exp(-max(ray.y, 0.0) * 6.0);
            }
            if (glowB.x + glowB.y + glowB.z > 0.0) {
                c += bolt * 1.5 * dot(texture(flashB, q).rgb, glowB.rgb);
                vec2 line = texture(boltB, q).xy * glowB.w;
                c += (bolt * 0.4 + 0.5) * line.x * 6.0 + bolt * line.y * 0.32;
                c += bolt * 0.012 * dot(glowB.rgb, vec3(1.0)) * exp(-max(ray.y, 0.0) * 6.0);
            }
            return c;
        }

        vec3 sea (vec2 p) {
            float below = horizon - p.y;
            float depth = 1.2 / (below + 0.0015);
            vec2 w = vec2((p.x - 0.5) * aspect.x * depth, depth);
            // Swell plus chop. Waves finer than a pixel fade out with distance.
            vec2 slope = vec2(0.0);
            float size = 1.0, wave = 0.85;
            for (int i = 0; i < 6; i++) {
                float turn = float(i) * 2.4 + 0.7;
                vec2 way = vec2(cos(turn), sin(turn));
                float near = 1.0 / (1.0 + depth * wave * 0.055);
                slope += way * cos(dot(w, way) * wave + time * (0.45 + 0.32 * float(i))) * size * near;
                wave *= 1.72;
                size *= 0.74;
            }
            for (int i = 0; i < 8; i++) {
                vec4 r = ripples[i];
                if (r.w <= 0.0) continue;
                vec2 d = w - r.xy;
                float far = length(d) + 1e-3;
                float front = far - 1.25 * r.z;
                float ring = cos(front * 7.0) * exp(-front * front * 3.0) * exp(-r.z * 0.75) * r.w;
                slope += d / far * ring * 2.6;
            }
            float reachUp = below * (1.04 + 0.065 * slope.y);
            vec2 mirror = vec2(p.x + slope.x * below * 0.026, horizon + max(reachUp, 0.0) + 0.003);
            vec3 c = vec3(0.0);
            // Unresolved chop smears a reflection upwards.
            float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            for (int i = 0; i < 4; i++)
                c += scene(vec2(mirror.x, min(mirror.y + (float(i) + jitter) * below * 0.15, 0.99))) * (0.34 - 0.06 * float(i));
            float grazing = mix(0.80, 0.22, smoothstep(0.0, 0.17, below)) * (1.0 + 0.10 * slope.y);
            return c * grazing + haze * 0.05 + zenith * 0.12;
        }

        vec3 film (vec3 x) {
            return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
        }

        void main () {
            vec3 c = uv.y > horizon ? scene(uv) : sea(uv);
            // A breath of mist hides the join between sea and sky.
            float line = (uv.y - horizon) * 150.0;
            c = mix(c, haze * 0.9, 0.45 * exp(-line * line));
            c = pow(film(c * moon.w), vec3(1.0 / 2.2));
            c += (hash(gl_FragCoord.xy + fract(time) * 61.0) - 0.5) / 255.0;
            color = vec4(c, 1.0);
        }
    `;

    Thunderhead.createDisplay = function (gpu) {
        const program = gpu.program(DISPLAY);
        const { VIEW, RIPPLES } = Thunderhead.controller;
        const ripples = new Float32Array(RIPPLES * 4);
        const DARK = [0, 0, 0, 0];

        return function display (images, frame, look, scene) {
            ripples.fill(0);
            frame.ripples.forEach((r, i) => ripples.set([r.x, r.z, r.age, r.strength], i * 4));
            const glow = slot => {
                const flash = frame.flashes.find(f => f.slot === slot && f.ready >= 1);
                return flash ? [...flash.light, flash.line] : DARK;
            };
            const { key } = frame;
            const travel = Thunderhead.weather.DRIFT * (key.to - key.from);
            program.use({
                from: images.from, to: images.to,
                flashA: images.flashes[0], flashB: images.flashes[1],
                boltA: images.bolts[0], boltB: images.bolts[1],
                glowA: glow(0), glowB: glow(1),
                glide: [travel * key.phase, travel * (1 - key.phase), key.phase, frame.pan * 0.12],
                light: look.light, sun: look.sun, zenith: look.zenith, haze: look.horizon,
                ambient: look.ambient, bolt: look.bolt,
                moon: [look.moon, scene.moonPhase * 2 * Math.PI, look.stars, look.exposure],
                ripples: { array: ripples },
                aspect: [scene.aspect, 1], horizon: VIEW.horizon, fov: VIEW.fov, time: frame.time,
            });
            gpu.draw(null);
        };
    };
})(typeof window !== 'undefined' ? window : globalThis);

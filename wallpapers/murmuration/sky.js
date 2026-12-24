// Murmuration: evening sky and land behind the birds.

(function (root) {
    'use strict';

    const Murmuration = root.Murmuration = root.Murmuration || {};

    // top, middle, low and glow colour the sky from the zenith to the sun;
    // land is the nearest ground, bird the flock.
    const PALETTES = {
        'amber': { top: [0.29, 0.36, 0.50], middle: [0.80, 0.60, 0.49], low: [0.99, 0.72, 0.38], glow: [1.00, 0.86, 0.55], cloud: [0.94, 0.52, 0.34], land: [0.105, 0.075, 0.085], bird: [0.10, 0.075, 0.09] },
        'rose': { top: [0.36, 0.34, 0.53], middle: [0.80, 0.56, 0.66], low: [0.98, 0.72, 0.68], glow: [1.00, 0.86, 0.76], cloud: [0.93, 0.50, 0.56], land: [0.12, 0.08, 0.13], bird: [0.13, 0.08, 0.14] },
        'blue-hour': { top: [0.075, 0.125, 0.27], middle: [0.20, 0.33, 0.54], low: [0.60, 0.66, 0.74], glow: [0.93, 0.76, 0.62], cloud: [0.36, 0.42, 0.60], land: [0.025, 0.04, 0.085], bird: [0.02, 0.03, 0.07] },
        'mist': { top: [0.80, 0.825, 0.83], middle: [0.87, 0.875, 0.865], low: [0.94, 0.93, 0.90], glow: [1.00, 0.98, 0.93], cloud: [0.80, 0.81, 0.82], land: [0.36, 0.39, 0.41], bird: [0.19, 0.21, 0.23] },
    };
    const KEYS = Object.keys(PALETTES.amber);
    const HORIZON = { lake: 0.2, hills: 0.1, reeds: 0.2 };

    const NOISE = `
        // Repeats every 256, so offsets may wrap there without a jump.
        float hash (vec2 p) { return fract(sin(dot(mod(p, 256.0), vec2(127.1, 311.7))) * 43758.5453); }
        float noise (vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
        }
        float fbm (vec2 p) {
            float sum = 0.0, size = 0.5;
            for (int i = 0; i < 5; i++) { sum += size * noise(p); p = p * 2.03 + 17.3; size *= 0.5; }
            return sum;
        }
    `;

    // The sky alone, from the horizon up. All of it is soft and slow, so a
    // small image redrawn now and then is enough.
    const CLOUDS = `
        uniform float aspect, drift;
        uniform vec3 top, middle, low, glow, cloud;
        out vec4 result;
        ${NOISE}
        void main () {
            // In screen heights: x from the middle, y above the horizon.
            vec2 p = vec2((uv.x - 0.5) * aspect, uv.y);
            float h = clamp(p.y / 0.85, 0.0, 1.0);
            vec3 color = mix(low, middle, smoothstep(0.0, 0.42, h));
            color = mix(color, top, smoothstep(0.25, 1.0, h));
            float near = length((p - vec2(0.32, 0.035)) * vec2(0.55, 1.0));     // to the sun
            color = mix(color, glow, 0.85 * exp(-near * 5.5));
            // Long thin streaks, brighter and warmer towards the sun.
            vec2 q = vec2(p.x * 1.1 + drift, p.y * 5.5 - p.x * 0.35) + 3.7;
            float streak = smoothstep(0.50, 0.80, fbm(q + 0.8 * fbm(q * 0.7 + 4.0)));
            color = mix(color, mix(cloud, glow, 0.55 * exp(-near * 3.0)), streak * 0.55 * smoothstep(0.03, 0.2, h) * (1.0 - 0.5 * h));
            result = vec4(color, 1.0);
        }
    `;

    // Outlines of the land, one height per column: the far shore, then three
    // ranges of hills from back to front. They never change.
    const RIDGES = `
        uniform float aspect;
        out vec4 result;
        ${NOISE}
        float ridge (float x, float scale, float offset) {
            return fbm(vec2(x * scale + offset + 3.7, offset));
        }
        void main () {
            float x = (uv.x - 0.5) * aspect;
            vec3 range;
            for (int i = 0; i < 3; i++) {
                float k = float(i);
                range[i] = 0.085 - 0.062 * k + (0.10 - 0.012 * k) * (ridge(x, 1.5 + 0.5 * k, 21.0 + 13.0 * k) - 0.35)
                    + (0.0015 + 0.003 * k) * fbm(vec2(x * (150.0 - 40.0 * k), k));
            }
            result = vec4(0.012 + 0.05 * ridge(x, 1.7, 3.0) + 0.004 * ridge(x, 30.0, 9.0), range);
        }
    `;

    const LAND = `
        uniform sampler2D clouds, ridges;
        uniform float aspect, horizon, hills, reeds, sway, pixel;
        uniform vec2 ripples;
        uniform vec3 low, glow, land;
        out vec4 result;
        ${NOISE}
        void main () {
            vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - horizon);
            vec4 up = texelFetch(ridges, ivec2(gl_FragCoord.x, 0), 0);
            vec3 color, haze = mix(land, low, 0.62);
            float edge = 0.7 * pixel;
            if (hills > 0.5) {
                color = texture(clouds, vec2(uv.x, p.y)).rgb;
                color = mix(color, haze, smoothstep(edge, -edge, p.y - up.x - 0.05));
                for (int i = 0; i < 3; i++)
                    color = mix(color, mix(land, low, 0.42 - 0.2 * float(i)), smoothstep(edge, -edge, p.y - up[i + 1]));
            } else if (p.y >= 0.0) {
                color = mix(texture(clouds, vec2(uv.x, p.y)).rgb, haze, smoothstep(edge, -edge, p.y - up.x));
            } else {
                // Still water: the sky upside down, broken by low ripples.
                float deep = -p.y, near = deep / horizon;
                float ripple = noise(vec2(p.x * 9.0 / (0.25 + near), 26.0 * log(0.04 + near) + ripples.x)) - 0.5;
                float fine = noise(vec2(p.x * 40.0 / (0.3 + near), 70.0 * log(0.05 + near) + ripples.y)) - 0.5;
                float above = 2.1 * max(deep * (1.15 + 0.9 * ripple * near) + 0.02 * fine * near, 0.0);
                color = texture(clouds, vec2(uv.x + 0.01 * ripple / aspect, above)).rgb;
                color = mix(color, haze, smoothstep(0.006, -0.006, above - up.x));
                color = color * mix(vec3(0.93), vec3(0.66, 0.70, 0.78), near) + 0.05 * fine * glow;
            }
            if (reeds > 0.5 && uv.y < 0.29) {
                float cover = 0.0;
                for (int layer = 0; layer < 3; layer++) {
                    float k = float(layer), size = 0.0075 + 0.003 * k, id0 = floor(p.x / size + k * 0.37);
                    float reach = ceil(0.03 / size);      // blades that can lean this far
                    for (float o = -reach; o <= reach; o++) {
                        float id = id0 + o, r = hash(vec2(id, 7.0 + k)), s = hash(vec2(id, 31.0 + k));
                        float tall = 0.05 + 0.13 * r + 0.035 * k;
                        if (uv.y > 1.15 * tall) continue;
                        tall *= 0.25 + 0.9 * smoothstep(0.32, 0.62, noise(vec2(id * size * 2.1 + k * 5.0 + 3.7, 3.0)));
                        float t = uv.y / tall;
                        if (t > 1.0) continue;
                        float lean = 0.006 * sin(sway + id * 0.13 + 3.0 * s) + (s - 0.5) * 0.046;
                        float x = (id + 0.5 + 0.8 * (s - 0.5) - k * 0.37) * size + lean * t * t;
                        float head = r > 0.45 ? 0.0021 * smoothstep(0.72, 0.8, t) * smoothstep(1.0, 0.93, t) : 0.0;
                        cover = max(cover, smoothstep(pixel, -pixel, abs(p.x - x) - 0.0012 * (1.0 - 0.75 * t) - head));
                    }
                }
                color = mix(color, land, cover);
            }
            result = vec4(color + (hash(gl_FragCoord.xy) - 0.5) / 128.0, 1.0);
        }
    `;
    const CLOUD_SHARE = 1 / 4;     // of the screen's pixels each way
    const CLOUD_STEP = 0.0004;     // drift between two redraws, well under a pixel of the small image

    function blend (from, to, k) {
        const mixed = {};
        for (const key of KEYS) mixed[key] = from[key].map((v, i) => v + (to[key][i] - v) * k);
        return mixed;
    }

    Murmuration.createSky = function (gpu) {
        const { gl } = gpu;
        const cloudy = gpu.program(CLOUDS), ridgy = gpu.program(RIDGES), show = gpu.program(LAND);
        let clouds = null, ridges = null, width = 0, height = 0, drawn = null, colours = null;

        function resize (aspect) {
            if (width === gl.drawingBufferWidth && height === gl.drawingBufferHeight) return;
            width = gl.drawingBufferWidth;
            height = gl.drawingBufferHeight;
            if (clouds) [clouds, ridges].forEach(each => each.dispose());
            clouds = gpu.target(Math.ceil(width * CLOUD_SHARE), Math.ceil(height * CLOUD_SHARE));
            ridges = gpu.target(width, 1, gl.RGBA32F, gl.NEAREST);
            ridgy.use({ aspect });
            gpu.draw(ridges);
            drawn = null;
        }

        function draw (landscape, palette, aspect, time) {
            resize(aspect);
            // The clouds drift to and fro over three hours, so they never jump.
            const drift = 3 * Math.sin(2 * Math.PI * time / 11800);
            if (drawn === null || palette !== colours || Math.abs(drift - drawn) > CLOUD_STEP) {
                cloudy.use(Object.assign({ aspect, drift }, palette));
                gpu.draw(clouds);
                drawn = drift;
                colours = palette;
            }
            show.use(Object.assign({ clouds, ridges, aspect, horizon: HORIZON[landscape], pixel: 1 / height,
                hills: landscape === 'hills' ? 1 : 0, reeds: landscape === 'reeds' ? 1 : 0,
                ripples: [time * 0.25 % 256, 256 - time * 0.5 % 256], sway: time * 0.7 % (2 * Math.PI) }, palette));
            gpu.draw(null);
        }
        return { draw };
    };
    Murmuration.sky = { PALETTES, HORIZON, blend };
})(window);

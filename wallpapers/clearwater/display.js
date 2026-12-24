// Clearwater: what an eye looking straight down sees. The surface bends the view
// of the floor, the water tints it by depth, and the sky and sun reflect off
// the top.

(function (root) {
    'use strict';

    const Clearwater = root.Clearwater = root.Clearwater || {};

    // sun: light on the floor. shade: light where the sun does not focus.
    // absorb: how fast each colour fades with depth. haze: scattered light.
    const PALETTES = {
        'lagoon': { sun: [1.22, 1.06, 0.84], shade: [0.26, 0.36, 0.42], absorb: [1.25, 0.16, 0.14], haze: [0.00, 0.17, 0.24], sky: [0.75, 0.90, 1.0] },
        'emerald': { sun: [1.18, 1.10, 0.80], shade: [0.26, 0.36, 0.30], absorb: [1.7, 0.30, 0.62], haze: [0.00, 0.15, 0.11], sky: [0.80, 0.95, 0.88] },
        'sunset': { sun: [1.35, 0.74, 0.40], shade: [0.34, 0.24, 0.36], absorb: [0.5, 0.95, 0.75], haze: [0.16, 0.05, 0.12], sky: [1.0, 0.66, 0.52] },
        'moonlit-silver': { sun: [0.52, 0.62, 0.78], shade: [0.055, 0.075, 0.12], absorb: [1.7, 0.75, 0.42], haze: [0.012, 0.035, 0.075], sky: [0.42, 0.52, 0.70] },
    };
    const KEYS = Object.keys(PALETTES.lagoon);
    const FADE_SECONDS = 1.5;

    const SHOW = `
        uniform sampler2D surface;
        uniform sampler2D light;
        uniform sampler2D ground;
        uniform vec2 screen;     // screen size in shorter sides
        uniform vec2 span;
        uniform vec2 pixel;      // one floor texel
        uniform vec4 water;      // margin, bend, depth, sun height term
        uniform vec3 sun, shade, absorb, haze, sky;
        uniform float grain;
        out vec4 result;
        float sunlight (vec2 at) {
            // Nine bilinear taps, a tent about five texels wide.
            vec2 t = 1.4 / vec2(textureSize(light, 0));
            float sum = 0.0;
            for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++)
                sum += float((2 - x * x) * (2 - y * y)) * texture(light, at + t * vec2(x, y)).x;
            return sum / 16.0;
        }
        void main () {
            vec2 p = uv * screen;
            vec2 slope = texture(surface, (p + water.x) / span).xy;
            // The floor under this pixel, displaced by refraction.
            vec2 q = p - water.y * slope;
            vec2 at = (q + water.x) / span;
            vec4 floorTexel = texture(ground, at);
            vec2 rise = vec2(texture(ground, at + vec2(pixel.x, 0.0)).a - texture(ground, at - vec2(pixel.x, 0.0)).a,
                texture(ground, at + vec2(0.0, pixel.y)).a - texture(ground, at - vec2(0.0, pixel.y)).a) / (2.0 * pixel * span);
            vec3 n = normalize(vec3(-rise, 1.0));
            float facing = max(dot(n, normalize(vec3(-0.5, 0.55, 0.9))), 0.0) / 0.77;
            // Red focuses slightly shorter than blue: thin coloured fringes.
            vec2 fringe = 0.012 * water.y * slope / span;
            vec3 focus = vec3(sunlight(at + fringe), sunlight(at), sunlight(at - fringe));
            vec3 lit = floorTexel.rgb * (shade + sun * (0.12 + 0.5 * focus)) * mix(1.0, facing, 0.85);
            vec3 pass = exp(-absorb * water.z);
            vec3 color = lit * pass + haze * (1.0 - exp(-1.6 * water.z)) * (0.8 + 0.25 * focus.g);
            // Reflection: two percent of the sky head-on, more on steep faces.
            float steep = dot(slope, slope);
            float mirror = 0.02 + 0.55 * steep / (1.0 + steep);
            color = mix(color, sky, mirror * 0.55);
            float glint = pow(max(1.0 - length(slope - vec2(-0.40, 0.44)) * 4.0, 0.0), 4.0);
            color += sun * glint;
            // Filmic shoulder: bright lines roll off instead of clipping.
            color = pow(1.0 - exp(-1.55 * color), vec3(1.0 / 1.45));
            float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)) + grain));
            result = vec4(color + (dither - 0.5) / 255.0, 1.0);
        }
    `;

    function blend (from, to, k) {
        const mixed = {};
        for (const key of KEYS) mixed[key] = from[key].map((v, i) => v + (to[key][i] - v) * k);
        return mixed;
    }

    Clearwater.createDisplay = function (gpu) {
        const show = gpu.program(SHOW);
        const water = Clearwater.createWater(gpu), ground = Clearwater.createFloor(gpu);
        const paletteFor = root.WallpaperShell.createPaletteFader({ byId: PALETTES, blend }, 'lagoon', FADE_SECONDS);
        let depth = null, w = 1, h = 1;

        function resize (width, height, grid) {
            w = width; h = height;
            water.resize(w / h, grid);
        }

        function draw (frame) {
            const { settings } = frame;
            const wanted = settings.water_depth / 100;
            depth = depth === null ? wanted : depth + (wanted - depth) * (1 - Math.exp(-frame.dt / 0.5));
            // Rays bend by (1 - 1/1.33) of the slope over the depth.
            const bend = 0.25 * (0.28 + 0.72 * depth);
            // The sun stands about 40 degrees off vertical, 29 under water.
            const reach = 0.55 * (0.3 + 0.7 * depth);
            water.advance(frame, bend, [-0.5 * reach, 0.55 * reach]);
            const screen = [Math.max(1, w / h), Math.max(1, h / w)], { span, MARGIN } = water;
            const texels = span.map((side, i) => Math.round(side / screen[i] * [w, h][i]));
            const bed = ground.draw(settings.pool_floor, texels[0], texels[1], span, [-MARGIN, -MARGIN]);
            show.use(Object.assign({
                surface: water.surface, light: water.light, ground: bed, screen, span,
                pixel: texels.map(n => 1 / n),
                water: [MARGIN, 0.6 * bend, 0.06 + 0.9 * depth, 0],
                grain: 0,
            }, paletteFor(settings.color_palette, frame.dt)));
            gpu.draw(null);
        }

        return { resize, draw };
    };
})(window);

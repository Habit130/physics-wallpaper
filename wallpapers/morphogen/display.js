// Morphogen: the pattern as a matte relief, like glazed clay under a low lamp.

(function (root) {
    'use strict';

    const Morphogen = root.Morphogen = root.Morphogen || {};

    // low and high: the sheet and the raised growth. edge: the rim between.
    const PALETTES = {
        'porcelain': { low: [0.905, 0.890, 0.860], high: [0.135, 0.260, 0.520], edge: [0.42, 0.56, 0.76], light: [1.00, 0.985, 0.96] },
        'terracotta': { low: [0.800, 0.420, 0.290], high: [0.955, 0.870, 0.760], edge: [0.90, 0.62, 0.46], light: [1.00, 0.96, 0.90] },
        'matcha': { low: [0.870, 0.880, 0.770], high: [0.360, 0.490, 0.300], edge: [0.62, 0.71, 0.50], light: [1.00, 0.99, 0.94] },
        'ink': { low: [0.945, 0.940, 0.925], high: [0.095, 0.095, 0.105], edge: [0.50, 0.49, 0.48], light: [1.00, 1.00, 1.00] },
    };
    const KEYS = Object.keys(PALETTES.porcelain);

    const SHOW = `
        uniform sampler2D sheet;     // height, slope x, slope y per cell
        uniform vec2 screen;         // screen size in shorter sides
        uniform vec2 span;
        uniform vec2 inset;
        uniform float relief;
        uniform vec3 low, high, edge, light;
        out vec4 result;
        // Cubic B-spline filtering from four bilinear taps: the cells vanish.
        vec3 smoothly (vec2 at) {
            vec2 size = vec2(textureSize(sheet, 0)), p = at * size - 0.5, i = floor(p), f = p - i;
            vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w3 = f * f * f / 6.0;
            vec2 w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w2 = 1.0 - w0 - w1 - w3;
            vec2 g0 = w0 + w1, g1 = w2 + w3;
            vec2 a = (i - 0.5 + w1 / g0) / size, b = (i + 1.5 + w3 / g1) / size;
            return g0.y * (g0.x * texture(sheet, a).xyz + g1.x * texture(sheet, vec2(b.x, a.y)).xyz)
                + g1.y * (g0.x * texture(sheet, vec2(a.x, b.y)).xyz + g1.x * texture(sheet, b).xyz);
        }
        float hash (vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main () {
            vec2 at = (uv * screen + inset) / span;
            vec2 cell = 1.0 / vec2(textureSize(sheet, 0));
            vec3 shape = smoothly(at);
            float h = shape.x;
            vec2 slope = shape.yz;
            // A flat-topped profile: walls are steep, tops nearly level.
            float body = smoothstep(0.09, 0.27, h);
            float steep = 6.0 * body * (1.0 - body) / 0.18;
            vec3 n = normalize(vec3(-slope * (4.0 + steep * 1.1) * relief, 1.0));
            vec3 sun = normalize(vec3(-0.55, 0.62, 0.78));
            float lit = max(dot(n, sun), 0.0) / sun.z;
            vec3 between = normalize(sun + vec3(0.0, 0.0, 1.0));
            float gloss = pow(max(dot(n, between), 0.0), 60.0) * 0.16 * relief;
            // Ground beside a wall sees less sky.
            float far = texture(sheet, at + sun.xy * cell * 3.2).x;
            float shadow = 1.0 - 0.34 * relief * (1.0 - body) * smoothstep(0.08, 0.3, far);
            vec3 color = mix(low, high, body);
            color = mix(color, edge, 0.55 * smoothstep(0.0, 0.5, body) * (1.0 - smoothstep(0.5, 1.0, body)));
            color *= light * mix(1.0, 0.42 + 0.58 * lit, 0.75) * shadow;
            color += gloss;
            float grain = hash(gl_FragCoord.xy) - 0.5;
            result = vec4(clamp(color, 0.0, 1.0) + grain * 0.012, 1.0);
        }
    `;

    function blend (from, to, k) {
        const mixed = {};
        for (const key of KEYS) mixed[key] = from[key].map((v, i) => v + (to[key][i] - v) * k);
        return mixed;
    }

    Morphogen.createDisplay = function (gpu) {
        const show = gpu.program(SHOW), medium = Morphogen.createMedium(gpu);
        const paletteFor = root.WallpaperShell.createPaletteFader({ byId: PALETTES, blend }, 'porcelain', 1.5);
        let relief = null;

        function draw (frame, aspect, starts) {
            const { settings } = frame;
            medium.size(aspect, settings.pattern_size, starts);
            if (frame.clear) medium.start(starts());
            medium.advance(frame);
            const wanted = settings.relief / 60;
            relief = relief === null ? wanted : relief + (wanted - relief) * (1 - Math.exp(-frame.dt / 0.4));
            const { span, relief: sheet, MARGIN } = medium;
            show.use(Object.assign({ sheet, screen: span.map(side => side - 2 * MARGIN), span, inset: [MARGIN, MARGIN], relief },
                paletteFor(settings.color_palette, frame.dt)));
            gpu.draw(null);
        }
        return { draw };
    };
})(window);

// Separatrix: the light of the edge plasma.
//
// A map of the poloidal plane, made once by following field lines on the GPU,
// tells where each point of the vessel lies on the turbulent plane. `inside`
// marches rays through the torus and adds up the line emission, as a camera at
// a port does; `section` paints the density of one poloidal cut.

(function (root) {
    'use strict';

    const Separatrix = root.Separatrix = root.Separatrix || {};
    const view = Separatrix.view;
    const { NX, NY, EDGE, CELL, TWIST, WALL, MAP, plasma } = view;
    const f = value => { const s = Number(value).toPrecision(9); return /[.e]/.test(s) ? s : s + '.0'; };
    const v2 = a => `vec2(${a.map(f).join(', ')})`;

    // Emission lines of the gas at the edge. far: thin outer plasma and the
    // divertor; line: the bright layer; hot: just inside it. wall: lit tiles.
    const PALETTES = {
        // Balmer alpha, with the blue of beta and gamma where it is hotter.
        'deuterium': { far: [1.00, 0.10, 0.24], line: [1.00, 0.27, 0.50], hot: [0.46, 0.38, 1.00], wall: [0.90, 0.62, 0.78] },
        // Singly ionised lithium at 548.5 nm, neutral lithium red outside it.
        'lithium': { far: [1.00, 0.20, 0.12], line: [0.20, 1.00, 0.36], hot: [0.18, 0.72, 0.86], wall: [0.62, 0.92, 0.74] },
        // Neutral helium at 587.6 nm, ionised helium at 468.6 nm inside it.
        'helium': { far: [1.00, 0.30, 0.08], line: [1.00, 0.62, 0.24], hot: [0.22, 0.42, 1.00], wall: [0.95, 0.84, 0.68] },
        // False colour, as an infrared camera is shown.
        'thermal': { far: [0.62, 0.10, 0.36], line: [1.00, 0.52, 0.12], hot: [1.00, 0.88, 0.52], wall: [0.70, 0.50, 0.62] },
    };
    const KEYS = Object.keys(PALETTES.deuterium);

    const PLACE = `
        const vec4 MAP = vec4(${MAP.map(f).join(', ')});
        vec2 onMap (vec2 at) { return (at - MAP.xy) / MAP.zw; }
    `;

    // Follows the field line through every point of the poloidal plane back to
    // the outer midplane, exactly as view.js does for the pointer.
    const FOLLOW = PLACE + plasma.glsl + `
        uniform vec4 wall[${WALL.length}];
        uniform float part;
        out vec4 result;
        const vec2 AXIS = ${v2(plasma.axis)};
        const float SEPARATRIX = ${f(plasma.outer[0])};

        float midplane (float target) {
            float x = SEPARATRIX;
            for (int i = 0; i < 10; i++) {
                vec3 s = flux(vec2(x, AXIS.y));
                x = max(AXIS.x + 0.02, x - clamp((s.x - target) / s.y, -0.05, 0.05));
            }
            return x;
        }
        // Distance to the first wall, negative inside the vessel.
        float vessel (vec2 p) {
            float d = 1e9, side = 1.0;
            for (int i = 0; i < ${WALL.length}; i++) {
                vec2 a = wall[i].xy, b = wall[(i + 1) % ${WALL.length}].xy, e = b - a, w = p - a;
                vec2 off = w - e * clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
                d = min(d, dot(off, off));
                bvec3 c = bvec3(p.y >= a.y, p.y < b.y, e.x * w.y > e.y * w.x);
                if (all(c) || all(not(c))) side = -side;
            }
            return side * sqrt(d);
        }
        void main () {
            vec2 at = MAP.xy + uv * MAP.zw;
            vec3 here = flux(at);
            float level = 1.0 - here.x / ${f(plasma.psiAxis)};
            float x = ${f(EDGE)} + (midplane(clamp(here.x, ${f(plasma.psiAxis * 0.96)}, 0.06)) - SEPARATRIX) / ${f(CELL)};
            // Between the legs the flux is that of the core again, but the gas is not.
            bool private_ = level < 1.0 && at.y < ${f(plasma.xPoint[1])};
            if (private_) x = ${f(EDGE)} + 2.2 * (${f(EDGE)} - x);
            float turns = 0.0, weight = 0.0;
            if (!private_ && x > -20.0 && x < ${f(NX + 60)}) {
                const float H = 0.004;
                bool upper = at.y > AXIS.y;
                float way = upper ? 1.0 : -1.0;
                vec2 p = at;
                for (int i = 0; i < 700; i++) {
                    vec3 s = flux(p);
                    vec2 m = p + 0.5 * H * way * vec2(s.z, -s.y) / length(s.yz);
                    s = flux(m);
                    float g = length(s.yz);
                    vec2 q = p + H * way * vec2(s.z, -s.y) / g;
                    vec3 e = flux(q);
                    q -= (e.x - here.x) * e.yz / dot(e.yz, e.yz);
                    if (q.x > AXIS.x && (upper ? q.y <= AXIS.y : q.y >= AXIS.y)) {
                        turns += (p.y - AXIS.y) / (p.y - q.y) * H / (m.x * g);
                        weight = 1.0;
                        break;
                    }
                    turns += H / (m.x * g);
                    p = q;
                    if (p.x < 0.5 || p.x > 1.7 || abs(p.y) > 1.0) break;
                }
                if (!upper) turns = -turns;
                // Turbulence balloons on the outer side, where the curvature is bad.
                float angle = abs(atan(at.y - AXIS.y, at.x - AXIS.x));
                weight *= 1.0 - smoothstep(1.75, 2.75, angle);
            }
            float along = turns * ${f(plasma.F * TWIST)};
            // Near the X-point shear squeezes filaments below what can be drawn.
            vec2 squeeze = vec2(dFdx(along), dFdy(along));
            weight *= 1.0 - smoothstep(3.0, 9.0, length(squeeze));
            result = part < 0.5 ? vec4(clamp(x, -999.0, 999.0), weight, vessel(at), level) : vec4(along, 0.0, 0.0, 1.0);
        }
    `;

    const PLASMA = PLACE + `
        uniform sampler2D places;     // x in cells, share of the turbulence, distance to the wall, flux
        uniform sampler2D along;      // y in cells
        uniform sampler2D plasma;     // density, its mean
        uniform vec3 far, line, hot;

        float along_ (vec2 at) {
            vec2 size = vec2(textureSize(along, 0)), p = onMap(at) * size - 0.5, k = fract(p);
            ivec2 i = ivec2(floor(p)), top = ivec2(size) - 1;
            #define AT(a, b) texelFetch(along, clamp(i + ivec2(a, b), ivec2(0), top), 0).x
            return mix(mix(AT(0, 0), AT(1, 0), k.x), mix(AT(0, 1), AT(1, 1), k.x), k.y);
        }
        // Density at a point: the turbulence where its field line leads there,
        // the mean of the surface elsewhere.
        float density (vec4 place, vec2 at, float turn) {
            float x = clamp(place.x, 1.0, ${f(NX - 1)}) / ${f(NX)};
            float mean = textureLod(plasma, vec2(x, 0.5), 0.0).y;
            float n = mean;
            if (place.y > 0.004) {
                float y = (along_(at) - turn * ${f(TWIST)}) / ${f(NY)};
                n = mix(mean, textureLod(plasma, vec2(x, y), 0.0).x, place.y);
            }
            return n * exp(-max(0.0, place.x - ${f(NX - 1)}) / 24.0);
        }
        // Line emission: electrons times neutral gas, which comes from the wall
        // and burns up inside the separatrix, and is densest at the divertor.
        vec3 light (float n, float x, float radius, float height, float burn) {
            float s = x - ${f(EDGE)};
            float gas = s < 0.0 ? exp(s / burn) : 1.0 + s / 60.0;
            float legs = smoothstep(-0.34, -0.50, height);
            // Recycling and turbulence both favour the outer side.
            float side = mix(0.5, 1.0, smoothstep(0.80, 1.02, radius));
            float glow = n * n * gas * side * (1.0 + 5.0 * legs * exp(-abs(s) / 16.0));
            vec3 tint = mix(hot, line, smoothstep(-18.0, 0.0, s));
            tint = mix(tint, far, max(smoothstep(6.0, 50.0, s), 0.7 * legs));
            return tint * glow;
        }
    `;

    // How far each ray goes before it meets a tile, and what it finds there.
    const REACH = PLACE + `
        uniform sampler2D places;
        uniform vec3 eye, forward, right, up;
        uniform vec2 span;
        uniform float detail;
        out vec4 result;
        float wallAt (vec2 at) {
            vec2 q = onMap(at);
            vec2 beyond = max(abs(q - 0.5) - 0.495, 0.0) * MAP.zw;
            return texture(places, clamp(q, 0.005, 0.995)).z + length(beyond);
        }
        float hash (vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        // Dark seams between tiles, softened to the size of a pixel.
        float seam (float s, float wide) {
            float d = abs(fract(s) - 0.5);
            return smoothstep(0.5 - 0.02 - wide, 0.5 + 0.01, d);
        }
        void main () {
            vec2 p = (2.0 * uv - 1.0) * span;
            vec3 ray = normalize(forward + p.x * right + p.y * up);
            float t = 0.0, enter = 0.0;
            float missed = 1e3;
            bool within = false;
            for (int i = 0; i < 260; i++) {
                vec3 q = eye + t * ray;
                float d = wallAt(vec2(length(q.xy), q.z));
                if (!within && d < 0.0) { within = true; enter = t; }
                if (within && d > 0.0) break;
                missed = min(missed, abs(d));
                t += max(0.0015, abs(d) * 0.7);
                if (t > 4.0) break;
            }
            // Past the edge of the port: the duct the camera looks through.
            if (!within) { result = detail > 0.5 ? vec4(0.05 * exp(-missed * 22.0), 0.0, 0.0, 1.0) : vec4(0.0, 0.0, 0.0, 1.0); return; }
            if (detail < 0.5) { result = vec4(enter, t, 0.0, 1.0); return; }

            vec3 q = eye + t * ray;
            vec2 at = vec2(length(q.xy), q.z);
            float turn = atan(q.y, q.x), e = 0.004;
            vec2 n = -normalize(vec2(wallAt(at + vec2(e, 0.0)) - wallAt(at - vec2(e, 0.0)),
                wallAt(at + vec2(0.0, e)) - wallAt(at - vec2(0.0, e))) + 1e-6);
            vec3 out_ = vec3(q.xy / at.x * n.x, n.y);
            // Tiles: rows along the wall, columns round the torus, every other row shifted.
            float row = (abs(n.x) > 0.6 ? at.y : at.x) / 0.036;
            float columns = 144.0 * turn / 6.2831853 + 0.5 * mod(floor(row), 2.0);
            float pixel = t * span.y * 2.0 / float(textureSize(places, 0).y) / max(0.15, -dot(ray, out_));
            float lines = max(seam(row, pixel / 0.036), seam(columns, pixel / 0.036));
            float tone = 0.86 + 0.16 * hash(vec2(floor(row), floor(columns)) + (abs(n.x) > 0.6 ? 0.0 : 77.0));
            // Ports: dark openings in the outer wall.
            float port = 0.0;
            if (at.x > 1.2) {
                vec2 o = vec2((fract(turn / 6.2831853 * 16.0 + 0.3) - 0.5) * 6.2831853 / 16.0 * at.x, at.y + 0.01);
                port = 1.0 - smoothstep(-0.006, 0.006, length(max(abs(o) - vec2(0.075, 0.11), 0.0)) - 0.03);
            }
            float albedo = tone * (1.0 - 0.6 * lines) * (1.0 - 0.94 * port);
            // Light from the glowing edge beside the tile, and from the two bright
            // rings on the divertor, whose nearer arc is what matters.
            float gap = clamp(texture(places, onMap(at)).x - ${f(EDGE)}, 0.0, 400.0);
            float near = 0.10 + 0.5 * exp(-gap / 60.0);
            float rings = 0.0;
            for (int i = 0; i < 2; i++) {
                vec2 to = (i == 0 ? vec2(0.80, -0.50) : vec2(1.00, -0.52)) - at;
                float d2 = dot(to, to) + 0.0012;
                rings += 0.0035 * max(0.12, dot(n, to) / sqrt(d2)) / d2;
            }
            // A tungsten sheen towards the light.
            float sheen = pow(1.0 - max(0.0, -dot(ray, out_)), 4.0);
            result = vec4(albedo * near * (0.75 + 0.6 * sheen), albedo * rings, albedo, 1.0);
        }
    `;

    // Adds up line emission along each ray, in small steps inside the edge
    // layer and long ones across the transparent core.
    const GLOW = PLASMA + `
        uniform sampler2D reach;
        uniform vec3 eye, forward, right, up;
        uniform vec2 span;
        out vec4 result;
        const float NEAR = 0.32, IN = ${f(EDGE - 30)}, OUT = ${f(NX + 20)};
        void main () {
            vec2 p = (2.0 * uv - 1.0) * span;
            vec3 ray = normalize(forward + p.x * right + p.y * up);
            vec4 limits = texelFetch(reach, ivec2(gl_FragCoord.xy), 0);
            float t = max(limits.x, NEAR), end = limits.y;
            float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            vec3 sum = vec3(0.0);
            float before = -1e4, step_ = 0.006;
            t += grain * 0.010;
            for (int i = 0; i < 170; i++) {
                if (t >= end) break;
                vec3 q = eye + t * ray;
                vec2 at = vec2(length(q.xy), q.z);
                vec4 place = texture(places, onMap(at));
                float x = place.x;
                if (x < IN || x > OUT) {
                    float away = x < IN ? IN - x : x - OUT;
                    before = x;
                    step_ = clamp(away * ${f(CELL * 0.8)}, 0.008, 0.14);
                    t += step_;
                    continue;
                }
                // About four cells of the plane per sample.
                float rate = abs(x - before) / step_;
                before = x;
                step_ = clamp(4.5 / max(rate, 1.0), 0.0045, x > OUT - 70.0 ? 0.022 : 0.015) * (0.85 + 0.3 * fract(grain + 0.618034 * float(i)));
                float n = density(place, at, atan(q.y, q.x));
                // The nearest gas is out of focus: seen only as a haze.
                float focus = smoothstep(NEAR, 0.95, t);
                sum += light(n, x, at.x, at.y, 5.5) * (52.0 * focus * step_);
                t += step_;
            }
            result = vec4(sum, 1.0);
        }
    `;

    // Halves an image with a wide tent, for the haze round bright places.
    const SOFTEN = `
        uniform sampler2D source;
        uniform sampler2D wider;
        uniform float share;
        out vec4 result;
        void main () {
            vec2 d = 1.0 / vec2(textureSize(source, 0));
            vec3 c = 4.0 * texture(source, uv).rgb;
            c += 2.0 * (texture(source, uv + vec2(d.x, 0.0)).rgb + texture(source, uv - vec2(d.x, 0.0)).rgb
                + texture(source, uv + vec2(0.0, d.y)).rgb + texture(source, uv - vec2(0.0, d.y)).rgb);
            c += texture(source, uv + d).rgb + texture(source, uv - d).rgb
                + texture(source, uv + vec2(d.x, -d.y)).rgb + texture(source, uv + vec2(-d.x, d.y)).rgb;
            result = vec4(mix(c / 16.0, texture(wider, uv).rgb, share), 1.0);
        }
    `;

    const FILM = `
        vec3 film (vec3 c) {
            c = max(c, 0.0);
            // A touch of contrast keeps the transparent core dark.
            float bright = max(c.r, max(c.g, c.b));
            c = max(mix(vec3(dot(c, vec3(0.3, 0.5, 0.2))), c, 1.18), 0.0) * bright / (bright + 0.18);
            // Bright lines bleach towards white, as they do on a sensor.
            float peak = max(c.r, max(c.g, c.b));
            c = mix(c, vec3(peak), 0.42 * smoothstep(1.0, 7.0, peak));
            return pow(1.0 - exp(-c), vec3(1.0 / 2.2));
        }
        float dither (vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453) - 0.5; }
    `;

    const COMPOSE = FILM + `
        uniform sampler2D glow;
        uniform sampler2D haze;
        uniform sampler2D scene;
        uniform sampler2D plasma;
        uniform vec3 far, line, wall;
        uniform float shown;
        out vec4 result;
        void main () {
            vec4 tiles = texture(scene, uv);
            // Tiles are lit by as much light as the edge gives off just now.
            float edge = textureLod(plasma, vec2(${f((EDGE + 2) / NX)}, 0.5), 0.0).y;
            float open_ = textureLod(plasma, vec2(${f((EDGE + 24) / NX)}, 0.5), 0.0).y;
            vec3 color = wall * mix(line, vec3(1.0), 0.35) * tiles.x * edge * edge * 6.0;
            color += wall * mix(far, line, 0.4) * tiles.y * open_ * 7.0;
            // The march is jittered by a pattern that a small box takes out again.
            vec2 d = 0.75 / vec2(textureSize(glow, 0));
            color += (texture(glow, uv + d).rgb + texture(glow, uv - d).rgb
                + texture(glow, uv + vec2(d.x, -d.y)).rgb + texture(glow, uv + vec2(-d.x, d.y)).rgb) * 0.60;
            color += texture(haze, uv).rgb * 0.36;
            vec2 q = uv - 0.5;
            color *= (1.0 - 0.55 * dot(q, q)) * shown;
            result = vec4(film(color) + dither(gl_FragCoord.xy) / 200.0, 1.0);
        }
    `;

    const SECTION = PLASMA + FILM + plasma.glsl + `
        uniform vec2 centre;
        uniform vec2 span;
        uniform float shown;
        uniform float pixel;         // its size in major radii
        uniform vec3 wall;
        out vec4 result;
        // A line where the value crosses zero, some pixels wide.
        float stroke (float value, float rate, float wide) {
            return 1.0 - smoothstep(0.5 * wide - 0.5, 0.5 * wide + 0.5, abs(value) / rate);
        }
        void main () {
            vec2 at = centre + (2.0 * uv - 1.0) * span;
            vec2 q = onMap(at);
            vec4 place = texture(places, clamp(q, 0.002, 0.998));
            float shell = place.z + length(max(abs(q - 0.5) - 0.498, 0.0) * MAP.zw);
            float inside = 1.0 - smoothstep(-pixel, pixel, shell);
            vec3 color = light(density(place, at, 0.0), place.x, at.x, at.y, 13.0) * 15.0;
            // The burning core is transparent; a breath of its light marks it.
            float level = 1.0 - flux(at).x / ${f(plasma.psiAxis)};
            float core = clamp(1.0 - level, 0.0, 1.0) * step(${f(plasma.xPoint[1])}, at.y);
            color += hot * 0.035 * core;
            // Flux surfaces, and the separatrix through the X-point.
            float rate = max(length(vec2(dFdx(level), dFdy(level))), 1e-6);
            float surface = stroke((fract(level / 0.125 + 0.5) - 0.5) * 0.125, rate, 1.4) * step(level, 0.93) * step(${f(plasma.xPoint[1])}, at.y);
            color += hot * 0.10 * surface;
            color += mix(line, vec3(1.0), 0.6) * 0.20 * stroke(level - 1.0, rate, 1.8);
            color *= inside;
            // First wall, vessel and the shadow between them.
            float glowNear = exp(-abs(place.x - ${f(EDGE)}) / 90.0);
            color += wall * (0.03 + 0.22 * glowNear) * (1.0 - smoothstep(0.006, 0.0075, abs(shell - 0.008)));
            color += wall * 0.026 * (1.0 - smoothstep(0.004, 0.0055, abs(shell - 0.034)));
            color += wall * 0.018 * (1.0 - smoothstep(0.004, 0.0055, abs(shell - 0.060)));
            color += wall * 0.007 * exp(-max(shell, 0.0) * 7.0) * (1.0 - inside);
            result = vec4(film(color * shown) + dither(gl_FragCoord.xy) / 200.0, 1.0);
        }
    `;

    function blend (from, to, k) {
        const mixed = {};
        for (const key of KEYS) mixed[key] = from[key].map((v, i) => v + (to[key][i] - v) * k);
        return mixed;
    }

    Separatrix.createDisplay = function (gpu) {
        const { gl } = gpu;
        const turbulence = Separatrix.createTurbulence(gpu);
        const follow = gpu.program(FOLLOW), reachOut = gpu.program(REACH), shine = gpu.program(GLOW), soften = gpu.program(SOFTEN);
        const compose = gpu.program(COMPOSE), section = gpu.program(SECTION);
        const paletteFor = root.WallpaperShell.createPaletteFader({ byId: PALETTES, blend }, 'deuterium', 1.5);
        const places = gpu.target(448, 736, gl.RGBA16F), along = gpu.target(448, 736, gl.RGBA32F, gl.NEAREST);
        let images = null, mapped = false;

        function map () {
            const array = new Float32Array(4 * WALL.length);
            WALL.forEach((p, i) => array.set(p, 4 * i));
            [places, along].forEach((target, part) => {
                follow.use({ wall: { array }, part });
                gpu.draw(target);
            });
            mapped = true;
        }

        function lens (camera) {
            const { eye, forward, right, up, half, aspect } = camera;
            return { eye, forward, right, up, span: [half * aspect, half] };
        }

        // Everything that only a new size or viewpoint changes.
        function allocate (canvas, camera, short) {
            const key = [canvas.width, canvas.height, short].join();
            if (images && images.key === key) return;
            if (images) images.all.forEach(target => target.dispose());
            const scale = Math.min(1, short / Math.min(canvas.width, canvas.height));
            const w = Math.max(2, Math.round(canvas.width * scale)), h = Math.max(2, Math.round(canvas.height * scale));
            const at = (level, format, filter) => gpu.target(Math.max(1, w >> level), Math.max(1, h >> level), format, filter);
            images = {
                key,
                reach: at(0, gl.RGBA32F, gl.NEAREST), glow: at(0),
                scene: gpu.target(canvas.width, canvas.height),
                down: [2, 3, 4, 5].map(level => at(level)), up: [2, 3, 4].map(level => at(level)),
            };
            images.all = [images.reach, images.glow, images.scene, ...images.down, ...images.up];
            [images.reach, images.scene].forEach((target, detail) => {
                reachOut.use(Object.assign({ places, detail }, lens(camera)));
                gpu.draw(target);
            });
        }

        function draw (frame, canvas, profile) {
            const { settings } = frame;
            if (!mapped) map();
            if (frame.clear) turbulence.start(frame.ripples, frame.drive);
            if (frame.puffs.length) turbulence.puff(frame.puffs);
            turbulence.advance(frame.steps, frame.drive, frame.crash);
            const share = turbulence.share();
            const camera = view.camera(settings.viewpoint, canvas.width / canvas.height);
            const colors = paletteFor(settings.color_palette, frame.dt);
            const light = Object.assign({ places, along, plasma: share, shown: frame.shown }, colors);
            if (camera.section) {
                section.use(Object.assign(light, {
                    centre: camera.centre, span: [camera.half * camera.aspect, camera.half], pixel: 2 * camera.half / canvas.height,
                }));
                gpu.draw(null);
                return;
            }
            allocate(canvas, camera, profile.glow);
            const { reach, glow, scene, down, up } = images;
            shine.use(Object.assign({ reach }, light, lens(camera)));
            gpu.draw(glow);
            down.forEach((target, i) => {
                soften.use({ source: i ? down[i - 1] : glow, wider: glow, share: 0 });
                gpu.draw(target);
            });
            for (let i = up.length - 1; i >= 0; i--) {
                soften.use({ source: down[i], wider: i === up.length - 1 ? down[i + 1] : up[i + 1], share: 0.6 });
                gpu.draw(up[i]);
            }
            compose.use(Object.assign({ glow, haze: up[0], scene }, light));
            gpu.draw(null);
        }
        return { draw };
    };
})(window);

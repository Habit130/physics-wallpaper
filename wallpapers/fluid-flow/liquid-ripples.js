// Fluid Flow: the Liquid Surface Ripples renderer (visual_mode
// "liquid-ripples").
//
// Reads the live flow as the height of a dark liquid surface and lights it
// like polished obsidian or silk under a large soft light. The height mixes
// the dye (smoothed, so silk filaments rise as gentle ridges) with a
// Bernoulli-like dip where the broad current runs fast, its velocity averaged
// over several solver texels so grid-scale noise never shows. The surface
// follows that height with a little inertia, its slopes are taken over
// several texels at a moderate resolution and interpolated to the screen, and
// it is lit with a softened Schlick Fresnel against a dim sky and two broad
// specular lobes: level water mirrors the dark zenith, slopes catch a soft
// sheen, and there is no sharp point light, so it never reads as a plastic
// emboss. The palette tints the sky, the sheen and the highlights; the body
// stays deep and dark.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow = root.FluidFlow || {};

    const LOOK = {
        SURFACE_RESOLUTION: 256, // grid of the height and normal fields
        RESPONSE_SECONDS: 0.25,  // time constant of the surface following the flow
        DYE_HEIGHT: 1.0,         // ridge height of dense dye
        DYE_EXPOSURE: 2.0,
        SPEED_DIP: 0.3,          // depth of the dip where the flow is fast
        SPEED_SCALE: 0.006,      // 1 / (sim texels/s)^2
        SLOPE: 16.0,             // height gradient (per surface texel) to surface tilt
        FRESNEL_F0: 0.04,        // water-like reflectance straight on
        SKY: 0.7,                // brightness of the reflected sky
        BROAD: 1.0,              // the large soft light's broad lobe
        HIGHLIGHT: 1.4,          // its brighter core
        BODY: 0.08,              // dye colour seen faintly through the surface
    };

    function create (gpu) {
        const gl = gpu.gl;
        const ext = gpu.ext;
        const vertex = gpu.baseVertexShader;
        const fragment = source => gpu.compileShader(gl.FRAGMENT_SHADER, source);

        // The surface height, eased toward the height the flow asks for.
        const heightProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform sampler2D uPrevious;
            uniform sampler2D uVelocity;
            uniform sampler2D uDye;
            uniform vec2 velocityTexel;
            uniform float follow;
            uniform float dyeHeight;
            uniform float dyeExposure;
            uniform vec2 speedDip;

            float cover (vec2 uv) {
                return 1.0 - exp(-max(texture2D(uDye, uv).r, 0.0) * dyeExposure);
            }

            // Speed squared of the flow averaged over a ring of radius 3
            // solver texels, so the solver's grid-scale noise does not reach
            // the surface; only the broad current shapes it.
            float speed2 (vec2 uv) {
                vec2 sum = texture2D(uVelocity, uv).xy;
                for (int i = 0; i < 8; i++) {
                    float a = float(i) * 0.785398;
                    sum += texture2D(uVelocity, uv + 3.0 * vec2(cos(a), sin(a)) * velocityTexel).xy;
                }
                vec2 mean = sum / 9.0;
                return dot(mean, mean);
            }

            void main () {
                // A soft 5-tap sample of the dye over two surface texels.
                float dye = 0.4 * cover(vUv) + 0.15 * (cover(vL) + cover(vR) + cover(vT) + cover(vB));
                float target = dyeHeight * dye - speedDip.x * (1.0 - exp(-speed2(vUv) * speedDip.y));
                float previous = texture2D(uPrevious, vUv).r;
                gl_FragColor = vec4(mix(previous, target, follow), 0.0, 0.0, 1.0);
            }
        `));

        // Slope (dh/dx, dh/dy per surface texel) by wide central differences.
        const slopeProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uHeight;
            uniform vec2 stepSize;

            float h (vec2 offset) {
                return texture2D(uHeight, vUv + offset * stepSize).r;
            }

            void main () {
                // Sobel-like: centre row weighted 2, diagonals 1, over +-2 texels.
                float dx = 2.0 * (h(vec2(2.0, 0.0)) - h(vec2(-2.0, 0.0)))
                    + (h(vec2(2.0, 2.0)) - h(vec2(-2.0, 2.0))) + (h(vec2(2.0, -2.0)) - h(vec2(-2.0, -2.0)));
                float dy = 2.0 * (h(vec2(0.0, 2.0)) - h(vec2(0.0, -2.0)))
                    + (h(vec2(2.0, 2.0)) - h(vec2(2.0, -2.0))) + (h(vec2(-2.0, 2.0)) - h(vec2(-2.0, -2.0)));
                dx /= 16.0;
                dy /= 16.0;
                gl_FragColor = vec4(dx, dy, h(vec2(0.0)), 1.0);
            }
        `));

        const displayProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uSlope;
            uniform sampler2D uDye;
            uniform sampler2D uDithering;
            uniform vec2 ditherScale;
            uniform float tilt;        // surface slope (per texel) to normal tilt
            uniform vec3 base;
            uniform vec3 stops[4];
            uniform vec3 glowTint;
            uniform vec3 specularTint;
            uniform float f0;
            uniform float skyLight;
            uniform float broadLight;
            uniform float highlight;
            uniform float body;

            vec3 gradient (float t) {
                t = clamp(t, 0.0, 1.0) * 3.0;
                vec3 c = mix(stops[0], stops[1], clamp(t, 0.0, 1.0));
                c = mix(c, stops[2], clamp(t - 1.0, 0.0, 1.0));
                return mix(c, stops[3], clamp(t - 2.0, 0.0, 1.0));
            }

            vec3 shoulder (vec3 c) {
                vec3 over = max(c - 0.8, 0.0);
                return min(c, 0.8) + 0.2 * (1.0 - exp(-over / 0.2));
            }

            float lobe (vec2 r, vec2 center, float width) {
                vec2 d = r - center;
                return exp(-dot(d, d) / (width * width));
            }

            void main () {
                vec4 s = texture2D(uSlope, vUv);
                vec3 n = normalize(vec3(-s.xy * tilt, 1.0));
                // Viewed straight down: the reflection of the view ray.
                vec2 r = 2.0 * n.z * n.xy;
                // Schlick Fresnel, with the exponent softened so gentle swells
                // catch a faint sheen instead of staying mirror-black.
                float fresnel = f0 + (1.0 - f0) * pow(1.0 - n.z, 2.0);

                // A dim, palette-tinted sky brightening toward a large soft
                // light upper left, seen in the surface as it tilts.
                vec2 light = vec2(-0.18, 0.24);
                float toward = smoothstep(-0.4, 0.4, dot(r, normalize(light)));
                // Level water mirrors the dark zenith; slopes catch the brighter horizon.
                float horizon = smoothstep(0.02, 0.6, length(r));
                vec3 sky = mix(gradient(0.15), gradient(0.6), toward) * skyLight * horizon;
                float broad = lobe(r, light, 0.3);
                float core = lobe(r, light, 0.1);
                vec3 reflection = sky + glowTint * broad * broadLight + specularTint * core * highlight;

                vec4 d = texture2D(uDye, vUv);
                float cover = 1.0 - exp(-max(d.r, 0.0) * 2.0);
                float hue = clamp(d.g / max(d.r, 0.0001), 0.0, 1.0);
                vec3 deep = base + gradient(0.2 + 0.4 * hue) * cover * body;

                vec3 color = deep + reflection * min(1.0, 4.0 * fresnel);
                color = shoulder(color);
                float noise = texture2D(uDithering, vUv * ditherScale).r * 2.0 - 1.0;
                color += noise / 255.0;
                gl_FragColor = vec4(color, 1.0);
            }
        `));

        const programs = [heightProgram, slopeProgram, displayProgram];
        let height = null;
        let slope = null;
        let fresh = true;

        function resize () {
            if (height) height.dispose();
            if (slope) slope.dispose();
            const res = gpu.getResolution(LOOK.SURFACE_RESOLUTION);
            height = gpu.createDoubleFBO(res.width, res.height, ext.formatRGBA, gpu.linear);
            slope = gpu.createFBO(res.width, res.height, ext.formatRGBA, gpu.linear);
            fresh = true;
        }

        function update (fields, dt) {
            gl.disable(gl.BLEND);
            heightProgram.bind();
            const h = heightProgram.uniforms;
            gl.uniform2f(h.texelSize, 2 * height.texelSizeX, 2 * height.texelSizeY);
            gl.uniform1i(h.uPrevious, height.read.attach(0));
            gl.uniform1i(h.uVelocity, fields.velocity.attach(1));
            gl.uniform1i(h.uDye, fields.dye.attach(2));
            gl.uniform2f(h.velocityTexel, fields.velocity.texelSizeX, fields.velocity.texelSizeY);
            // The first frame after (re)allocation takes the flow's height as it is.
            gl.uniform1f(h.follow, fresh ? 1 : 1 - Math.exp(-dt / LOOK.RESPONSE_SECONDS));
            gl.uniform1f(h.dyeHeight, LOOK.DYE_HEIGHT);
            gl.uniform1f(h.dyeExposure, LOOK.DYE_EXPOSURE);
            gl.uniform2f(h.speedDip, LOOK.SPEED_DIP, LOOK.SPEED_SCALE);
            gpu.blit(height.write);
            height.swap();
            fresh = false;

            slopeProgram.bind();
            gl.uniform1i(slopeProgram.uniforms.uHeight, height.read.attach(0));
            gl.uniform2f(slopeProgram.uniforms.stepSize, height.texelSizeX, height.texelSizeY);
            gpu.blit(slope);
        }

        function render (fields, palette) {
            const dithering = fields.dithering;
            const width = gl.drawingBufferWidth;
            const canvasHeight = gl.drawingBufferHeight;
            const u = displayProgram.uniforms;
            displayProgram.bind();
            gl.uniform2f(u.texelSize, 1 / width, 1 / canvasHeight);
            gl.uniform1i(u.uSlope, slope.attach(0));
            gl.uniform1i(u.uDye, fields.dye.attach(1));
            gl.uniform1i(u.uDithering, dithering.attach(2));
            gl.uniform2f(u.ditherScale, width / dithering.width, canvasHeight / dithering.height);
            gl.uniform1f(u.tilt, LOOK.SLOPE);
            gl.uniform3fv(u.base, palette.base);
            gl.uniform3fv(u.stops, [].concat.apply([], palette.gradient));
            gl.uniform3fv(u.glowTint, palette.glow);
            gl.uniform3fv(u.specularTint, palette.specular);
            gl.uniform1f(u.f0, LOOK.FRESNEL_F0);
            gl.uniform1f(u.skyLight, LOOK.SKY);
            gl.uniform1f(u.broadLight, LOOK.BROAD);
            gl.uniform1f(u.highlight, LOOK.HIGHLIGHT);
            gl.uniform1f(u.body, LOOK.BODY);
            gpu.blit(null);
        }

        function dispose () {
            if (height) height.dispose();
            if (slope) slope.dispose();
            height = null;
            slope = null;
            programs.forEach(p => p.dispose());
        }

        resize();
        return { resize, update, render, dispose };
    }

    FluidFlow.renderers.register('liquid-ripples', create);
})(window);

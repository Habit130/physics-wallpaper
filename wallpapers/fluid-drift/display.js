// Fluid Drift: the marbling display. Draws the medium's phase field to the
// canvas in a two-tone palette.
//
//   cover   smoothstep(0.2, 0.75, cA + cB): how much pigment hides the water
//   hue     smoothstep(0.38, 0.62, cA / (cA + cB)) splits the cover between
//           the two pigments, so where they meet they blend with no dark seam
//           beyond the narrow immiscibility gap
//   depth   each pigment shades from its highlight at thin rims to its
//           primary colour inside wide pools (the mean of four taps 14 texels
//           away)
//   colour  base (1 - cover) + (A a + B b) 0.78
//   sheen   a soft highlight off the pigment's height cA + cB (normal from
//           2-texel central differences, light from the upper left)
//   tone    a highlight shoulder above 0.8, then +-1/255 blue-noise dither
//
// Interface (FluidDrift.display.create(gpu)):
//   render(phase, dithering, palette)   draw the frame (views from the medium
//                                       and the solver; a palettes.js entry)
//   dispose()

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift = root.FluidDrift || {};

    const LOOK = {
        PIGMENT: 0.78,
        SHEEN: 0.22,
        DEPTH_REACH: 14,         // texels to the depth taps
        SLOPE_REACH: 2,          // texels to the sheen's height differences
        RELIEF: 1.4,             // z of the unnormalised sheen normal
        SHININESS: 12,
    };

    function create (gpu) {
        const gl = gpu.gl;
        const vertex = gpu.baseVertexShader;

        const displayProgram = gpu.program(vertex, gpu.compileShader(gl.FRAGMENT_SHADER, `
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            uniform sampler2D uPhase;
            uniform sampler2D uDithering;
            uniform vec2 phaseTexel;
            uniform vec2 ditherScale;
            uniform vec3 base;
            uniform vec3 aPrimary;
            uniform vec3 aHighlight;
            uniform vec3 bPrimary;
            uniform vec3 bHighlight;
            uniform vec3 sheenTint;

            vec2 bilerp (vec2 uv) {
                vec2 st = clamp(uv / phaseTexel - 0.5, vec2(0.0), 1.0 / phaseTexel - 1.0);
                vec2 iuv = floor(st);
                vec2 fuv = fract(st);
                vec2 a = texture2D(uPhase, (iuv + vec2(0.5, 0.5)) * phaseTexel).xy;
                vec2 b = texture2D(uPhase, (iuv + vec2(1.5, 0.5)) * phaseTexel).xy;
                vec2 c = texture2D(uPhase, (iuv + vec2(0.5, 1.5)) * phaseTexel).xy;
                vec2 d = texture2D(uPhase, (iuv + vec2(1.5, 1.5)) * phaseTexel).xy;
                return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
            }

            float height (vec2 uv) {
                vec2 c = bilerp(uv);
                return c.x + c.y;
            }

            vec3 shoulder (vec3 c) {
                vec3 over = max(c - 0.8, 0.0);
                return min(c, 0.8) + 0.2 * (1.0 - exp(-over / 0.2));
            }

            void main () {
                vec2 c = bilerp(vUv);
                float total = c.x + c.y;
                float cover = smoothstep(0.2, 0.75, total);
                float ratio = smoothstep(0.38, 0.62, c.x / max(total, 1e-4));
                float a = cover * ratio;
                float b = cover * (1.0 - ratio);

                vec2 reach = ${LOOK.DEPTH_REACH.toFixed(1)} * phaseTexel;
                vec2 wide = 0.25 * (bilerp(vUv + vec2(reach.x, 0.0)) + bilerp(vUv - vec2(reach.x, 0.0)) +
                                    bilerp(vUv + vec2(0.0, reach.y)) + bilerp(vUv - vec2(0.0, reach.y)));
                vec3 colA = mix(aHighlight, aPrimary, smoothstep(0.35, 1.0, wide.x));
                vec3 colB = mix(bHighlight, bPrimary, smoothstep(0.35, 1.0, wide.y));

                vec3 color = base * (1.0 - cover) + (colA * a + colB * b) * ${LOOK.PIGMENT.toFixed(2)};

                vec2 slope = ${LOOK.SLOPE_REACH.toFixed(1)} * phaseTexel;
                float hx = height(vUv + vec2(slope.x, 0.0)) - height(vUv - vec2(slope.x, 0.0));
                float hy = height(vUv + vec2(0.0, slope.y)) - height(vUv - vec2(0.0, slope.y));
                vec3 normal = normalize(vec3(-0.5 * hx, -0.5 * hy, ${LOOK.RELIEF.toFixed(2)}));
                vec3 light = normalize(vec3(-0.45, 0.6, 0.66));
                float sheen = pow(max(dot(normal, light), 0.0), ${LOOK.SHININESS.toFixed(1)});
                color += sheenTint * sheen * cover * ${LOOK.SHEEN.toFixed(2)};

                color = shoulder(color);
                float noise = texture2D(uDithering, vUv * ditherScale).r;
                color += (noise - 0.5) * (2.0 / 255.0);
                gl_FragColor = vec4(color, 1.0);
            }
        `));

        function render (phase, dithering, palette) {
            gl.disable(gl.BLEND);
            displayProgram.bind();
            const u = displayProgram.uniforms;
            gl.uniform1i(u.uPhase, phase.attach(0));
            gl.uniform1i(u.uDithering, dithering.attach(1));
            gl.uniform2f(u.phaseTexel, phase.texelSizeX, phase.texelSizeY);
            gl.uniform2f(u.ditherScale, gl.drawingBufferWidth / dithering.width, gl.drawingBufferHeight / dithering.height);
            gl.uniform3fv(u.base, palette.base);
            gl.uniform3fv(u.aPrimary, palette.a.primary);
            gl.uniform3fv(u.aHighlight, palette.a.highlight);
            gl.uniform3fv(u.bPrimary, palette.b.primary);
            gl.uniform3fv(u.bHighlight, palette.b.highlight);
            gl.uniform3fv(u.sheenTint, palette.sheen);
            gpu.blit(null);
        }

        function dispose () {
            displayProgram.dispose();
        }

        return { render, dispose };
    }

    FluidDrift.display = { create };
})(window);

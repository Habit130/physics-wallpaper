/*
MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// Shared Silk Dye renderer (registered as "silk-dye").
//
// Maps dye density through a filmic exposure curve (1 - e^-kd, which never
// reaches white however much dye builds up) and its hue coordinate through the
// palette gradient, shades it as soft silk relief with a faint sheen, adds a
// palette-tinted glow (the upstream bloom chain, fed the exposed density), and
// dithers every frame with the blue-noise texture. A final shoulder keeps
// glow and sheen from clipping.

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine = root.SilkEngine || {};

    const LOOK = {
        EXPOSURE: 2.0,           // dye density to coverage
        TOE: 1.5,                // above 1 darkens faint dye, keeping negative space clean
        RELIEF: 0.1,             // smaller is deeper silk relief
        SHEEN: 0.35,
        GLOW: 0.35,
        BLOOM_ITERATIONS: 8,
        BLOOM_RESOLUTION: 256,
        BLOOM_THRESHOLD: 0.45,
        BLOOM_SOFT_KNEE: 0.7,
    };

    function create (gpu, quality) {
        const budgets = quality || {};
        let bloomResolution = Number.isFinite(Number(budgets.bloomResolution)) && Number(budgets.bloomResolution) > 0
            ? Math.round(Number(budgets.bloomResolution)) : LOOK.BLOOM_RESOLUTION;
        let bloomIterations = Number.isFinite(Number(budgets.bloomIterations)) && Number(budgets.bloomIterations) > 0
            ? Math.round(Number(budgets.bloomIterations)) : LOOK.BLOOM_ITERATIONS;
        const gl = gpu.gl;
        const ext = gpu.ext;
        const vertex = gpu.baseVertexShader;
        const fragment = source => gpu.compileShader(gl.FRAGMENT_SHADER, source);

        const prefilterProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying vec2 vUv;
            uniform sampler2D uDye;
            uniform float exposure;
            uniform vec3 curve;
            uniform float threshold;

            void main () {
                vec4 d = texture2D(uDye, vUv);
                float c = 1.0 - exp(-max(d.r, 0.0) * exposure);
                float rq = clamp(c - curve.x, 0.0, curve.y);
                rq = curve.z * rq * rq;
                float g = max(rq, c - threshold);
                float hue = clamp(d.g / max(d.r, 0.0001), 0.0, 1.0);
                gl_FragColor = vec4(g, g * hue, 0.0, 0.0);
            }
        `));

        const blurProgram = gpu.program(vertex, fragment(`
            precision mediump float;
            precision mediump sampler2D;

            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform sampler2D uTexture;
            uniform float intensity;

            void main () {
                vec4 sum = vec4(0.0);
                sum += texture2D(uTexture, vL);
                sum += texture2D(uTexture, vR);
                sum += texture2D(uTexture, vT);
                sum += texture2D(uTexture, vB);
                gl_FragColor = sum * 0.25 * intensity;
            }
        `));

        const displayProgram = gpu.program(vertex, fragment(`
            precision highp float;
            precision highp sampler2D;

            varying vec2 vUv;
            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform sampler2D uDye;
            uniform sampler2D uBloom;
            uniform sampler2D uDithering;
            uniform vec2 ditherScale;
            uniform vec3 base;
            uniform vec3 stops[4];
            uniform vec3 glowTint;
            uniform vec3 specularTint;
            uniform float exposure;
            uniform float toe;
            uniform float relief;
            uniform float sheen;
            uniform float glow;

            vec3 gradient (float t) {
                t = clamp(t, 0.0, 1.0) * 3.0;
                vec3 c = mix(stops[0], stops[1], clamp(t, 0.0, 1.0));
                c = mix(c, stops[2], clamp(t - 1.0, 0.0, 1.0));
                return mix(c, stops[3], clamp(t - 2.0, 0.0, 1.0));
            }

            float cover (float density) {
                return 1.0 - exp(-max(density, 0.0) * exposure);
            }

            // Identity up to 0.8, then a soft roll-off that approaches 1.
            vec3 shoulder (vec3 c) {
                vec3 over = max(c - 0.8, 0.0);
                return min(c, 0.8) + 0.2 * (1.0 - exp(-over / 0.2));
            }

            void main () {
                vec4 d = texture2D(uDye, vUv);
                float c = cover(d.r);
                float hue = clamp(d.g / max(d.r, 0.0001), 0.0, 1.0);
                // Thin dye sinks toward the deep stops and dense cores rise to
                // the light ones; the hue coordinate varies it along the way.
                float tone = clamp(0.35 * hue + 0.75 * c - 0.1, 0.0, 1.0);
                // Toe: faint traces fade into the dark rather than hazing it.
                float presence = pow(c, toe);

                float dx = cover(texture2D(uDye, vR).r) - cover(texture2D(uDye, vL).r);
                float dy = cover(texture2D(uDye, vT).r) - cover(texture2D(uDye, vB).r);
                vec3 n = normalize(vec3(-dx, -dy, relief));
                vec3 light = normalize(vec3(-0.45, 0.55, 0.7));
                float diffuse = 0.7 + 0.3 * max(dot(n, light), 0.0);
                vec3 halfway = normalize(light + vec3(0.0, 0.0, 1.0));
                float shine = pow(max(dot(n, halfway), 0.0), 40.0) * sheen * c;

                vec3 color = mix(base, gradient(tone) * diffuse, presence) + specularTint * shine;

                vec4 b = texture2D(uBloom, vUv);
                float glowHue = clamp(b.g / max(b.r, 0.0001), 0.0, 1.0);
                color += mix(gradient(0.5 + 0.5 * glowHue), glowTint, 0.5) * b.r * glow;

                color = shoulder(color);
                float noise = texture2D(uDithering, vUv * ditherScale).r * 2.0 - 1.0;
                color += noise / 255.0;
                gl_FragColor = vec4(color, 1.0);
            }
        `));

        const programs = [prefilterProgram, blurProgram, displayProgram];
        let bloom = null;
        let bloomChain = [];

        function disposeBloom () {
            if (bloom) bloom.dispose();
            bloomChain.forEach(fbo => fbo.dispose());
            bloom = null;
            bloomChain = [];
        }

        function resize () {
            disposeBloom();
            const res = gpu.getResolution(bloomResolution);
            bloom = gpu.createFBO(res.width, res.height, ext.formatRGBA, gpu.linear);
            for (let i = 0; i < bloomIterations; i++) {
                const width = res.width >> (i + 1);
                const height = res.height >> (i + 1);
                if (width < 2 || height < 2) break;
                bloomChain.push(gpu.createFBO(width, height, ext.formatRGBA, gpu.linear));
            }
        }

        // The upstream bloom: prefilter, blur down the chain, add back up.
        function applyBloom (dye) {
            gl.disable(gl.BLEND);
            if (bloomChain.length < 2) {
                gpu.blit(bloom, true);
                return;
            }
            const knee = LOOK.BLOOM_THRESHOLD * LOOK.BLOOM_SOFT_KNEE + 0.0001;
            prefilterProgram.bind();
            gl.uniform3f(prefilterProgram.uniforms.curve, LOOK.BLOOM_THRESHOLD - knee, knee * 2, 0.25 / knee);
            gl.uniform1f(prefilterProgram.uniforms.threshold, LOOK.BLOOM_THRESHOLD);
            gl.uniform1f(prefilterProgram.uniforms.exposure, LOOK.EXPOSURE);
            gl.uniform1i(prefilterProgram.uniforms.uDye, dye.attach(0));
            gpu.blit(bloom);

            blurProgram.bind();
            gl.uniform1f(blurProgram.uniforms.intensity, 1.0);
            let last = bloom;
            for (const dest of bloomChain) {
                gl.uniform2f(blurProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
                gl.uniform1i(blurProgram.uniforms.uTexture, last.attach(0));
                gpu.blit(dest);
                last = dest;
            }

            gl.blendFunc(gl.ONE, gl.ONE);
            gl.enable(gl.BLEND);
            for (let i = bloomChain.length - 2; i >= 0; i--) {
                const dest = bloomChain[i];
                gl.uniform2f(blurProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
                gl.uniform1i(blurProgram.uniforms.uTexture, last.attach(0));
                gpu.blit(dest);
                last = dest;
            }
            gl.disable(gl.BLEND);

            gl.uniform2f(blurProgram.uniforms.texelSize, last.texelSizeX, last.texelSizeY);
            gl.uniform1i(blurProgram.uniforms.uTexture, last.attach(0));
            gpu.blit(bloom);
        }

        const stopBuffer = new Float32Array(12);

        function render (fields, palette) {
            const dye = fields.dye;
            const dithering = fields.dithering;
            applyBloom(dye);

            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            for (let i = 0; i < 4; i++) {
                const stop = palette.gradient[i];
                stopBuffer[i * 3] = stop[0];
                stopBuffer[i * 3 + 1] = stop[1];
                stopBuffer[i * 3 + 2] = stop[2];
            }
            const u = displayProgram.uniforms;
            displayProgram.bind();
            gl.uniform2f(u.texelSize, dye.texelSizeX, dye.texelSizeY);
            gl.uniform1i(u.uDye, dye.attach(0));
            gl.uniform1i(u.uBloom, bloom.attach(1));
            gl.uniform1i(u.uDithering, dithering.attach(2));
            gl.uniform2f(u.ditherScale, width / dithering.width, height / dithering.height);
            gl.uniform3fv(u.base, palette.base);
            gl.uniform3fv(u.stops, stopBuffer);
            gl.uniform3fv(u.glowTint, palette.glow);
            gl.uniform3fv(u.specularTint, palette.specular);
            gl.uniform1f(u.exposure, LOOK.EXPOSURE);
            gl.uniform1f(u.toe, LOOK.TOE);
            gl.uniform1f(u.relief, LOOK.RELIEF);
            gl.uniform1f(u.sheen, LOOK.SHEEN);
            gl.uniform1f(u.glow, LOOK.GLOW);
            gpu.blit(null);
        }

        function dispose () {
            disposeBloom();
            programs.forEach(p => p.dispose());
        }

        // Adopts new bloom budgets live, reallocating the bloom chain only
        // when they actually change; true when it reallocated.
        function setQuality (next) {
            if (!next || typeof next !== 'object') return false;
            const resolution = Number.isFinite(Number(next.bloomResolution)) && Number(next.bloomResolution) > 0
                ? Math.round(Number(next.bloomResolution)) : bloomResolution;
            const iterations = Number.isFinite(Number(next.bloomIterations)) && Number(next.bloomIterations) > 0
                ? Math.round(Number(next.bloomIterations)) : bloomIterations;
            if (resolution === bloomResolution && iterations === bloomIterations) return false;
            bloomResolution = resolution;
            bloomIterations = iterations;
            resize();
            return true;
        }

        resize();
        return {
            resize,
            setQuality,
            update () {},
            render,
            dispose,
        };
    }

    SilkEngine.renderers.register('silk-dye', create);
})(typeof window !== 'undefined' ? window : globalThis);

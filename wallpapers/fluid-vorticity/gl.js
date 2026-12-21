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

// WebGL 2 adaptation of the upstream full-screen pass and framebuffer helpers.
(function (root) {
    'use strict';
    const Vortex = root.Vortex = root.Vortex || {};

    Vortex.createGPU = function (canvas) {
        const gl = canvas.getContext('webgl2', { alpha: false, depth: false, stencil: false,
            antialias: false, powerPreference: 'low-power' });
        if (!gl || gl.isContextLost() || !gl.getExtension('EXT_color_buffer_float')) return null;
        const linear = !!gl.getExtension('OES_texture_float_linear');

        // Probe whether RG32F can actually be rendered to before committing, then
        // free the probe so unsupported drivers return null cleanly without errors.
        function supportsRG32F () {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, 4, 4);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.deleteFramebuffer(fbo);
            gl.deleteTexture(texture);
            return complete;
        }
        if (!supportsRG32F()) return null;
        gl.clearColor(0.0, 0.0, 0.0, 1.0);

        let broken = false;

        function compile (type, source) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, '#version 300 es\nprecision highp float;\nprecision highp int;\n' + source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                broken = true;
                if (!gl.isContextLost()) console.trace(gl.getShaderInfoLog(shader));
            }
            return shader;
        }

        const vertex = compile(gl.VERTEX_SHADER, `
            out vec2 uv;
            void main () {
                uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
                gl_Position = vec4(uv * 2. - 1., 0., 1.);
            }
        `);
        if (broken) return null;

        function program (source) {
            const shader = compile(gl.FRAGMENT_SHADER, 'precision highp sampler2D;\nin vec2 uv;\n' + source);
            const handle = gl.createProgram();
            gl.attachShader(handle, vertex);
            gl.attachShader(handle, shader);
            gl.linkProgram(handle);
            gl.deleteShader(shader);
            if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
                broken = true;
                if (!gl.isContextLost()) console.trace(gl.getProgramInfoLog(handle));
            }

            const loc = {};
            const count = broken ? 0 : gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS);
            for (let i = 0; i < count; i++) {
                const name = gl.getActiveUniform(handle, i).name;
                loc[name] = gl.getUniformLocation(handle, name);
            }
            return function bind (...inputs) {
                gl.useProgram(handle);
                inputs.forEach((input, i) => {
                    gl.activeTexture(gl.TEXTURE0 + i);
                    gl.bindTexture(gl.TEXTURE_2D, input.texture);
                    gl.uniform1i(loc['src' + i], i);
                });
                return loc;
            };
        }

        function target (w, h, filter = false) {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            const mode = filter && linear ? gl.LINEAR : gl.NEAREST;
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, w, h);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            return { w, h, texture, fbo, dispose () {
                gl.deleteTexture(texture);
                gl.deleteFramebuffer(fbo);
            } };
        }

        function draw (dest) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, dest ? dest.fbo : null);
            gl.viewport(0, 0, dest ? dest.w : gl.drawingBufferWidth, dest ? dest.h : gl.drawingBufferHeight);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }

        const sampling = linear ? `
            vec2 sampleAt (sampler2D s, vec2 p) { return texture(s,p).xy; }
        ` : `
            vec2 sampleAt (sampler2D s, vec2 p) {
                ivec2 size = textureSize(s,0);
                vec2 st = p * vec2(size) - 0.5;
                ivec2 i = ivec2(floor(st)), mask = size - 1;
                vec2 f = fract(st);
                return mix(mix(texelFetch(s, i & mask, 0).xy,
                               texelFetch(s, (i+ivec2(1,0)) & mask, 0).xy, f.x),
                           mix(texelFetch(s, (i+ivec2(0,1)) & mask, 0).xy,
                               texelFetch(s, (i+1) & mask, 0).xy, f.x), f.y);
            }
        `;
        return { gl, program, target, draw, sampling, get broken () { return broken; } };
    };
})(typeof window !== 'undefined' ? window : globalThis);

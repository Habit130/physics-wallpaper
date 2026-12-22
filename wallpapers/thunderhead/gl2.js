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

// WebGL 2 full-screen pass, program and framebuffer helpers for ray-marched
// and analytic wallpapers. Adapted from the upstream script.js by way of
// Fluid Vorticity. Everything is drawn with one attribute-free triangle.
//
//   create(canvas)  GPU services, or null without WebGL 2 float targets
//   program(source, vertexSource?)  .use(uniforms) binds values by type:
//       number, vec2/3/4 array, { array } for vec4[], or a texture holder
//   target(w, h, format?, filter?)  one colour attachment, with dispose()
//   volume(size, levels)  repeating RGBA8 3D texture, filled slice by slice
//   draw(dest)  the triangle into a target, or the canvas for null

(function (root) {
    'use strict';

    const HEADER = `#version 300 es
        precision highp float;
        precision highp int;
        precision highp sampler2D;
        precision highp sampler3D;
    `;
    const FULL_SCREEN = `
        out vec2 uv;
        void main () {
            uv = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);
            gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
        }
    `;

    function create (canvas) {
        const gl = canvas.getContext('webgl2', { alpha: false, depth: false, stencil: false,
            antialias: false, powerPreference: 'low-power' });
        if (!gl || gl.isContextLost() || !gl.getExtension('EXT_color_buffer_float')) return null;
        gl.clearColor(0, 0, 0, 1);
        let broken = false;

        function compile (type, source) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, HEADER + source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                broken = true;
                if (!gl.isContextLost()) console.trace(gl.getShaderInfoLog(shader));
            }
            return shader;
        }

        function program (source, vertexSource) {
            const handle = gl.createProgram();
            const vertex = compile(gl.VERTEX_SHADER, vertexSource || FULL_SCREEN);
            const fragment = compile(gl.FRAGMENT_SHADER, (vertexSource ? '' : 'in vec2 uv;\n') + source);
            gl.attachShader(handle, vertex);
            gl.attachShader(handle, fragment);
            gl.linkProgram(handle);
            gl.deleteShader(vertex);
            gl.deleteShader(fragment);
            if (!gl.getProgramParameter(handle, gl.LINK_STATUS)) {
                if (!broken && !gl.isContextLost()) console.trace(gl.getProgramInfoLog(handle));
                broken = true;
            }
            const locations = {};
            const count = broken ? 0 : gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS);
            for (let i = 0; i < count; i++) {
                const name = gl.getActiveUniform(handle, i).name;
                locations[name.replace('[0]', '')] = gl.getUniformLocation(handle, name);
            }

            function use (uniforms) {
                gl.useProgram(handle);
                let unit = 0;
                for (const name in uniforms) {
                    const at = locations[name];
                    if (at === undefined) continue;
                    const value = uniforms[name];
                    if (typeof value === 'number') gl.uniform1f(at, value);
                    else if (value.texture) {
                        gl.activeTexture(gl.TEXTURE0 + unit);
                        gl.bindTexture(value.kind || gl.TEXTURE_2D, value.texture);
                        gl.uniform1i(at, unit++);
                    } else if (value.array) gl.uniform4fv(at, value.array);
                    else if (value.length === 2) gl.uniform2fv(at, value);
                    else if (value.length === 3) gl.uniform3fv(at, value);
                    else gl.uniform4fv(at, value);
                }
            }
            return { use, dispose: () => gl.deleteProgram(handle) };
        }

        function target (w, h, format, filter) {
            const texture = gl.createTexture();
            const mode = filter || gl.LINEAR;
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texStorage2D(gl.TEXTURE_2D, 1, format || gl.RGBA16F, w, h);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            return {
                w, h, texture, fbo,
                clear () {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
                    gl.clear(gl.COLOR_BUFFER_BIT);
                },
                dispose () {
                    gl.deleteTexture(texture);
                    gl.deleteFramebuffer(fbo);
                },
            };
        }

        function draw (dest) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, dest ? dest.fbo : null);
            gl.viewport(0, 0, dest ? dest.w : gl.drawingBufferWidth, dest ? dest.h : gl.drawingBufferHeight);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        }

        // Draws only rows [from, to) of `dest`, so one costly image can be
        // spread over many frames.
        function drawRows (dest, from, to) {
            if (to <= from) return;
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(0, from, dest.w, to - from);
            draw(dest);
            gl.disable(gl.SCISSOR_TEST);
        }

        function volume (size, levels, slice) {
            const texture = gl.createTexture();
            const kind = gl.TEXTURE_3D;
            gl.bindTexture(kind, texture);
            gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texParameteri(kind, gl.TEXTURE_WRAP_R, gl.REPEAT);
            gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texStorage3D(kind, levels, gl.RGBA8, size, size, size);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.viewport(0, 0, size, size);
            for (let i = 0; i < size; i++) {
                gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, i);
                slice((i + 0.5) / size);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            }
            gl.deleteFramebuffer(fbo);
            gl.bindTexture(kind, texture);
            gl.generateMipmap(kind);
            return { texture, kind };
        }

        // Matches the drawing buffer to the window; true when it changed.
        function resizeCanvas (maxDpr) {
            const ratio = Math.min(root.devicePixelRatio || 1, maxDpr);
            const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
            const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
            if (width === canvas.width && height === canvas.height) return false;
            canvas.width = width;
            canvas.height = height;
            return true;
        }

        return { gl, program, target, draw, drawRows, volume, resizeCanvas, get broken () { return broken; } };
    }

    root.WallpaperGL2 = { create };
})(typeof window !== 'undefined' ? window : globalThis);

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

// Shared WebGL plumbing for framebuffer-based wallpapers. Derived from the
// upstream script.js (context, formats, programs, framebuffers, blit). Every
// framebuffer can be disposed, so a resize or format switch frees what it
// replaces instead of leaking GPU memory.
//
// Formats (ext): formatRGBA, formatRG and formatR are the half-float fields;
// formatPhaseFloat is RGBA32F where a 32-bit float render target passes a probe
// (EXT_color_buffer_float, WebGL 2), else null, and formatPhaseHalf is
// formatRGBA; formatPhase defaults to the float format when there is one.
// formatBytes is plain RGBA8 for read-back. resizeDoubleFBO reallocates and
// copies the live picture when either the dimensions or the format change.

(function (root) {
    'use strict';

    // Returns the shared GPU services for `canvas`, or null without WebGL.
    function create (canvas) {
        const params = { alpha: false, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
        let gl = canvas.getContext('webgl2', params);
        const isWebGL2 = !!gl;
        if (!isWebGL2)
            gl = canvas.getContext('webgl', params) || canvas.getContext('experimental-webgl', params);
        if (!gl) return null;

        let halfFloat;
        let supportLinearFiltering;
        if (isWebGL2) {
            // WebGL 2 filters half-float textures without an extension
            // (upstream asked for the 32-bit float one and fell back to
            // blocky nearest sampling without it).
            supportLinearFiltering = true;
        } else {
            halfFloat = gl.getExtension('OES_texture_half_float');
            supportLinearFiltering = gl.getExtension('OES_texture_half_float_linear');
            if (!halfFloat) return null;
        }
        gl.clearColor(0.0, 0.0, 0.0, 1.0);

        // Enabling EXT_color_buffer_float is what makes the float formats
        // renderable (without it the half-float ones probe as incomplete on
        // some drivers and this returns null); keep the call before the probes.
        const colorBufferFloat = isWebGL2 && !!gl.getExtension('EXT_color_buffer_float');
        const halfFloatTexType = isWebGL2 ? gl.HALF_FLOAT : halfFloat.HALF_FLOAT_OES;
        let formatRGBA;
        let formatRG;
        let formatR;
        if (isWebGL2) {
            formatRGBA = supportedFormat(gl.RGBA16F, gl.RGBA, halfFloatTexType);
            formatRG = supportedFormat(gl.RG16F, gl.RG, halfFloatTexType);
            formatR = supportedFormat(gl.R16F, gl.RED, halfFloatTexType);
        } else {
            formatRGBA = supportedFormat(gl.RGBA, gl.RGBA, halfFloatTexType);
            formatRG = formatRGBA;
            formatR = formatRGBA;
        }
        if (!formatRGBA || !formatRG || !formatR) return null;
        let formatPhaseFloat = null;
        if (colorBufferFloat && supportsRenderFormat(gl.RGBA32F, gl.RGBA, gl.FLOAT))
            formatPhaseFloat = { internalFormat: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT };
        const formatBytes = { internalFormat: isWebGL2 ? gl.RGBA8 : gl.RGBA, format: gl.RGBA, type: gl.UNSIGNED_BYTE };

        const ext = {
            formatRGBA,
            formatRG,
            formatR,
            formatBytes,
            formatPhaseFloat,
            formatPhaseHalf: formatRGBA,
            formatPhase: formatPhaseFloat || formatRGBA,
            halfFloatTexType,
            supportLinearFiltering: !!supportLinearFiltering,
        };
        const linear = ext.supportLinearFiltering ? gl.LINEAR : gl.NEAREST;

        function supportedFormat (internalFormat, format, type) {
            if (!supportsRenderFormat(internalFormat, format, type)) {
                if (internalFormat === gl.R16F) return supportedFormat(gl.RG16F, gl.RG, type);
                if (internalFormat === gl.RG16F) return supportedFormat(gl.RGBA16F, gl.RGBA, type);
                return null;
            }
            return { internalFormat, format, type };
        }

        // Probes whether a format can be rendered to, then frees the probe.
        function supportsRenderFormat (internalFormat, format, type) {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, format, type, null);
            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.deleteFramebuffer(fbo);
            gl.deleteTexture(texture);
            return complete;
        }

        function addKeywords (source, keywords) {
            if (!keywords) return source;
            return keywords.map(keyword => '#define ' + keyword + '\n').join('') + source;
        }

        function compileShader (type, source, keywords) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, addKeywords(source, keywords));
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
                console.trace(gl.getShaderInfoLog(shader));
            return shader;
        }

        // A linked program with its uniform locations by name. It owns the
        // fragment shader, freed with the program; the vertex shader is shared.
        function program (vertexShader, fragmentShader) {
            const handle = gl.createProgram();
            gl.attachShader(handle, vertexShader);
            gl.attachShader(handle, fragmentShader);
            // Every vertex shader takes its one attribute, aPosition, at location 0.
            gl.bindAttribLocation(handle, 0, 'aPosition');
            gl.linkProgram(handle);
            if (!gl.getProgramParameter(handle, gl.LINK_STATUS))
                console.trace(gl.getProgramInfoLog(handle));
            gl.deleteShader(fragmentShader);
            const uniforms = {};
            const count = gl.getProgramParameter(handle, gl.ACTIVE_UNIFORMS);
            for (let i = 0; i < count; i++) {
                const name = gl.getActiveUniform(handle, i).name;
                uniforms[name] = gl.getUniformLocation(handle, name);
                // Arrays are reported as "name[0]"; also file them under "name".
                if (name.endsWith('[0]'))
                    uniforms[name.slice(0, -3)] = uniforms[name];
            }
            return {
                uniforms,
                bind () { gl.useProgram(handle); },
                dispose () { gl.deleteProgram(handle); },
            };
        }

        const baseVertexShader = compileShader(gl.VERTEX_SHADER, `
            precision highp float;

            attribute vec2 aPosition;
            varying vec2 vUv;
            varying vec2 vL;
            varying vec2 vR;
            varying vec2 vT;
            varying vec2 vB;
            uniform vec2 texelSize;

            void main () {
                vUv = aPosition * 0.5 + 0.5;
                vL = vUv - vec2(texelSize.x, 0.0);
                vR = vUv + vec2(texelSize.x, 0.0);
                vT = vUv + vec2(0.0, texelSize.y);
                vB = vUv - vec2(0.0, texelSize.y);
                gl_Position = vec4(aPosition, 0.0, 1.0);
            }
        `);

        const copyProgram = program(baseVertexShader, compileShader(gl.FRAGMENT_SHADER, `
            precision mediump float;
            precision mediump sampler2D;

            varying highp vec2 vUv;
            uniform sampler2D uTexture;

            void main () {
                gl_FragColor = texture2D(uTexture, vUv);
            }
        `));

        const quad = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quad);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
        function bindQuad () {
            gl.bindBuffer(gl.ARRAY_BUFFER, quad);
            gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        }
        bindQuad();
        gl.enableVertexAttribArray(0);

        // Draws a full-screen quad into `target` (a framebuffer, or the canvas when null).
        function blit (target, clear) {
            if (target == null) {
                gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            } else {
                gl.viewport(0, 0, target.width, target.height);
                gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
            }
            if (clear) {
                gl.clearColor(0.0, 0.0, 0.0, 1.0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        }

        // A framebuffer with one texture. `view` is the read-only handle handed
        // to renderers: it can be sampled but exposes no framebuffer to draw into.
        function createFBO (w, h, format, filter) {
            gl.activeTexture(gl.TEXTURE0);
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, format.internalFormat, w, h, 0, format.format, format.type || halfFloatTexType, null);

            const fbo = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            gl.viewport(0, 0, w, h);
            gl.clear(gl.COLOR_BUFFER_BIT);

            function attach (id) {
                gl.activeTexture(gl.TEXTURE0 + id);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                return id;
            }
            const size = { width: w, height: h, texelSizeX: 1.0 / w, texelSizeY: 1.0 / h };
            return Object.assign({
                texture,
                fbo,
                attach,
                view: Object.freeze(Object.assign({ attach }, size)),
                dispose () {
                    gl.deleteFramebuffer(fbo);
                    gl.deleteTexture(texture);
                },
            }, size);
        }

        function createDoubleFBO (w, h, format, filter) {
            let fbo1 = createFBO(w, h, format, filter);
            let fbo2 = createFBO(w, h, format, filter);
            return {
                width: w,
                height: h,
                format,
                texelSizeX: fbo1.texelSizeX,
                texelSizeY: fbo1.texelSizeY,
                get read () { return fbo1; },
                set read (value) { fbo1 = value; },
                get write () { return fbo2; },
                set write (value) { fbo2 = value; },
                swap () {
                    const temp = fbo1;
                    fbo1 = fbo2;
                    fbo2 = temp;
                },
                dispose () {
                    fbo1.dispose();
                    fbo2.dispose();
                },
            };
        }

        function sameFormat (a, b) {
            if (!a || !b) return true;
            return a.internalFormat === b.internalFormat &&
                a.format === b.format &&
                (a.type || halfFloatTexType) === (b.type || halfFloatTexType);
        }

        // Resizes a double framebuffer, keeping its picture and freeing the old pair.
        // A format change at the same size (such as RGBA16F <-> RGBA32F on a
        // Power Mode switch) also reallocates and copies across.
        function resizeDoubleFBO (target, w, h, format, filter) {
            if (target.width === w && target.height === h && sameFormat(target.format, format)) return target;
            const oldRead = target.read;
            const oldWrite = target.write;
            const read = createFBO(w, h, format, filter);
            copyProgram.bind();
            gl.uniform1i(copyProgram.uniforms.uTexture, oldRead.attach(0));
            blit(read);
            oldRead.dispose();
            oldWrite.dispose();
            target.read = read;
            target.write = createFBO(w, h, format, filter);
            target.format = format;
            target.width = w;
            target.height = h;
            target.texelSizeX = 1.0 / w;
            target.texelSizeY = 1.0 / h;
            return target;
        }

        // A repeating texture that shows white until its image has arrived.
        function createTextureAsync (url) {
            const texture = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255]));

            const handle = {
                width: 1,
                height: 1,
                attach (id) {
                    gl.activeTexture(gl.TEXTURE0 + id);
                    gl.bindTexture(gl.TEXTURE_2D, texture);
                    return id;
                },
                dispose () {
                    gl.deleteTexture(texture);
                },
            };
            const image = new Image();
            image.onload = () => {
                handle.width = image.width;
                handle.height = image.height;
                gl.bindTexture(gl.TEXTURE_2D, texture);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
            };
            image.src = url;
            return handle;
        }

        // Framebuffer size for a nominal resolution, following the canvas aspect.
        function getResolution (resolution) {
            let aspectRatio = gl.drawingBufferWidth / gl.drawingBufferHeight;
            if (aspectRatio < 1) aspectRatio = 1.0 / aspectRatio;
            const min = Math.round(resolution);
            const max = Math.round(resolution * aspectRatio);
            if (gl.drawingBufferWidth > gl.drawingBufferHeight)
                return { width: max, height: min };
            return { width: min, height: max };
        }

        // Matches the canvas to its displayed size in device pixels, capped
        // at maxDpr when one is given (the Power Mode canvas budget); true
        // if it changed.
        function resizeCanvas (maxDpr) {
            let ratio = root.devicePixelRatio || 1;
            if (typeof maxDpr === 'number' && Number.isFinite(maxDpr) && maxDpr > 0)
                ratio = Math.min(ratio, maxDpr);
            const width = Math.max(1, Math.floor(canvas.clientWidth * ratio));
            const height = Math.max(1, Math.floor(canvas.clientHeight * ratio));
            if (canvas.width === width && canvas.height === height) return false;
            canvas.width = width;
            canvas.height = height;
            return true;
        }

        return {
            gl,
            ext,
            isWebGL2,
            linear,
            canvas,
            baseVertexShader,
            compileShader,
            program,
            bindQuad,
            blit,
            createFBO,
            createDoubleFBO,
            resizeDoubleFBO,
            createTextureAsync,
            getResolution,
            resizeCanvas,
        };
    }

    const service = { create };
    root.WallpaperGL = service;
    if (root.SilkEngine) root.SilkEngine.gl = service;
    if (root.FluidFlow) root.FluidFlow.gl = service;
    if (root.FluidDrift) root.FluidDrift.gl = service;
})(typeof window !== 'undefined' ? window : globalThis);

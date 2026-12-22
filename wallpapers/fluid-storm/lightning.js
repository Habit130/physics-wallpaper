// Optional Lightning discharge brush and flash compositor for open-dye solvers.
//
// Rasterizes a line integral of Gaussian splats as additive point sprites so
// cost scales with path length instead of a full-screen pass per segment.
// While a flash lasts, its light also falls on the dye around the channel.
// Packages that do not offer Lightning (such as Fluid Flow) omit this script
// entirely, keeping their shader footprint minimal.

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine = root.SilkEngine || {};
    const FLASH_PEAK = 2 / 60;
    const FLASH_DURATION = 0.26;

    function createBrush (gpu) {
        const gl = gpu.gl;
        const vertex = gpu.compileShader(gl.VERTEX_SHADER, `
            precision highp float;
            attribute vec4 aPosition; // texture xy and weighted tangent
            uniform float diameter;
            uniform float push;
            uniform vec3 color;
            varying vec3 amount;
            void main () {
                gl_Position = vec4(2.0 * aPosition.xy - 1.0, 0.0, 1.0);
                gl_PointSize = diameter;
                amount = vec3(push * aPosition.zw, 0.0) + color * length(aPosition.zw);
            }
        `);
        const program = gpu.program(vertex, gpu.compileShader(gl.FRAGMENT_SHADER, `
            precision highp float;
            varying vec3 amount;
            void main () {
                vec2 d = 5.0 * (gl_PointCoord - 0.5);
                gl_FragColor = vec4(amount * exp(-dot(d, d)), 0.0);
            }
        `));
        gl.deleteShader(vertex);
        // Wide lights, only as bright as the dye they fall on. Drawn as squares
        // of two triangles because GPUs cap the size of points.
        const wideVertex = gpu.compileShader(gl.VERTEX_SHADER, `
            precision highp float;
            attribute vec4 aPosition; // centre, weight, corner 0 to 3
            uniform vec2 extent;
            uniform vec3 color;
            varying vec3 amount;
            varying vec2 d;
            void main () {
                vec2 corner = vec2(mod(aPosition.w, 2.0), floor(aPosition.w / 2.0)) * 2.0 - 1.0;
                gl_Position = vec4(2.0 * aPosition.xy - 1.0 + corner * extent, 0.0, 1.0);
                amount = color * aPosition.z;
                d = 2.5 * corner;
            }
        `);
        const litProgram = gpu.program(wideVertex, gpu.compileShader(gl.FRAGMENT_SHADER, `
            precision highp float;
            uniform sampler2D uDye;
            uniform vec2 texel;
            varying vec3 amount;
            varying vec2 d;
            void main () {
                float density = max(texture2D(uDye, gl_FragCoord.xy * texel).r, 0.0);
                float cover = 1.0 - exp(-2.2 * density);
                gl_FragColor = vec4(amount * exp(-dot(d, d)) * (0.03 + cover), 0.0);
            }
        `));
        gl.deleteShader(wideVertex);
        const buffer = gl.createBuffer();
        const scaledColor = new Float32Array(3);

        function draw (points, target, sigma, push, r, g, b, dye) {
            const w = target ? target.width : gl.drawingBufferWidth;
            const h = target ? target.height : gl.drawingBufferHeight;
            gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null);
            gl.viewport(0, 0, w, h);
            const active = dye ? litProgram : program;
            const u = active.uniforms;
            active.bind();
            if (dye) {
                gl.uniform1i(u.uDye, dye.attach(0));
                gl.uniform2f(u.texel, 1 / w, 1 / h);
                gl.uniform2f(u.extent, 5 * sigma * Math.min(w, h) / w, 5 * sigma * Math.min(w, h) / h);
            } else {
                gl.uniform1f(u.diameter, 5 * sigma * Math.min(w, h));
                gl.uniform1f(u.push, push / (sigma * Math.sqrt(Math.PI)));
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, points, gl.STREAM_DRAW);
            gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
            // Normalize by the Gaussian line integral, independent of the
            // vertex count or the target's resolution.
            const scale = 1 / (sigma * Math.sqrt(Math.PI));
            scaledColor[0] = r * scale;
            scaledColor[1] = g * scale;
            scaledColor[2] = b * scale;
            gl.uniform3fv(u.color, scaledColor);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.drawArrays(dye ? gl.TRIANGLES : gl.POINTS, 0, points.length / 4);
            gl.disable(gl.BLEND);
            gpu.bindQuad();
        }

        function dispose () {
            gl.deleteBuffer(buffer);
            program.dispose();
            litProgram.dispose();
        }

        return { draw, dispose };
    }

    // Midpoint quadrature along each segment. Pack tangent times arc length
    // into zw so a short segment cannot inject as much as a long one.
    function brushPoints (paths, aspect) {
        const points = [];
        for (const path of paths) {
            for (let i = 1; i < path.points.length; i++) {
                const [x, y] = path.points[i - 1];
                const dx = path.points[i][0] - x;
                const dy = path.points[i][1] - y;
                const sx = dx * Math.max(1, aspect);
                const sy = dy * Math.max(1, 1 / aspect);
                const count = Math.ceil(Math.hypot(sx, sy) / 0.0015);
                for (let j = 0; j < count; j++) {
                    const t = (j + 0.5) / count;
                    points.push(x + dx * t, y + dy * t, sx * path.gain / count, sy * path.gain / count);
                }
            }
        }
        return new Float32Array(points);
    }

    // The channel as a few dozen wide lights: merges runs of brush points,
    // because a large sprite per point would repaint the screen hundreds of times.
    function lightPoints (points) {
        const RUN = 32;
        const lights = [];
        for (let i = 0; i < points.length; i += RUN * 4) {
            const end = Math.min(points.length, i + RUN * 4);
            let x = 0, y = 0, length = 0;
            for (let j = i; j < end; j += 4) {
                const weight = Math.hypot(points[j + 2], points[j + 3]);
                x += points[j] * weight;
                y += points[j + 1] * weight;
                length += weight;
            }
            if (length > 0)
                for (const corner of [0, 1, 2, 2, 1, 3]) lights.push(x / length, y / length, length, corner);
        }
        return new Float32Array(lights);
    }

    function create (gpu) {
        const gl = gpu.gl;
        let brush = null;
        let flashes = [];

        function advance (dt) {
            // One presentation can span many fixed steps. Never expire an
            // unseen flash, even when the host presents just once a second.
            if (!flashes.length) return;
            flashes = flashes.filter(f => {
                f.age += dt;
                return f.firstDraw === null || f.age < FLASH_DURATION;
            });
        }

        function discharge (strikes, velocityTarget, dyeTarget) {
            if (!strikes || !strikes.length) return;
            for (const strike of strikes) {
                if (!brush) brush = createBrush(gpu);
                const points = brushPoints(strike.paths, gl.drawingBufferWidth / gl.drawingBufferHeight);
                brush.draw(points, velocityTarget, 0.016, strike.push, 0, 0, 0);
                brush.draw(points, dyeTarget, 0.0045, 0, strike.dye, strike.dye * strike.hue, 0);
                flashes.push({ points, lights: lightPoints(points), age: 0, firstDraw: null });
            }
        }

        function flash (tint, dye) {
            if (!flashes.length) return;
            for (const f of flashes) {
                if (f.firstDraw === null) f.firstDraw = f.age;
                const fade = f.age === f.firstDraw ? 0 : Math.max(0, f.age - FLASH_PEAK);
                const light = Math.pow(1 - fade / (FLASH_DURATION - FLASH_PEAK), 2);
                const spill = light * 1.5;
                brush.draw(f.lights, null, 0.13, 0, tint[0] * spill, tint[1] * spill, tint[2] * spill, dye);
                brush.draw(f.points, null, 0.0018, 0, light, light, light);
                const glow = light * 0.45;
                brush.draw(f.points, null, 0.012, 0, tint[0] * glow, tint[1] * glow, tint[2] * glow);
            }
        }

        function clear () {
            flashes = [];
        }

        function dispose () {
            flashes = [];
            if (brush) {
                brush.dispose();
                brush = null;
            }
        }

        return { advance, discharge, flash, clear, dispose };
    }

    const exported = { create };
    SilkEngine.lightning = exported;
    if (root.FluidFlow) root.FluidFlow.lightning = exported;
})(typeof window !== 'undefined' ? window : globalThis);

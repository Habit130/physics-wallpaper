// Run in a Fluid Vorticity browser page (docs/build.md). Exercise the actual
// production shaders in a separate canvas so the wallpaper remains untouched.
(function checkVorticityGPU () {
    'use strict';
    const gpu = Vortex.createGPU(document.createElement('canvas'));
    const { gl } = gpu;
    const solver = Vortex.createSolver(gpu);
    const settings = { ...Vortex.controller.createController().settings,
        viscosity: 50, drag: 20, flow_vitality: 0 };
    const errors = {};
    function check (name, actual, expected, tolerance) {
        const delta = Math.abs(actual - expected);
        if (!(delta < tolerance)) throw new Error(name + ': ' + actual + ' vs ' + expected);
        errors[name] = Math.max(errors[name] || 0, delta);
    }
    function read (attachment) {
        const { w, h, fbo } = attachment;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        const values = new Float32Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, values);
        check('GL', gl.getError(), 0, 1);
        return values;
    }
    for (const aspect of [1.7, 1 / 1.7]) {
        const grid = Vortex.controller.grid(aspect, 'eco');
        const { w, h, x, y } = grid;
        solver.resize(grid, 'analytic', true);
        const data = new Float32Array(2 * w * h);
        function upload (u, v) {
            for (let j = 0; j < h; j++) {
                for (let i = 0; i < w; i++) {
                    const offset = 2 * (i + j*w);
                    data[offset] = u(i,j);
                    data[offset + 1] = v(i,j);
                }
            }
            gl.bindTexture(gl.TEXTURE_2D, solver.velocity.texture);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RG, gl.FLOAT, data);
        }

        const tau = 2 * Math.PI;
        const dt = 1 / 30;
        // A pure gradient along x should be removed, including harmonics
        // arising from the 1D self-advection.
        upload(i => 0.04 * Math.sin(tau*i/w), () => 0);
        solver.step(settings, dt);
        read(solver.velocity).forEach((v,i) => {
            if (i % 4 < 2) check('projection', v, 0, 1e-5);
        });

        // Both wave numbers nonzero, with unequal physical wavelengths.
        // The transverse wave has zero self-advection in the continuum.
        const kx = 2*tau/x, ky = -tau/y;
        const length = Math.hypot(kx,ky);
        const wave = (i,j) => 0.02 * Math.sin(tau*(2*i/w - j/h) + 0.4) / length;
        for (const transverse of [false, true]) {
            const [a,b] = transverse ? [-ky,kx] : [kx,ky];
            upload((i,j) => a*wave(i,j), (i,j) => b*wave(i,j));
            solver.step(settings, dt);
            const result = read(solver.velocity);
            const decay = transverse ? Math.exp(-dt*(0.2 + 50e-6*length**2)) : 0;
            const name = transverse ? 'oblique shear' : 'oblique projection';
            for (let j = 0; j < h; j++) {
                for (let i = 0; i < w; i++) {
                    const p = 4 * (i + j*w);
                    const expected = wave(i,j) * decay;
                    check(name, result[p], a*expected, 1e-5);
                    check(name, result[p+1], b*expected, 1e-5);
                }
            }
        }

        // Exact transverse shear: (u,v) = (A sin(4πy/Ly), 0).
        const k = 2 * tau / y;
        upload((i,j) => 0.05 * Math.sin(2*tau*j/h), () => 0);
        for (let i = 0; i < 12; i++) solver.step(settings, dt);
        const amplitude = 0.05 * Math.exp(-12*dt*(0.2 + 50e-6*k*k));
        const speed = read(solver.measure('speed'));
        const curl = read(solver.measure('vorticity'));
        const ens = read(solver.measure('enstrophy'));
        for (let j = 0; j < h; j++) {
            const phase = 2*tau*j/h;
            const omega = -amplitude * Math.cos(phase) * Math.sin(2*tau/h)*h/y;
            for (let i = 0; i < w; i++) {
                const p = 4 * (i + j*w);
                check('speed', speed[p], amplitude * Math.abs(Math.sin(phase)), 5e-5);
                check('curl', curl[p], omega, 0.002);
                check('enstrophy', ens[p], 0.5*omega*omega, 0.002);
            }
        }
        upload(() => 0, i => 0.05 * Math.sin(tau*i/w));
        check('seam', read(solver.measure('vorticity'))[0], 0.05 * Math.sin(tau/w)*w/x, 1e-5);
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return errors;
})();

// All distances are in short sides L. Time is in simulation seconds.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object') module.exports = factory();
    else root.Vortex.controller = factory();
})(globalThis, function () {
    'use strict';

    const options = {
        color_palette: ['tide', 'jade', 'paper'],
        initial_seed: '',
        flow_vitality: [50, 0, 100],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        field: ['vorticity', 'speed', 'enstrophy'],
        forcing_scale: ['medium', 'large', 'small'],
        viscosity: [1, 1, 100],
        drag: [2, 1, 50],
        color_range: [100, 20, 300],
        contours: false,
        color_bar: false,
        power_mode: ['balanced', 'eco', 'high'],
    };
    const profiles = {
        eco:      { short: 128, hz: 30, dpr: 1 },
        balanced: { short: 256, hz: 60, dpr: 1.5 },
        high:     { short: 512, hz: 60, dpr: 2 },
    };

    function grid (aspect, mode) {
        const { short } = profiles[mode];
        const ratio = Math.max(aspect, 1 / aspect);
        const long = short * Math.min(4, 2 ** Math.round(Math.log2(ratio)));
        return aspect >= 1
            ? { w: long, h: short, x: aspect, y: 1 }
            : { w: short, h: long, x: 1, y: ratio };
    }

    function createController () {
        const settings = {};
        for (const [key, spec] of Object.entries(options))
            settings[key] = Array.isArray(spec) ? spec[0] : spec;

        let seed = String(Math.random());
        let hostFps = 0;
        let last = null;
        let debt = 0;
        let nextFrame = 0;
        let previous = null;
        let impulse = null;
        let restart = true;

        function apply (properties) {
            for (const [key, spec] of Object.entries(options)) {
                const value = properties?.[key]?.value;
                if (value == null) continue;
                let next = value;
                if (key === 'initial_seed' && typeof next === 'string') next = next.trim();
                if (Array.isArray(spec)) {
                    if (typeof spec[0] === 'number') {
                        if (typeof next === 'string' && next.trim()) next = Number(next);
                        if (!Number.isFinite(next)) continue;
                        next = Math.max(spec[1], Math.min(spec[2], Math.round(next)));
                    } else if (!spec.includes(value)) continue;
                } else if (typeof value !== typeof spec) continue;
                if (settings[key] === next) continue;
                settings[key] = next;
                if (key === 'initial_seed') {
                    seed = next || String(Math.random());
                    restart = true;
                }
                if (key === 'mouse_mode' || key === 'initial_seed') previous = impulse = null;
                if (key === 'power_mode' || key === 'initial_seed') resetClock();
            }
        }

        function cap (properties) {
            let fps = properties?.fps;
            if (typeof fps === 'object' && fps) fps = fps.value;
            if (fps === false || fps === null) fps = 0;
            if (typeof fps === 'string' && fps.trim()) fps = Number(fps);
            if (!Number.isFinite(fps) || fps < 0 || fps === hostFps) return;
            hostFps = fps;
            resetClock();
        }

        function resetClock () {
            last = null;
            debt = 0;
            previous = impulse = null;
        }

        // Only advance whole steps. Drop excessive backlog after a stalled frame.
        function tick (now) {
            const hz = profiles[settings.power_mode].hz;
            const fps = Math.min(hostFps || hz, hz);
            if (last === null) {
                last = now;
                nextFrame = now + 1000 / fps;
                return { steps: 0, dt: 1 / hz };
            }
            const elapsed = (now - last) / 1000;
            if (fps < hz) {
                if (now + 0.5 < nextFrame) return null;
                nextFrame += 1000 / fps;
                if (nextFrame <= now) nextFrame = now + 1000 / fps;
            }
            debt += Math.min(elapsed * hz, 4);
            last = now;
            const steps = Math.min(4, Math.floor(debt + 0.05));
            if (!steps) return null;
            debt -= steps;
            return { steps, dt: 1 / hz };
        }

        function pointer (sample, aspect) {
            const prev = previous;
            previous = sample;
            if (!sample || !prev || settings.mouse_mode === 'off' ||
                    (!sample.down && settings.mouse_mode === 'drag-only')) return;
            const dx = (sample.x - prev.x) * Math.max(1, aspect);
            const dy = (sample.y - prev.y) * Math.max(1, 1 / aspect);
            if (Math.hypot(dx, dy) > 0.15) return;
            const gain = sample.down ? 2 : 0.55;
            const u = (impulse?.[2] || 0) + gain * dx;
            const v = (impulse?.[3] || 0) + gain * dy;
            const divisor = Math.max(1, Math.hypot(u, v) / 0.16);
            impulse = [sample.x, sample.y, u / divisor, v / divisor];
        }

        return {
            settings, apply, cap, resetClock, tick, pointer,
            get seed () { return seed; },
            takeRestart () { const flag = restart; restart = false; return flag; },
            takeImpulse () { const result = impulse; impulse = null; return result; },
        };
    }

    // Seeded low-frequency Fourier modes. The small texture stores normalized
    // DFT coefficients of the complex signal u + i v, with DC at (32,32).
    const SIZE = 64;
    function spectrum (seed, domain) {
        let state = 2166136261;
        for (let i = 0; i < seed.length; i++)
            state = Math.imul(state ^ seed.charCodeAt(i), 16777619);
        function random () {
            state = (state + 0x6D2B79F5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        }

        const data = new Float32Array(SIZE * SIZE * 2);
        const center = (SIZE + 1) * SIZE;
        let band;
        let modes;
        let norm;

        function configure (scale) {
            band = scale;
            modes = [];
            norm = 0;
            const peak = { initial: 5, large: 3, medium: 4.5, small: 8 }[scale];
            const width = scale === 'initial' ? 2.5 : 0.20 * peak;
            for (let j = 0; j < SIZE / 2; j++) {
                for (let i = j === 0 ? 1 : 1 - SIZE / 2; i < SIZE / 2; i++) {
                    const x = i / domain.x;
                    const y = j / domain.y;
                    const k = Math.hypot(x, y);
                    const z = (k - peak) / width;
                    if (Math.abs(z) > 2.5) continue;
                    const weight = Math.exp(-0.5 * z * z);
                    norm += 2 * weight * weight;
                    modes.push({ offset: 2 * (i + j * SIZE), u: -y / k * weight,
                        v: x / k * weight, a: 0, b: 0 });
                }
            }
            norm = Math.sqrt(norm);
            data.fill(0);
        }

        // Exact OU transition with a 1.4 s correlation time. Independent
        // complex Gaussian coefficients have E[|z|²] = 1 before weighting.
        function sample (scale, dt, rms) {
            const fresh = band !== scale;
            if (fresh) configure(scale);
            const rho = fresh ? 0 : Math.exp(-dt / 1.4);
            const sigma = Math.sqrt(1 - rho * rho);
            const gain = rms / norm;
            for (const m of modes) {
                const radius = sigma * Math.sqrt(-Math.log(1 - random()));
                const angle = 2 * Math.PI * random();
                m.a = rho * m.a + radius * Math.cos(angle);
                m.b = rho * m.b + radius * Math.sin(angle);
                const a = gain * m.a;
                const b = gain * m.b;
                const p = center + m.offset;
                const q = center - m.offset;
                data[p] = m.u * a - m.v * b;
                data[p + 1] = m.v * a + m.u * b;
                data[q] = m.u * a + m.v * b;
                data[q + 1] = m.v * a - m.u * b;
            }
            return data;
        }
        return sample;
    }
    return { options, profiles, grid, createController, spectrum, SIZE };
});

// Fluid Vorticity: Simulation State Controller.
// All distances are in short sides L. Time is in simulation seconds.
//
// Implements the repository-wide Simulation State Controller contract
// (applyUserProperties, applyGeneralProperties, three-source pause setters,
// contextRestored, setAspect, pointer, tick, getState) over the shared
// WallpaperControllerCore kernel while retaining its legacy method aliases
// (`apply`, `cap`, `resetClock`, `takeRestart`, `takeImpulse`) and fixed-hz
// spectral step timing.

(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'));
    else
        (root.Vortex = root.Vortex || {}).controller = factory(root.WallpaperControllerCore);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core) {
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

    const PROPERTY_OPTIONS = {
        color_palette: ['tide', 'jade', 'paper'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        field: ['vorticity', 'speed', 'enstrophy'],
        forcing_scale: ['large', 'medium', 'small'],
        power_mode: ['eco', 'balanced', 'high'],
    };

    const SLIDERS = {
        flow_vitality: [0, 100],
        viscosity: [1, 100],
        drag: [1, 50],
        color_range: [20, 300],
    };

    const BOOLS = ['contours', 'color_bar'];

    const DEFAULTS = {};
    for (const [key, spec] of Object.entries(options))
        DEFAULTS[key] = Array.isArray(spec) ? spec[0] : spec;

    const SCHEMA = {
        combos: PROPERTY_OPTIONS,
        sliders: SLIDERS,
        bools: BOOLS,
        texts: ['initial_seed'],
    };

    const POWER_PROFILES = {
        eco:      { short: 128, hz: 30, dpr: 1, fpsCap: 30, maxDpr: 1 },
        balanced: { short: 256, hz: 60, dpr: 1.5, fpsCap: 60, maxDpr: 1.5 },
        high:     { short: 512, hz: 60, dpr: 2, fpsCap: 60, maxDpr: 2 },
    };
    const profiles = POWER_PROFILES;

    const { hashSeed, seededRandom, applyProperties } = core;

    function grid (aspect, mode) {
        const { short } = profiles[mode];
        const ratio = Math.max(aspect, 1 / aspect);
        const long = short * Math.min(4, 2 ** Math.round(Math.log2(ratio)));
        return aspect >= 1
            ? { w: long, h: short, x: aspect, y: 1 }
            : { w: short, h: long, x: 1, y: ratio };
    }

    function createController (opts) {
        const entropy = (opts && opts.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);

        let seed = String(entropy());
        let currentAspect = 1.6;
        let hostFps = null;
        let last = null;
        let debt = 0;
        let nextFrame = 0;
        let previous = null;
        let impulse = null;
        let restart = true;
        let hostPaused = false;
        let documentHidden = false;
        let contextLost = false;

        function effectivePaused () {
            return hostPaused || documentHidden || contextLost;
        }

        function effectiveFps () {
            const hz = profiles[settings.power_mode].hz;
            return hostFps ? Math.min(hostFps, hz) : hz;
        }

        function resetClock () {
            last = null;
            debt = 0;
            previous = impulse = null;
        }

        function syncPause (wasPaused) {
            const isPaused = effectivePaused();
            if (isPaused && !wasPaused) previous = impulse = null;
            if (!isPaused && wasPaused) resetClock();
            return isPaused;
        }

        function setPaused (paused) {
            const was = effectivePaused();
            hostPaused = !!paused;
            return syncPause(was);
        }

        function setDocumentHidden (hidden) {
            const was = effectivePaused();
            documentHidden = !!hidden;
            return syncPause(was);
        }

        function setContextLost (lost) {
            const was = effectivePaused();
            contextLost = !!lost;
            return syncPause(was);
        }

        function contextRestored () {
            if (!contextLost) return false;
            const was = effectivePaused();
            contextLost = false;
            restart = true;
            syncPause(was);
            return true;
        }

        function setAspect (aspect) {
            const value = Number(aspect);
            if (!Number.isFinite(value) || value <= 0) return;
            currentAspect = Math.min(5, Math.max(0.2, value));
        }

        function applyUserProperties (properties) {
            let reset = false;
            applyProperties(SCHEMA, settings, properties, (key, next) => {
                if (key === 'initial_seed') {
                    seed = next || String(entropy());
                    restart = true;
                    reset = true;
                }
                if (key === 'mouse_mode' || key === 'initial_seed') previous = impulse = null;
                if (key === 'power_mode' || key === 'initial_seed') resetClock();
            });
            return { reset };
        }

        function applyGeneralProperties (properties) {
            const before = hostFps;
            if (properties && typeof properties === 'object' &&
                    Object.prototype.hasOwnProperty.call(properties, 'fps')) {
                let raw = properties.fps;
                if (raw !== null && typeof raw === 'object' && 'value' in raw) raw = raw.value;
                if (raw === null || raw === false) hostFps = null;
                else if (typeof raw === 'number' || typeof raw === 'string') {
                    const fps = typeof raw === 'string' && raw.trim() === '' ? NaN : Number(raw);
                    if (Number.isFinite(fps) && fps > 0) hostFps = fps;
                    else if (fps === 0) hostFps = null;
                }
            }
            if (hostFps !== before) resetClock();
            return { hostFps, effectiveFps: effectiveFps() };
        }

        // Only advance whole steps. Drop excessive backlog after a stalled frame.
        function tick (now) {
            if (effectivePaused()) return null;
            const nowMs = Number(now);
            if (!Number.isFinite(nowMs)) return null;
            const hz = profiles[settings.power_mode].hz;
            const fps = effectiveFps();
            if (last === null || nowMs < last) {
                last = nowMs;
                nextFrame = nowMs + 1000 / fps;
                return { steps: 0, dt: 1 / hz };
            }
            const elapsed = (nowMs - last) / 1000;
            if (fps < hz) {
                if (nowMs + 0.5 < nextFrame) return null;
                nextFrame += 1000 / fps;
                if (nextFrame <= nowMs) nextFrame = nowMs + 1000 / fps;
            }
            debt += Math.min(elapsed * hz, 4);
            last = nowMs;
            const steps = Math.min(4, Math.floor(debt + 0.05));
            if (!steps) return null;
            debt -= steps;
            return { steps, dt: 1 / hz };
        }

        function pointer (sample, aspect) {
            if (effectivePaused()) {
                previous = null;
                return;
            }
            const prev = previous;
            previous = sample || null;
            if (!sample || !prev || settings.mouse_mode === 'off' ||
                    (!sample.down && settings.mouse_mode === 'drag-only')) return;
            const ratio = Number.isFinite(Number(aspect)) && Number(aspect) > 0
                ? Number(aspect)
                : currentAspect;
            const dx = (sample.x - prev.x) * Math.max(1, ratio);
            const dy = (sample.y - prev.y) * Math.max(1, 1 / ratio);
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.hypot(dx, dy) > 0.15) return;
            const gain = sample.down ? 2 : 0.55;
            const u = (impulse?.[2] || 0) + gain * dx;
            const v = (impulse?.[3] || 0) + gain * dy;
            const divisor = Math.max(1, Math.hypot(u, v) / 0.16);
            impulse = [sample.x, sample.y, u / divisor, v / divisor];
        }

        function getState () {
            return {
                settings: Object.assign({}, settings),
                seed,
                profile: Object.assign({}, profiles[settings.power_mode]),
                hostFps,
                effectiveFps: effectiveFps(),
                paused: effectivePaused(),
                hostPaused,
                documentHidden,
                contextLost,
            };
        }

        return {
            settings,
            apply: applyUserProperties,
            applyUserProperties,
            cap: applyGeneralProperties,
            applyGeneralProperties,
            setPaused,
            setDocumentHidden,
            setContextLost,
            contextRestored,
            setAspect,
            resetClock,
            tick,
            pointer,
            getState,
            get seed () { return seed; },
            takeRestart () { const flag = restart; restart = false; return flag; },
            takeImpulse () { const result = impulse; impulse = null; return result; },
        };
    }

    // Seeded low-frequency Fourier modes. The small texture stores normalized
    // DFT coefficients of the complex signal u + i v, with DC at (32,32).
    const SIZE = 64;
    function spectrum (seed, domain) {
        const random = seededRandom(hashSeed(seed));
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
        // complex Gaussian coefficients have E[|z|^2] = 1 before weighting.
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

    return {
        options,
        profiles,
        PROPERTY_OPTIONS,
        SLIDERS,
        BOOLS,
        DEFAULTS,
        POWER_PROFILES,
        grid,
        createController,
        spectrum,
        SIZE,
    };
});

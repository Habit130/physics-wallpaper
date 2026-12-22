// Event Horizon: Simulation State Controller.
//
// Pure JavaScript shared by the page and the Node tests. It owns settings,
// pacing, the camera's slow drift, the disk clock and the gas clumps a click
// drops into the disk; the renderer only draws what a frame object describes.
//
//   tick(ms) -> null | { dt, clear, time, camera: { tilt, roll, turn, lift },
//                        clumps, palette }

(function (root, factory) {
    if (typeof module === 'object' && module.exports)
        module.exports = factory(require('./controller-core.js'), require('./geodesics.js'));
    else {
        const ns = root.EventHorizon = root.EventHorizon || {};
        ns.controller = factory(root.WallpaperControllerCore, ns.geodesics);
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (core, geodesics) {
    'use strict';

    const PROPERTY_OPTIONS = {
        color_palette: ['amber-ember', 'aurora', 'rose-dusk', 'moonlit-silver'],
        mouse_mode: ['hover-drag', 'drag-only', 'off'],
        placement: ['center', 'left', 'right'],
        power_mode: ['eco', 'balanced', 'high'],
    };
    const SLIDERS = { flow_vitality: [0, 100], view_tilt: [1, 60], size: [40, 160] };
    const DEFAULTS = {
        color_palette: 'amber-ember',
        initial_seed: '',
        flow_vitality: 40,
        mouse_mode: 'hover-drag',
        view_tilt: 8,
        size: 100,
        placement: 'center',
        power_mode: 'balanced',
    };
    const SCHEMA = { combos: PROPERTY_OPTIONS, sliders: SLIDERS, texts: ['initial_seed'] };
    const POWER_PROFILES = {
        eco: { fpsCap: 30, maxDpr: 1, bloomLevels: 5 },
        balanced: { fpsCap: 60, calmFps: 30, maxDpr: 1.5, bloomLevels: 6 },
        high: { fpsCap: 60, maxDpr: 2, bloomLevels: 6 },
    };

    const VIEW = { distance: 34, fov: 0.72 };  // Schwarzschild radii; radians
    const DISK = { inner: 3, outer: 13.5 };    // from the innermost stable orbit
    // Disk angles are atan2(z, x) and grow with time, which is a turn about -y.
    const SPIN = [0, -1, 0];
    const MAX_DT = 1 / 20;
    const CLUMPS = 6;
    const CLUMP_LIFE = 26;
    const ORBIT_PACE = 14;     // light-crossing times per second at vitality 50

    function diskRate (vitality) {
        return ORBIT_PACE * vitality / 50;
    }

    function createController (options) {
        const entropy = (options && options.entropy) || Math.random;
        const settings = Object.assign({}, DEFAULTS);
        let aspect = 1.6;
        let seed, phases, clearPending, diskTime, driftTime;
        let clumps, aim, look, hold, last;

        function reseed () {
            seed = settings.initial_seed || String(entropy());
            const random = core.seededRandom(core.hashSeed('event-horizon:' + seed));
            phases = Array.from({ length: 6 }, () => random() * 2 * Math.PI);
            clearPending = true;
            diskTime = 600 * random();
            driftTime = 0;
            clumps = [];
            aim = { x: 0, y: 0 };
            look = { x: 0, y: 0 };
            hold = { turn: 0, lift: 0 };
            last = null;
        }

        function moving () {
            return clumps.length > 0 || Math.abs(aim.x - look.x) + Math.abs(aim.y - look.y) > 0.02 || last !== null && last.down;
        }

        function frameCap () {
            const { fpsCap, calmFps } = POWER_PROFILES[settings.power_mode];
            return calmFps && !moving() ? calmFps : fpsCap;
        }

        function retiming (change) {
            const before = frameCap();
            const result = change();
            if (frameCap() !== before) lifecycle.retimeGate();
            return result;
        }

        const lifecycle = core.createLifecycle({
            getProfileFpsCap: frameCap,
            onPauseEnter () { last = null; },
            onContextRestored () { clearPending = true; },
            runTimedStep: elapsed => retiming(() => step(Math.min(MAX_DT, Math.max(0, elapsed)))),
        });

        // The camera breathes over many minutes so no two hours look the same:
        // the disk closes towards a line, opens again and leans either way.
        function camera () {
            const slow = (period, phase) => Math.sin(2 * Math.PI * driftTime / period + phase);
            const open = 0.32 * slow(610, phases[0]) + 0.16 * slow(377, phases[1]);
            const tilt = Math.max(0.8, settings.view_tilt * (1 + open) + 5 * look.y + hold.lift);
            return {
                tilt: Math.min(85, tilt) * Math.PI / 180,
                roll: (7 * slow(830, phases[2]) + 4 * slow(517, phases[3]) - 11) * Math.PI / 180,
                turn: 0.00035 * driftTime * 2 * Math.PI + 0.16 * look.x + hold.turn,
            };
        }

        function step (dt) {
            const pace = settings.flow_vitality / 40;
            diskTime += dt * diskRate(settings.flow_vitality);
            driftTime += dt * Math.min(1.5, pace);
            const ease = 1 - Math.exp(-dt / 0.8);
            look.x += (aim.x - look.x) * ease;
            look.y += (aim.y - look.y) * ease;
            hold.turn *= Math.exp(-dt / 45);
            hold.lift *= Math.exp(-dt / 45);
            const turned = dt * diskRate(settings.flow_vitality);
            for (const clump of clumps) {
                clump.age += dt;
                clump.angle += turned * geodesics.orbit(clump.radius);
                // Drag draws gas slowly inwards.
                clump.radius = Math.max(DISK.inner, clump.radius - dt * 0.05);
            }
            clumps = clumps.filter(clump => clump.age < CLUMP_LIFE);
            const frame = {
                dt,
                clear: clearPending,
                time: diskTime,
                camera: camera(),
                clumps,
                palette: settings.color_palette,
            };
            clearPending = false;
            return frame;
        }

        function applyUserProperties (properties) {
            let reset = false;
            core.applyProperties(SCHEMA, settings, properties, (name, value) => {
                if (name === 'initial_seed') reset = true;
                if (name === 'mouse_mode') { last = null; if (value !== 'hover-drag') aim = { x: 0, y: 0 }; }
                if (name === 'power_mode') lifecycle.retimeGate();
            });
            if (reset) reseed();
            return { reset };
        }

        function pointer (sample, viewAspect) {
            if (viewAspect) setAspect(viewAspect);
            if (!sample || lifecycle.effectivePaused()) { last = null; return; }
            const { x, y, down } = sample;
            if (settings.mouse_mode === 'off') { last = null; return; }
            if (settings.mouse_mode === 'hover-drag') aim = { x: 2 * x - 1, y: 2 * y - 1 };
            if (down && last && last.down) {
                hold.turn += (x - last.x) * 2.4 * aspect;
                hold.lift = Math.min(60, Math.max(-60, hold.lift - (y - last.y) * 70));
            }
            last = { x, y, down: !!down };
        }

        // Where the centre of the hole sits on screen, in shorter-side units
        // from the middle, and how large the view is drawn.
        function framing () {
            const wide = Math.max(1, aspect);
            const offset = settings.placement === 'center' ? 0 : (settings.placement === 'left' ? -1 : 1) * wide * 0.2;
            return { offset, zoom: settings.size / 100 };
        }

        // A primary press drops a clump of gas near the pointer. Seen flat, the
        // disk plane under the pointer gives its orbit and angle.
        function click (x, y) {
            if (settings.mouse_mode === 'off' || lifecycle.effectivePaused()) return false;
            const view = camera();
            const { offset, zoom } = framing();
            const scale = 2 * Math.tan(VIEW.fov / 2) * VIEW.distance / zoom;
            const short = Math.min(1, aspect);
            const sx = ((x - 0.5) * aspect / short - offset) * scale;
            const sy = (y - 0.5) / short * scale;
            const px = sx * Math.cos(view.roll) + sy * Math.sin(view.roll);
            const py = -sx * Math.sin(view.roll) + sy * Math.cos(view.roll);
            const depth = py / Math.max(0.12, Math.sin(view.tilt));
            const radius = Math.min(DISK.outer * 0.92, Math.max(DISK.inner * 1.25, Math.hypot(px, depth)));
            if (clumps.length >= CLUMPS) clumps.shift();
            clumps.push({ radius, angle: Math.atan2(depth, px) - view.turn, age: 0, start: radius });
            return true;
        }

        function setAspect (value) {
            if (Number.isFinite(value) && value > 0) aspect = value;
        }

        function getState () {
            return Object.assign(lifecycle.snapshot(), {
                settings: Object.assign({}, settings),
                profile: POWER_PROFILES[settings.power_mode],
                seed,
                aspect,
                diskTime,
                clumps: clumps.length,
            });
        }

        reseed();
        return {
            applyUserProperties,
            applyGeneralProperties: lifecycle.applyGeneralProperties,
            setPaused: lifecycle.setPaused,
            setDocumentHidden: lifecycle.setDocumentHidden,
            setContextLost: lifecycle.setContextLost,
            contextRestored: lifecycle.contextRestored,
            tick: lifecycle.tick,
            step,
            pointer: (sample, viewAspect) => retiming(() => pointer(sample, viewAspect)),
            click: (x, y) => retiming(() => click(x, y)),
            framing,
            setAspect,
            getState,
        };
    }

    return { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES, VIEW, DISK, SPIN, CLUMPS, CLUMP_LIFE, diskRate };
});

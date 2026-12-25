// Shared pure-JavaScript Simulation State Controller kernel.
//
// Runs unchanged in the browser (window.WallpaperControllerCore) and in Node's
// built-in test runner. Provides deterministic seeded PRNGs, manifest-aligned
// user-property normalization, host FPS parsing, three-source pause composition
// (hostPaused || documentHidden || contextLost) and jitter-tolerant vsync frame
// pacing so every wallpaper controller shares one tested lifecycle contract.

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else
        root.WallpaperControllerCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // 32-bit FNV-1a hash of a seed string.
    function hashSeed (text) {
        let hash = 2166136261;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return hash >>> 0;
    }

    // mulberry32: a small, fast, seedable generator of floats in [0, 1).
    function seededRandom (seed) {
        let state = seed >>> 0;
        return function () {
            state = (state + 0x6D2B79F5) | 0;
            let t = Math.imul(state ^ (state >>> 15), 1 | state);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    // Normalizes one raw property value against { combos, sliders, bools, texts }.
    // Returns undefined when the name or value is invalid and should be ignored.
    function normalizeProperty (schema, name, raw) {
        const sliders = schema.sliders;
        if (sliders && Object.prototype.hasOwnProperty.call(sliders, name)) {
            if (raw === null || raw === '' || typeof raw === 'boolean' || typeof raw === 'object')
                return undefined;
            if (typeof raw === 'string' && raw.trim() === '') return undefined;
            const number = Number(raw);
            if (!Number.isFinite(number)) return undefined;
            const [min, max] = sliders[name];
            return Math.round(Math.min(max, Math.max(min, number)));
        }
        const texts = schema.texts || ['initial_seed'];
        if (texts.indexOf(name) >= 0) {
            if (raw === null || raw === undefined || typeof raw === 'object') return undefined;
            return String(raw).trim();
        }
        const bools = schema.bools;
        if (bools && bools.indexOf(name) >= 0) {
            return typeof raw === 'boolean' ? raw : undefined;
        }
        const combos = schema.combos;
        if (combos && Object.prototype.hasOwnProperty.call(combos, name)) {
            const value = String(raw);
            return combos[name].indexOf(value) >= 0 ? value : undefined;
        }
        return undefined;
    }

    // Applies a Wallpaper Engine user-property payload ({ key: { value } } or
    // bare { key: value }) in place onto `settings`. Calls `onChange(name, value, prev)`
    // for each effective change.
    function applyProperties (schema, settings, properties, onChange) {
        if (!properties || typeof properties !== 'object') return [];
        const changed = [];
        for (const name of Object.keys(properties)) {
            const entry = properties[name];
            const raw = entry !== null && typeof entry === 'object' && 'value' in entry
                ? entry.value
                : entry;
            const value = normalizeProperty(schema, name, raw);
            if (value === undefined || value === settings[name]) continue;
            const prev = settings[name];
            settings[name] = value;
            changed.push(name);
            if (onChange) onChange(name, value, prev);
        }
        return changed;
    }

    // Creates the shared runtime pacing and three-source pause state machine.
    //   getProfileFpsCap()          returns active Power Mode fpsCap (number or null)
    //   onPauseEnter()              optional hook when entering effective pause
    //   onContextRestored()         optional hook when clearing contextLost
    //   anchorTickMs(lastTickMs)    optional hook to shift retime anchor (e.g. substep remainder)
    //   runTimedStep(elapsed, intervalMs) -> frame object for tick(nowMs)
    function createLifecycle (hooks) {
        let hostFps = null;
        let lastTickMs = null;
        let nextTickDue = null;
        let hostPaused = false;
        let documentHidden = false;
        let contextLost = false;

        function effectivePaused () {
            return hostPaused || documentHidden || contextLost;
        }

        function effectiveFps () {
            const profileCap = hooks.getProfileFpsCap();
            const caps = [profileCap, hostFps]
                .filter(cap => typeof cap === 'number' && Number.isFinite(cap) && cap > 0);
            return caps.length ? Math.min.apply(null, caps) : null;
        }

        function resetGate () {
            lastTickMs = null;
            nextTickDue = null;
            if (hooks.onGateReset) hooks.onGateReset();
        }

        function retimeGate () {
            if (lastTickMs === null) return;
            const fps = effectiveFps();
            const anchor = hooks.anchorTickMs ? hooks.anchorTickMs(lastTickMs) : lastTickMs;
            nextTickDue = fps ? anchor + 1000 / fps : null;
        }

        function syncPause (wasPaused) {
            const isPaused = effectivePaused();
            if (isPaused && !wasPaused && hooks.onPauseEnter) hooks.onPauseEnter();
            if (!isPaused && wasPaused) resetGate();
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
            if (hooks.onContextRestored) hooks.onContextRestored();
            syncPause(was);
            return true;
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
            const resolved = { hostFps, effectiveFps: effectiveFps() };
            if (resolved.hostFps !== before) retimeGate();
            return resolved;
        }

        function tick (nowMs) {
            if (effectivePaused()) return null;
            const now = Number(nowMs);
            if (!Number.isFinite(now)) return null;
            const fps = effectiveFps();
            const interval = fps ? 1000 / fps : 0;
            if (lastTickMs === null || now < lastTickMs) {
                lastTickMs = now;
                nextTickDue = interval ? now + interval : null;
                return hooks.runTimedStep(0, interval);
            }
            const elapsed = now - lastTickMs;
            if (!interval) {
                lastTickMs = now;
                return hooks.runTimedStep(elapsed / 1000, 0);
            }
            if (nextTickDue === null) nextTickDue = lastTickMs + interval;
            const tolerance = Math.max(2, Math.min(4, interval * 0.12));
            if (now < nextTickDue - tolerance) return null;
            const frame = hooks.runTimedStep(elapsed / 1000, interval);
            lastTickMs = now;
            nextTickDue += interval;
            if (nextTickDue <= now - tolerance) nextTickDue = now + interval;
            return frame;
        }

        function snapshot () {
            return {
                hostFps,
                effectiveFps: effectiveFps(),
                paused: effectivePaused(),
                hostPaused,
                documentHidden,
                contextLost,
            };
        }

        return {
            effectivePaused,
            effectiveFps,
            resetGate,
            retimeGate,
            setPaused,
            setDocumentHidden,
            setContextLost,
            contextRestored,
            applyGeneralProperties,
            tick,
            snapshot,
        };
    }

    return {
        hashSeed,
        seededRandom,
        normalizeProperty,
        applyProperties,
        createLifecycle,
    };
});

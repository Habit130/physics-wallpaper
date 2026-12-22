// Thunderhead: light of the hour.
//
// Pure functions from local time to the colours and the key light the renderer
// uses, so the look can be tested and read without a GPU. Colours are linear
// radiance; exposure maps them to the display.
//
//   skyAt(hour, paletteId, moonFraction)  -> { light, sun, zenith, horizon,
//       ambient, bolt, stars, exposure, moon }
//   hourFor(option, date)   the hour a Time of Day choice stands for
//   moonFraction(date)      lit fraction and waxing flag of the real Moon

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else (root.Thunderhead = root.Thunderhead || {}).sky = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // [hour, sun, zenith, horizon, ambient, stars, exposure]
    const NIGHT = [[0.42, 0.68, 0.92], [0.0011, 0.0024, 0.0078], [0.0062, 0.0142, 0.0262], [0.0027, 0.0060, 0.0126], 1, 1.5];
    const HOURS = [
        [0, ...NIGHT],
        [4.6, ...NIGHT],
        [5.35, [0, 0, 0], [0.006, 0.013, 0.036], [0.060, 0.052, 0.072], [0.012, 0.019, 0.042], 0.45, 1.35],
        [6.05, [4.6, 1.75, 0.95], [0.013, 0.027, 0.070], [0.26, 0.120, 0.105], [0.034, 0.045, 0.092], 0.08, 1.05],
        [7.4, [6.2, 4.2, 2.7], [0.026, 0.062, 0.135], [0.25, 0.225, 0.215], [0.052, 0.076, 0.120], 0, 0.86],
        [10, [4.7, 4.4, 4.0], [0.028, 0.072, 0.145], [0.165, 0.225, 0.275], [0.058, 0.090, 0.130], 0, 0.76],
        [15, [4.7, 4.3, 3.7], [0.026, 0.068, 0.140], [0.165, 0.215, 0.260], [0.055, 0.085, 0.125], 0, 0.76],
        [17.1, [6.6, 3.7, 1.75], [0.024, 0.048, 0.115], [0.29, 0.185, 0.130], [0.048, 0.062, 0.115], 0, 0.88],
        [18.3, [6.4, 2.0, 0.72], [0.012, 0.020, 0.060], [0.25, 0.085, 0.075], [0.040, 0.050, 0.125], 0.12, 1.0],
        [18.95, [1.9, 0.34, 0.20], [0.006, 0.010, 0.036], [0.105, 0.036, 0.055], [0.018, 0.022, 0.062], 0.4, 1.25],
        [19.5, [0, 0, 0], [0.003, 0.006, 0.020], [0.028, 0.026, 0.050], [0.008, 0.012, 0.032], 0.8, 1.45],
        [20.4, ...NIGHT],
        [24, ...NIGHT],
    ];
    const BOLT = [0.62, 0.68, 1.15];

    // Palettes tint the light rather than replace it, so every hour keeps its
    // own character. Each entry multiplies one role; `mono` pulls to grey first.
    const PALETTES = {
        'natural': { mono: 0, sun: [1, 1, 1], sky: [1, 1, 1], bolt: [1, 1, 1] },
        'aurora': { mono: 0.35, sun: [0.55, 1.12, 1.18], sky: [0.92, 0.98, 1.30], bolt: [0.62, 1.12, 1.16] },
        'rose-dusk': { mono: 0.45, sun: [1.35, 0.80, 0.98], sky: [1.35, 0.76, 1.12], bolt: [1.28, 0.86, 1.02] },
        'amber-ember': { mono: 0.5, sun: [1.45, 0.92, 0.50], sky: [1.25, 0.92, 0.78], bolt: [1.5, 0.98, 0.52] },
        'moonlit-silver': { mono: 1, sun: [0.97, 1, 1.06], sky: [0.93, 1, 1.14], bolt: [0.95, 1, 1.1] },
    };

    const mix = (a, b, k) => typeof a === 'number' ? a + (b - a) * k : a.map((v, i) => v + (b[i] - v) * k);
    const wrap = hour => ((hour % 24) + 24) % 24;

    function tint (color, mono, by) {
        const grey = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
        return color.map((v, i) => (v + (grey - v) * mono) * by[i]);
    }

    function direction (azimuth, elevation) {
        const a = azimuth * Math.PI / 180;
        const e = elevation * Math.PI / 180;
        return [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
    }

    // The camera looks north: the sun rises on the right, passes behind the
    // viewer and sets on the left. By night the Moon crosses the frame.
    function keyLight (hour) {
        if (hour >= 5.35 && hour < 19.5) {
            const day = (hour - 5.35) / 14.15;
            const height = Math.sin(Math.PI * (hour - 5.75) / 13);
            return { moon: false, direction: direction(58 + 244 * day, Math.max(2.5, 58 * height)) };
        }
        const night = wrap(hour - 19.5) / 9.85;
        return { moon: true, direction: direction(-21 + 46 * night, 15.5 + 8.5 * Math.sin(Math.PI * night)) };
    }

    function skyAt (hour, paletteId, moon) {
        const h = wrap(hour);
        let i = 1;
        while (HOURS[i][0] < h) i++;
        const from = HOURS[i - 1], to = HOURS[i];
        const k = (h - from[0]) / (to[0] - from[0]);
        const at = n => mix(from[n], to[n], k * k * (3 - 2 * k));
        const p = PALETTES[paletteId] || PALETTES.natural;
        const key = keyLight(h);
        const lit = moon ? moon.fraction : 1;
        // A new Moon still leaves enough light to read the cloud by.
        const strength = key.moon ? 0.5 + 0.5 * lit : 1;
        return {
            light: key.direction,
            sun: tint(at(1), p.mono, p.sun).map(v => v * strength),
            zenith: tint(at(2), p.mono, p.sky),
            horizon: tint(at(3), p.mono, p.sky),
            ambient: tint(at(4), p.mono, p.sky),
            bolt: tint(BOLT, p.mono * 0.6, p.bolt),
            stars: at(5),
            exposure: at(6),
            moon: key.moon ? 1 : 0,
        };
    }

    // Blends two skies for smooth changes; the light direction is taken as is.
    function blend (from, to, k) {
        const out = {};
        for (const name of Object.keys(to))
            out[name] = name === 'light' || name === 'moon' ? to[name] : mix(from[name], to[name], k);
        return out;
    }

    const FIXED_HOURS = { night: 23.2, dawn: 6.05, day: 9.3, dusk: 18.3 };

    function hourFor (option, date) {
        if (option in FIXED_HOURS) return FIXED_HOURS[option];
        return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
    }

    // Mean lunar phase from a reference new moon (2000-01-06 18:14 UTC).
    function moonFraction (date) {
        const age = ((date.getTime() / 86400000 - 10962.7597) / 29.530588853) % 1;
        const phase = (age + 1) % 1;
        return { fraction: (1 - Math.cos(2 * Math.PI * phase)) / 2, waxing: phase < 0.5, phase };
    }

    return { skyAt, blend, hourFor, moonFraction, keyLight, PALETTE_IDS: Object.keys(PALETTES), FIXED_HOURS };
});

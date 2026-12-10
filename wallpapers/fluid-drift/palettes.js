// Fluid Drift: the five two-tone palettes, keyed by the color_palette value.
//
// Each palette gives the display:
//   base        the deep canvas behind the pigments (dark water)
//   a, b        pigment A (rose) and pigment B: { primary, highlight }, the
//               colour deep inside a pool and at its thin rims
//   sheen       tint of the soft surface highlight
// Colours are display-space RGB in 0..1, written as hex for readability.

(function (root) {
    'use strict';

    const FluidDrift = root.FluidDrift = root.FluidDrift || {};

    function rgb (hex) {
        const value = parseInt(hex.slice(1), 16);
        return [(value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255];
    }

    function palette (name, base, aPrimary, aHighlight, bPrimary, bHighlight, sheen) {
        return Object.freeze({
            name,
            base: rgb(base),
            a: { primary: rgb(aPrimary), highlight: rgb(aHighlight) },
            b: { primary: rgb(bPrimary), highlight: rgb(bHighlight) },
            sheen: rgb(sheen),
        });
    }

    const palettes = {
        'rose-lavender': palette('Rose & Lavender Dusk',
            '#07040a', '#d4568a', '#ffb3cf', '#7d68d8', '#cdbfff', '#ffe6f0'),
        'rose-champagne': palette('Rose & Champagne',
            '#080406', '#d9507e', '#ffb0c8', '#c99a5a', '#f6dcae', '#fff1e4'),
        'aurora': palette('Aurora Teal & Violet',
            '#03050c', '#22b4a8', '#9ff5e6', '#7650e0', '#c8b4ff', '#e8f6ff'),
        'ember': palette('Ember Amber & Crimson',
            '#070302', '#e88a2e', '#ffd08a', '#b0263e', '#f0889a', '#fff0dc'),
        'moonlit': palette('Moonlit Silver & Ice',
            '#040509', '#9aaccc', '#e4ecfa', '#4a7fa8', '#a8d4f0', '#f4f7fc'),
    };

    // A palette part-way from `from` to `to` (k from 0 to 1), for smooth switches.
    function blend (from, to, k) {
        const mix = (x, y) => x.map((value, i) => value + (y[i] - value) * k);
        const pigment = (x, y) => ({ primary: mix(x.primary, y.primary), highlight: mix(x.highlight, y.highlight) });
        return {
            name: to.name,
            base: mix(from.base, to.base),
            a: pigment(from.a, to.a),
            b: pigment(from.b, to.b),
            sheen: mix(from.sheen, to.sheen),
        };
    }

    FluidDrift.palettes = { byId: palettes, blend };
})(window);

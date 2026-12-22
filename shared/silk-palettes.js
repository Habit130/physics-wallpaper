// Shared Silk Dye palettes, keyed by the color_palette value.
//
// Each palette gives open-dye renderers the same coordinated colours:
//   base      the deep canvas tint behind the fluid
//   gradient  four stops the dye's hue coordinate (0..1) runs through
//   glow      tint of soft glow (the Silk Dye bloom and optional flashes)
//   specular  tint of highlights and sheen
// Colours are display-space RGB in 0..1, written as hex for readability.

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine = root.SilkEngine || {};

    function rgb (hex) {
        const value = parseInt(hex.slice(1), 16);
        return [(value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255];
    }

    function palette (name, base, gradient, glow, specular) {
        return Object.freeze({
            name,
            base: rgb(base),
            gradient: gradient.map(rgb),
            glow: rgb(glow),
            specular: rgb(specular),
        });
    }

    const palettes = {
        'rose-dusk': palette('Rose Dusk Pink', '#070308',
            ['#4a1230', '#a83a66', '#ec8db0', '#fcc2d3'], '#ff9cbf', '#ffe3ec'),
        'aurora': palette('Aurora Cyan-Violet', '#03040d',
            ['#2a1f74', '#7044d0', '#2bbfd6', '#b8fff0'], '#8fd8ff', '#e6f6ff'),
        'abyssal': palette('Abyssal Bioluminescence', '#010509',
            ['#05303f', '#0a6f7c', '#1ad1c2', '#9effd6'], '#3ff2d0', '#d8fff4'),
        'amber-ember': palette('Amber Ember', '#070302',
            ['#4a1406', '#a83a0c', '#ee8424', '#ffd27e'], '#ff9a3c', '#fff0d6'),
        'moonlit-silver': palette('Moonlit Silver', '#040509',
            ['#232a39', '#5a657c', '#a9b3c6', '#e6ebf4'], '#dfe6f4', '#f4f7fc'),
    };

    // A palette part-way from `from` to `to` (k from 0 to 1), for smooth switches.
    function blend (from, to, k) {
        const mix = (a, b) => a.map((value, i) => value + (b[i] - value) * k);
        return {
            name: to.name,
            base: mix(from.base, to.base),
            gradient: from.gradient.map((stop, i) => mix(stop, to.gradient[i])),
            glow: mix(from.glow, to.glow),
            specular: mix(from.specular, to.specular),
        };
    }

    const exported = { byId: palettes, blend };
    SilkEngine.palettes = exported;
    if (root.FluidFlow) root.FluidFlow.palettes = exported;
})(typeof window !== 'undefined' ? window : globalThis);

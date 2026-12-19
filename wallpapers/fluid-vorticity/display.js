'use strict';
// Fixed linear color scales. The legend and shader share the same RGB stops.
Vortex.createDisplay = function ({ gl, program, draw, sampling }, legend) {
    const maps = {
        tide: ['a5f8ff','20c4df','127799','173657','070d1c','502339','bd4730','ff993d','ffedac'],
        jade: ['cdffef','47e7b0','149281','114054','0c1024','4c234f','ab3870','fc7291','ffe3cd'],
        paper: ['143478','2a6cba','78afda','bedbec','f5f1e7','f6c9a4','e98564','c44239','7c132f'],
    };
    const quantities = {
        vorticity: { label: 'Vorticity   ω  (s⁻¹)', max: 5 },
        speed: { label: 'Speed   |u|  (L/s)', max: 0.16 },
        enstrophy: { label: 'Enstrophy   ½ω²  (s⁻²)', max: 12.5 },
    };
    const render = program(sampling + `
        uniform sampler2D src0;
        uniform vec3 stops[9];
        uniform float limit;
        uniform bool signedField;
        uniform bool contours;
        out vec4 color;
        void main () {
            float q = sampleAt(src0, uv).x / limit;
            float t = signedField ? q * 4. + 4. : q * 8.;
            float s = clamp(signedField ? t : 4. + t * 0.5, 0., 8.);
            int i = min(7, int(s));
            vec3 rgb = mix(stops[i], stops[i+1], s - float(i));
            if (contours) {
                float width = max(0.00001, fwidth(t));
                float dist = abs(t - round(t));
                float line = 1. - smoothstep(0.25, 1.0, dist / width);
                if (t > 0.5 && t < 7.5 && width < 0.65 && (!signedField || abs(t-4.) > 0.5))
                    rgb = mix(rgb, vec3(1.), 0.32 * line);
            }
            color = vec4(rgb, 1.);
        }
    `);

    function paintLegend (label, max, signed, stops) {
        const ctx = legend.getContext('2d');
        legend.width = 536;
        legend.height = 116;
        ctx.scale(2, 2);
        ctx.fillStyle = 'rgba(5,10,22,.82)';
        ctx.fillRect(0, 0, 268, 58);
        const bar = ctx.createLinearGradient(14, 0, 254, 0);
        stops.forEach((hex, i) => bar.addColorStop(i / (stops.length - 1), '#' + hex));
        ctx.fillStyle = bar;
        ctx.fillRect(14, 24, 240, 6);
        ctx.fillStyle = '#eef6ff';
        ctx.font = '11px system-ui';
        ctx.fillText(label, 14, 16);
        ctx.font = '11px monospace';
        const format = value => String(Number(value.toPrecision(4)));
        ctx.fillText(signed ? '−' + format(max) : '0', 14, 47);
        ctx.textAlign = 'center';
        ctx.fillText(signed ? '0' : format(max / 2), 134, 47);
        ctx.textAlign = 'right';
        ctx.fillText(format(max), 254, 47);
    }

    let lastKey, colors;
    return function display (fields, settings) {
        const { field, color_palette, color_range, color_bar } = settings;
        const { label, max } = quantities[field];
        const limit = max * color_range / 100;
        const signed = field === 'vorticity';
        const key = [field, color_palette, color_range, color_bar].join('/');
        if (lastKey !== key) {
            lastKey = key;
            const map = maps[color_palette];
            colors = new Float32Array(map.flatMap(hex => hex.match(/../g).map(c => parseInt(c,16) / 255)));
            legend.hidden = !color_bar;
            if (color_bar) paintLegend(label, limit, signed, signed ? map : map.slice(4));
        }
        const u = render(fields);
        gl.uniform3fv(u['stops[0]'], colors);
        gl.uniform1f(u.limit, limit);
        gl.uniform1i(u.signedField, signed);
        gl.uniform1i(u.contours, settings.contours);
        draw(null);
    };
};

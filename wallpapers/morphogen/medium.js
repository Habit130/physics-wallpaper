// Morphogen: the reacting sheet. Two chemicals per cell in one RGBA32F
// texture pair, stepped with the Gray-Scott equations.

(function (root) {
    'use strict';

    const Morphogen = root.Morphogen = root.Morphogen || {};
    const { REACTION, MAX_DABS, SEEDS } = Morphogen.controller;

    const MARGIN = 0.1;        // beyond the screen, so growth never lines up with its edge

    const CELL = `
        #define CELL(x, y) texelFetch(state, clamp(at + ivec2(x, y), ivec2(0), last), 0).xy
        `;
    const REACT = `
        uniform sampler2D state;
        uniform vec4 rates;      // feed, kill, drift, unused
        uniform vec4 weather;    // slow offsets of the climate map
        uniform vec2 span;
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy), last = textureSize(state, 0) - 1;
            vec2 c = CELL(0, 0);
            vec2 lap = 0.2 * (CELL(1, 0) + CELL(-1, 0) + CELL(0, 1) + CELL(0, -1))
                + 0.05 * (CELL(1, 1) + CELL(-1, 1) + CELL(1, -1) + CELL(-1, -1)) - c;
            // The climate differs gently from place to place, so one screen
            // holds several textures and their borders keep moving.
            vec2 p = uv * span;
            float place = sin(p.x * 3.1 + weather.x + 1.3 * sin(p.y * 2.3 + weather.y))
                * cos(p.y * 2.7 + weather.z + 1.1 * sin(p.x * 1.9 + weather.w));
            float feed = rates.x, kill = rates.y + rates.z * place;
            float burn = c.x * c.y * c.y;
            result = vec4(c.x + ${REACTION.du.toFixed(2)} * lap.x - burn + feed * (1.0 - c.x),
                c.y + ${REACTION.dv.toFixed(2)} * lap.y + burn - (feed + kill) * c.y, 0.0, 1.0);
        }
    `;
    const DAB = `
        uniform sampler2D state;
        uniform vec2 span;
        uniform vec4 dabs[${MAX_DABS}];      // x, y, radius, amount
        out vec4 result;
        void main () {
            vec2 c = texture(state, uv).xy;
            for (int i = 0; i < ${MAX_DABS}; i++) {
                vec2 d = (uv * span - dabs[i].xy) / max(dabs[i].z, 1e-4);
                float k = exp(-dot(d, d)) * abs(dabs[i].w);
                c = mix(c, dabs[i].w > 0.0 ? vec2(0.5, 0.35) : vec2(1.0, 0.0), clamp(k, 0.0, 1.0));
            }
            result = vec4(c, 0.0, 1.0);
        }
    `;
    // A bare sheet with the first dabs. With `keep` the old sheet stays in the
    // middle, cell by cell: growth keeps its width in cells, so it takes on a new
    // size at once and spreads over what is new.
    const START = `
        uniform sampler2D state;
        uniform vec2 cells;
        uniform float keep;
        uniform vec2 span;
        uniform vec4 dabs[${SEEDS}];
        out vec4 result;
        void main () {
            float k = 0.0;
            for (int i = 0; i < ${SEEDS}; i++) {
                vec2 d = (uv * span - dabs[i].xy) / dabs[i].z;
                k = max(k, 1.0 - smoothstep(0.8, 1.2, length(d)));
            }
            result = vec4(mix(vec2(1.0, 0.0), vec2(0.5, 0.35), k), 0.0, 1.0);
            ivec2 old = textureSize(state, 0), at = ivec2(gl_FragCoord.xy) + (old - ivec2(cells)) / 2;
            if (keep > 0.5 && at.x >= 0 && at.y >= 0 && at.x < old.x && at.y < old.y) result = texelFetch(state, at, 0);
        }
    `;

    // Height and slope at every cell, smooth enough to sample with filtering.
    const RELIEF = `
        uniform sampler2D state;
        out vec4 result;
        void main () {
            ivec2 at = ivec2(gl_FragCoord.xy), last = textureSize(state, 0) - 1;
            float h = CELL(0, 0).y;
            result = vec4(h, 0.5 * (CELL(1, 0).y - CELL(-1, 0).y), 0.5 * (CELL(0, 1).y - CELL(0, -1).y), 1.0);
        }
    `;

    Morphogen.createMedium = function (gpu) {
        const react = gpu.program(REACT.replace('out vec4', CELL + 'out vec4')), dabber = gpu.program(DAB), starter = gpu.program(START);
        const shaper = gpu.program(RELIEF.replace('out vec4', CELL + 'out vec4'));
        const { gl } = gpu;
        let state = null, relief = null, span = null;

        function size (aspect, patternSize, starts) {
            span = [Math.max(1, aspect) + 2 * MARGIN, Math.max(1, 1 / aspect) + 2 * MARGIN];
            const cells = span.map(side => Math.max(16, Math.round(side * REACTION.scale * 100 / patternSize)));
            if (state && state[0].w === cells[0] && state[0].h === cells[1]) return;
            const old = state;
            state = [0, 1].map(() => gpu.target(cells[0], cells[1], gl.RGBA32F, gl.NEAREST));
            if (old) {
                begin(old[0], state[0], 1, starts());
                [...old, relief].forEach(each => each.dispose());
            }
            relief = gpu.target(cells[0], cells[1], gl.RGBA16F);
        }

        function pass (program, uniforms) {
            program.use(Object.assign({ state: state[0], span }, uniforms));
            gpu.draw(state[1]);
            state.reverse();
        }

        function pack (dabs) {
            const array = new Float32Array(4 * MAX_DABS);
            dabs.forEach((d, i) => array.set([d.x + MARGIN, d.y + MARGIN, d.radius, d.amount], 4 * i));
            return { array };
        }

        function begin (from, to, keep, starts) {
            const array = new Float32Array(4 * SEEDS);
            starts.forEach((s, i) => array.set([s.x * span[0], s.y * span[1], s.radius, 1], 4 * i));
            starter.use({ state: from, cells: [to.w, to.h], keep, span, dabs: { array } });
            gpu.draw(to);
        }

        function start (starts) {
            begin(state[1], state[0], 0, starts);
        }

        function advance (frame) {
            if (frame.dabs.length) pass(dabber, { dabs: pack(frame.dabs) });
            const { feed, kill, drift, time, phases } = frame.climate;
            const turn = (period, i) => (2 * Math.PI * time / period + phases[i]) % (2 * Math.PI);
            const weather = [turn(181, 4), turn(239, 5), turn(211, 6), turn(293, 7)];
            for (let i = 0; i < frame.steps; i++) pass(react, { rates: [feed, kill, drift, 0], weather });
            shaper.use({ state: state[0] });
            gpu.draw(relief);
        }

        return { size, start, advance, get relief () { return relief; }, get span () { return span; }, MARGIN };
    };
})(window);

'use strict';

// Behaviour of the Fluid Flow Simulation State Controller, through its public
// interface only. Run: node --test tools/tests/fluid-flow-controller.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-flow');
const { createController, PROPERTY_OPTIONS } = require(path.join(PACKAGE, 'controller.js'));

const manifest = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'project.json'), 'utf8'));
const MANIFEST_PROPERTIES = manifest.general.properties;

test('every manifest default is the controller default', () => {
    const settings = createController().getState().settings;
    for (const [name, property] of Object.entries(MANIFEST_PROPERTIES))
        assert.deepEqual(settings[name], property.value, name);
    assert.deepEqual(Object.keys(settings).sort(), Object.keys(MANIFEST_PROPERTIES).sort());
});

test('every manifest combo offers exactly the values the controller accepts', () => {
    for (const [name, property] of Object.entries(MANIFEST_PROPERTIES)) {
        if (property.type !== 'combo') continue;
        assert.deepEqual(property.options.map(option => option.value), PROPERTY_OPTIONS[name], name);
    }
});

// Wallpaper Engine's payload shape: { name: { value } }.
function props (values) {
    return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }]));
}

const MANIFEST_DEFAULTS = Object.fromEntries(
    Object.entries(MANIFEST_PROPERTIES).map(([name, property]) => [name, property.value]));

test('the first full delivery of the defaults does not restart', () => {
    const controller = createController();
    assert.deepEqual(controller.applyUserProperties(props(MANIFEST_DEFAULTS)), { reset: false });
});

test('a partial delivery changes only the properties it names', () => {
    const controller = createController();
    controller.applyUserProperties(props({ color_palette: 'aurora' }));
    controller.applyUserProperties(props({ mouse_mode: 'drag-only' }));
    assert.deepEqual(controller.getState().settings,
        Object.assign({}, MANIFEST_DEFAULTS, { color_palette: 'aurora', mouse_mode: 'drag-only' }));
});

test('changing initial_seed or flow_pattern restarts the evolution', () => {
    for (const change of [{ initial_seed: 'dusk' }, { flow_pattern: 'blank-start' }]) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props(change)), { reset: true }, JSON.stringify(change));
    }
});

test('changing any other setting updates in place without a restart', () => {
    const changes = {
        visual_mode: 'silk-dye', color_palette: 'moonlit-silver', flow_vitality: 80,
        auto_rotate: '30m', mouse_mode: 'off',
    };
    for (const [name, value] of Object.entries(changes)) {
        const controller = createController();
        assert.deepEqual(controller.applyUserProperties(props({ [name]: value })), { reset: false }, name);
        assert.equal(controller.getState().settings[name], value, name);
    }
});

test('flow_vitality is clamped to 0..100 and rounded; non-numbers are ignored', () => {
    const cases = [[150, 100], [-3, 0], [45.6, 46], [12.4, 12], ['60', 60], ['abc', 60], [NaN, 60], [null, 60]];
    const controller = createController();
    for (const [input, expected] of cases) {
        controller.applyUserProperties(props({ flow_vitality: input }));
        assert.equal(controller.getState().settings.flow_vitality, expected, String(input));
    }
});

test('an unknown combo value or property is ignored', () => {
    const controller = createController();
    controller.applyUserProperties(props({ color_palette: 'neon', flow_pattern: 'spiral', surprise: 1 }));
    assert.deepEqual(controller.getState().settings, MANIFEST_DEFAULTS);
});

test('initial_seed is read as trimmed text', () => {
    const controller = createController();
    controller.applyUserProperties(props({ initial_seed: '  dusk  ' }));
    assert.equal(controller.getState().settings.initial_seed, 'dusk');
    assert.deepEqual(controller.applyUserProperties(props({ initial_seed: 'dusk' })), { reset: false });
});

const PRESETS = PROPERTY_OPTIONS.flow_pattern.filter(id => id !== 'random-cycle' && id !== 'blank-start');

// Steps a controller for `seconds` of simulated time and returns every frame.
function run (controller, seconds, dt = 1 / 60) {
    const frames = [];
    for (let i = 0, n = Math.round(seconds / dt); i < n; i++)
        frames.push(controller.step(dt));
    return frames;
}

function started (settings, options) {
    const controller = createController(options);
    controller.applyUserProperties(props(settings));
    return controller;
}

const autoSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source === 'auto'));

test('only the first step after a start clears the fluid', () => {
    const controller = started({ initial_seed: 'dusk' });
    const frames = run(controller, 2);
    assert.equal(frames[0].clear, true);
    assert.ok(frames.slice(1).every(frame => frame.clear === false));
    controller.applyUserProperties(props({ flow_pattern: 'orbital-ring-current' }));
    assert.equal(controller.step(1 / 60).clear, true);
});

test('a preset start opens with a burst of several splats', () => {
    const first = started({ initial_seed: 'dusk' }).step(1 / 60);
    assert.ok(first.splats.filter(splat => splat.source === 'auto').length >= 3);
});

test('the same seed replays the same preset, startup burst and forcing', () => {
    const a = started({ initial_seed: 'dusk' });
    const b = started({ initial_seed: 'dusk' });
    assert.equal(a.getState().preset, b.getState().preset);
    assert.deepEqual(run(a, 30), run(b, 30));
});

test('different seeds give different evolutions', () => {
    const a = run(started({ initial_seed: 'dusk', flow_pattern: 'orbital-ring-current' }), 10);
    const b = run(started({ initial_seed: 'dawn', flow_pattern: 'orbital-ring-current' }), 10);
    assert.notDeepEqual(a, b);
});

test('restarting with the same seed replays the evolution from the start', () => {
    const controller = started({ initial_seed: 'dusk' });
    const first = run(controller, 10);
    controller.applyUserProperties(props({ initial_seed: 'other' }));
    controller.applyUserProperties(props({ initial_seed: 'dusk' }));
    assert.deepEqual(run(controller, 10), first);
});

test('Random Cycle starts on each of the five presets across seeds', () => {
    const chosen = new Set();
    for (let i = 0; i < 60; i++)
        chosen.add(started({ initial_seed: 'seed-' + i }).getState().preset);
    assert.deepEqual([...chosen].sort(), [...PRESETS].sort());
});

test('an empty seed draws a fresh seed from the entropy source at every start', () => {
    const values = [0.11, 0.62, 0.93];
    const controller = createController({ entropy: () => values.shift() });
    const first = run(controller, 10);
    controller.applyUserProperties(props({ flow_pattern: 'orbital-ring-current' }));
    controller.applyUserProperties(props({ flow_pattern: 'random-cycle' }));
    const second = run(controller, 10);
    assert.notDeepEqual(second, first);
    assert.notEqual(controller.getState().seed, '');
});

test('two launches with an empty seed differ', () => {
    const a = run(createController(), 10);
    const b = run(createController(), 10);
    assert.notDeepEqual(a, b);
});

// Moves the pointer through `points` ([x, y] pairs) with the button up or down.
function stroke (controller, points, down = false) {
    for (const [x, y] of points) controller.pointer({ x, y, down });
}

const speed = splat => Math.hypot(splat.dx, splat.dy);

test('Blank Start stays dark and dormant until the first pointer stroke', () => {
    const controller = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    const frames = run(controller, 120);
    assert.equal(frames[0].clear, true);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0);
    assert.equal(controller.getState().dormant, true);
});

test('the first stroke ignites a gradual autonomous wake from its position and direction', () => {
    const controller = started({ flow_pattern: 'blank-start', initial_seed: 'dusk' });
    run(controller, 5);
    stroke(controller, [[0.3, 0.4], [0.33, 0.41]]);
    const first = controller.step(1 / 60);
    assert.ok(first.splats.some(splat => splat.source === 'pointer'));
    assert.equal(controller.getState().dormant, false);

    const frames = run(controller, 12);
    const auto = frames.map(frame => frame.splats.filter(splat => splat.source === 'auto'));
    const lead = auto.find(splats => splats.length > 0)[0];
    assert.ok(Math.hypot(lead.x - 0.33, lead.y - 0.41) < 0.08, 'starts at the spark');
    const along = (lead.dx * 0.03 + lead.dy * 0.01) / (speed(lead) * Math.hypot(0.03, 0.01));
    assert.ok(along > 0.7, 'heads the way the stroke went');

    const push = auto.map(splats => splats.reduce((sum, splat) => sum + speed(splat), 0));
    const full = Math.max(...push);
    assert.ok(push[30] < full * 0.2, 'wakes gradually');
    for (let i = 1; i < push.length; i++)
        assert.ok(Math.abs(push[i] - push[i - 1]) <= full * 0.03, 'without jumps');
});

test('Blank Start with the mouse Off stays dark whatever the pointer does', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    stroke(controller, [[0.3, 0.4], [0.35, 0.45], [0.4, 0.5]]);
    stroke(controller, [[0.4, 0.5], [0.45, 0.55], [0.5, 0.6]], true);
    const frames = run(controller, 120);
    assert.equal(frames.flatMap(frame => frame.splats).length, 0);
    assert.equal(controller.getState().dormant, true);
});

test('turning the mouse back on lets a stroke wake Blank Start', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    run(controller, 2);
    controller.applyUserProperties(props({ mouse_mode: 'hover-drag' }));
    stroke(controller, [[0.5, 0.5], [0.52, 0.5]]);
    run(controller, 1);
    assert.equal(controller.getState().dormant, false);
});

const pointerSplats = frames => frames.flatMap(frame => frame.splats.filter(splat => splat.source === 'pointer'));

// The pointer impulses one hover stroke and one drag stroke produce under a mouse mode.
function strokes (mouseMode) {
    const controller = started({ flow_pattern: 'orbital-ring-current', mouse_mode: mouseMode, initial_seed: 'dusk' });
    run(controller, 1);
    stroke(controller, [[0.4, 0.5], [0.42, 0.5], [0.44, 0.5]]);
    const hover = pointerSplats([controller.step(1 / 60)]);
    stroke(controller, [[0.44, 0.5], [0.46, 0.5], [0.48, 0.5]], true);
    const drag = pointerSplats([controller.step(1 / 60)]);
    return { hover, drag };
}

test('Hover + Drag stirs gently on hover and harder on drag', () => {
    const { hover, drag } = strokes('hover-drag');
    assert.ok(hover.length > 0 && drag.length > 0);
    assert.ok(Math.min(...drag.map(speed)) > 1.5 * Math.max(...hover.map(speed)));
    assert.ok(hover.every(splat => splat.dx > 0 && Math.abs(splat.dy) < 1e-9), 'along the stroke');
});

test('Drag Only ignores hover and stirs on drag', () => {
    const { hover, drag } = strokes('drag-only');
    assert.equal(hover.length, 0);
    assert.ok(drag.length > 0);
});

test('Off ignores hover and drag', () => {
    const { hover, drag } = strokes('off');
    assert.equal(hover.length + drag.length, 0);
});

test('a long pointer hop, as on re-entering the desktop, is not a stroke', () => {
    const controller = started({ flow_pattern: 'orbital-ring-current', initial_seed: 'dusk' });
    stroke(controller, [[0.1, 0.1], [0.9, 0.9]]);
    assert.equal(pointerSplats([controller.step(1 / 60)]).length, 0);
});

test('Flow Vitality 0 stops autonomous forcing, while the pointer still stirs', () => {
    for (const pattern of PRESETS.concat(['random-cycle'])) {
        const controller = started({ flow_pattern: pattern, flow_vitality: 0, initial_seed: 'dusk' });
        assert.equal(autoSplats(run(controller, 60)).length, 0, pattern);
    }
    const blank = started({ flow_pattern: 'blank-start', flow_vitality: 0, initial_seed: 'dusk' });
    stroke(blank, [[0.4, 0.5], [0.42, 0.5]]);
    const frames = run(blank, 60);
    assert.ok(pointerSplats(frames).length > 0);
    assert.equal(autoSplats(frames).length, 0);
});

test('lowering Flow Vitality to 0 mid-run stops forcing without a restart', () => {
    const controller = started({ flow_pattern: 'twin-vortex-orbit', initial_seed: 'dusk' });
    run(controller, 10);
    controller.applyUserProperties(props({ flow_vitality: 0 }));
    const frames = run(controller, 10);
    assert.equal(autoSplats(frames).length, 0);
    assert.ok(frames.every(frame => !frame.clear));
});

test('more Flow Vitality means stronger forcing', () => {
    const total = vitality => autoSplats(run(
        started({ flow_pattern: 'twin-vortex-orbit', flow_vitality: vitality, initial_seed: 'dusk' }), 20).slice(10))
        .reduce((sum, splat) => sum + speed(splat), 0);
    assert.ok(total(20) < total(45) && total(45) < total(90));
});

const finite = splat => ['x', 'y', 'dx', 'dy', 'dye', 'hue', 'radius'].every(key => Number.isFinite(splat[key]));

test('every preset keeps emitting bounded, finite forcing', () => {
    for (const preset of PRESETS) {
        const controller = started({ flow_pattern: preset, flow_vitality: 100, initial_seed: preset });
        const frames = run(controller, 15 * 60, 0.1);
        assert.ok(frames.every(frame => frame.splats.some(splat => splat.source === 'auto')), preset + ' never stops');
        for (const splat of autoSplats(frames)) {
            assert.ok(finite(splat), preset);
            assert.ok(splat.x >= 0 && splat.x <= 1 && splat.y >= 0 && splat.y <= 1, preset + ' stays on screen');
            assert.ok(splat.hue >= 0 && splat.hue <= 1, preset);
            assert.ok(splat.dye >= 0 && splat.dye <= 2, preset);
            assert.ok(speed(splat) <= 1000 && splat.radius > 0 && splat.radius < 1, preset);
        }
    }
});

const MINUTE = 60;

test('Random Cycle crossfades to another preset at the chosen interval without clearing', () => {
    for (const [interval, minutes] of [['10m', 10], ['30m', 30]]) {
        const controller = started({ initial_seed: 'dusk', auto_rotate: interval });
        const first = controller.getState().preset;
        run(controller, (minutes - 0.5) * MINUTE, 0.1);
        assert.equal(controller.getState().preset, first, interval + ' holds until the interval');
        assert.equal(controller.getState().nextPreset, null);

        const frames = run(controller, 2 * MINUTE);
        assert.ok(frames.every(frame => !frame.clear), interval + ' never clears');
        const state = controller.getState();
        assert.notEqual(state.preset, first, interval + ' moved on');
        assert.ok(PRESETS.includes(state.preset));
        assert.equal(state.nextPreset, null, interval + ' crossfade finished');

        const push = frames.map(frame => frame.splats.reduce((sum, splat) => sum + speed(splat), 0));
        const most = Math.max(...push);
        for (let i = 1; i < push.length; i++)
            assert.ok(Math.abs(push[i] - push[i - 1]) <= most * 0.03, interval + ' fades smoothly');
        assert.ok(Math.min(...push) > most * 0.2, interval + ' keeps flowing through the fade');
    }
});

test('during a crossfade both presets drive the fluid', () => {
    const controller = started({ initial_seed: 'dusk', auto_rotate: '10m' });
    const before = autoSplats([controller.step(0.1), controller.step(0.1)]).length / 2;
    run(controller, 10 * MINUTE + 15, 0.1);
    const state = controller.getState();
    assert.ok(state.nextPreset && state.nextPreset !== state.preset);
    assert.ok(autoSplats([controller.step(0.1)]).length > before);
});

test('the rotation order follows the seed', () => {
    const order = seed => {
        const controller = started({ initial_seed: seed, auto_rotate: '10m' });
        const seen = [controller.getState().preset];
        for (let i = 0; i < 4; i++) {
            run(controller, 11 * MINUTE, 0.1);
            seen.push(controller.getState().preset);
        }
        return seen;
    };
    assert.deepEqual(order('dusk'), order('dusk'));
});

test('Auto-Rotate Off, a fixed preset or Blank Start never rotate', () => {
    const cases = [
        { initial_seed: 'dusk', auto_rotate: 'off' },
        { initial_seed: 'dusk', flow_pattern: 'gentle-figure-8-drift', auto_rotate: '10m' },
    ];
    for (const settings of cases) {
        const controller = started(settings);
        const first = controller.getState().preset;
        for (let i = 0; i < 7; i++) {
            run(controller, 5 * MINUTE, 0.1);
            assert.equal(controller.getState().preset, first, JSON.stringify(settings));
            assert.equal(controller.getState().nextPreset, null);
        }
    }
    const blank = started({ flow_pattern: 'blank-start', auto_rotate: '10m', initial_seed: 'dusk' });
    stroke(blank, [[0.4, 0.5], [0.42, 0.5]]);
    run(blank, 25 * MINUTE, 0.1);
    assert.equal(blank.getState().nextPreset, null);
});

test('live setting changes leave the running evolution untouched', () => {
    const reference = started({ initial_seed: 'dusk' });
    run(reference, 20);
    const expected = run(reference, 20);
    const changes = { visual_mode: 'silk-dye', color_palette: 'abyssal', auto_rotate: '30m', mouse_mode: 'drag-only' };
    for (const [name, value] of Object.entries(changes)) {
        const controller = started({ initial_seed: 'dusk' });
        run(controller, 20);
        controller.applyUserProperties(props({ [name]: value }));
        assert.deepEqual(run(controller, 20), expected, name);
    }
});

test('switching Blank Start with the mouse Off to a cyclic preset starts the flow', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'off', initial_seed: 'dusk' });
    run(controller, 5);
    assert.deepEqual(controller.applyUserProperties(props({ flow_pattern: 'soft-multi-node-drift' })), { reset: true });
    const frames = run(controller, 5);
    assert.equal(controller.getState().dormant, false);
    assert.ok(frames.every(frame => frame.splats.some(splat => splat.source === 'auto')));
});

test('in Blank Start with Drag Only a hover does not wake the flow and a drag does', () => {
    const controller = started({ flow_pattern: 'blank-start', mouse_mode: 'drag-only', initial_seed: 'dusk' });
    stroke(controller, [[0.4, 0.5], [0.43, 0.5], [0.46, 0.5]]);
    assert.equal(autoSplats(run(controller, 10)).length, 0);
    assert.equal(controller.getState().dormant, true);
    stroke(controller, [[0.46, 0.5], [0.49, 0.5]], true);
    run(controller, 1);
    assert.equal(controller.getState().dormant, false);
});

'use strict';

// Cross-package contract and full-page (`index.html` -> `main.js`) lifecycle
// smoke tests for every product wallpaper under `wallpapers/` (all packages
// declaring `general.properties`, automatically covering future wallpapers).
//
// Run: node --test tools/tests/wallpaper-contract.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const controls = require('./helpers/controls.js');

const REPO_ROOT = path.join(__dirname, '..', '..');
const WALLPAPERS_DIR = path.join(REPO_ROOT, 'wallpapers');

function discoverProductPackages () {
    return fs.readdirSync(WALLPAPERS_DIR, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => {
            const dir = path.join(WALLPAPERS_DIR, entry.name);
            const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
            return { name: entry.name, dir, manifest };
        })
        .filter(pkg => pkg.manifest.general && pkg.manifest.general.properties)
        .sort((a, b) => a.name.localeCompare(b.name));
}

function collectHtmlScripts (htmlText) {
    const scripts = [];
    const pattern = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let match;
    while ((match = pattern.exec(htmlText)) !== null)
        scripts.push(match[1]);
    return scripts;
}

function createStubWebGL2 ({ failContext = false, failCompile = false, onDraw } = {}) {
    if (failContext) return () => null;
    return function getContext (kind) {
        if (kind !== 'webgl2' && kind !== 'webgl') return null;
        let lost = false;
        const noop = () => {};
        return {
            HALF_FLOAT: 0x140b,
            FLOAT: 0x1406,
            UNSIGNED_BYTE: 0x1401,
            UNSIGNED_SHORT: 0x1403,
            RGBA: 0x1908,
            RGB: 0x1907,
            RG: 0x8227,
            RED: 0x1903,
            RGBA8: 0x8058,
            RGBA16F: 0x881a,
            RG16F: 0x822f,
            R16F: 0x822d,
            RGBA32F: 0x8814,
            RG32F: 0x8230,
            NEAREST: 0x2600,
            LINEAR: 0x2601,
            CLAMP_TO_EDGE: 0x812f,
            REPEAT: 0x2901,
            TEXTURE_2D: 0x0de1,
            TEXTURE_3D: 0x806f,
            TEXTURE0: 0x84c0,
            FRAMEBUFFER: 0x8d40,
            COLOR_ATTACHMENT0: 0x8ce0,
            FRAMEBUFFER_COMPLETE: 0x8cd5,
            COLOR_BUFFER_BIT: 0x4000,
            VERTEX_SHADER: 0x8b31,
            FRAGMENT_SHADER: 0x8b30,
            COMPILE_STATUS: 0x8b81,
            LINK_STATUS: 0x8b82,
            ACTIVE_UNIFORMS: 0x8b86,
            MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
            ARRAY_BUFFER: 0x8892,
            ELEMENT_ARRAY_BUFFER: 0x8893,
            PIXEL_PACK_BUFFER: 0x88eb,
            STATIC_DRAW: 0x88e4,
            STREAM_DRAW: 0x88e0,
            STREAM_READ: 0x88e1,
            TRIANGLES: 0x0004,
            POINTS: 0x0000,
            BLEND: 0x0be2,
            ONE: 1,
            TRIANGLE_STRIP: 0x0005,
            SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
            SYNC_STATUS: 0x9114,
            SIGNALED: 0x9119,
            drawingBufferWidth: 800,
            drawingBufferHeight: 500,
            isContextLost: () => lost,
            setLost (value) { lost = value; },
            getExtension (name) {
                if (name === 'EXT_color_buffer_float' || name === 'OES_texture_float_linear')
                    return {};
                if (name === 'OES_texture_half_float') return { HALF_FLOAT_OES: 0x8d61 };
                if (name === 'OES_texture_half_float_linear') return {};
                return null;
            },
            getParameter: () => 256,
            clearColor: noop,
            clear: noop,
            viewport: noop,
            enable: noop,
            disable: noop,
            blendFunc: noop,
            blendEquation: noop,
            scissor: noop,
            activeTexture: noop,
            createTexture: () => ({}),
            bindTexture: noop,
            texParameteri: noop,
            texImage2D: noop,
            texStorage2D: noop,
            texStorage3D: noop,
            generateMipmap: noop,
            texSubImage2D: noop,
            deleteTexture: noop,
            createFramebuffer: () => ({}),
            bindFramebuffer: noop,
            framebufferTexture2D: noop,
            framebufferTextureLayer: noop,
            blitFramebuffer: noop,
            checkFramebufferStatus () { return lost ? 0 : 0x8cd5; },
            deleteFramebuffer: noop,
            createShader: () => ({}),
            shaderSource: noop,
            compileShader: noop,
            getShaderParameter () { return !failCompile && !lost; },
            getShaderInfoLog: () => 'compile error',
            deleteShader: noop,
            createProgram: () => ({}),
            attachShader: noop,
            bindAttribLocation: noop,
            linkProgram: noop,
            getProgramParameter (_, pname) {
                if (pname === 0x8b86) return 1;
                return !failCompile && !lost;
            },
            getProgramInfoLog: () => 'link error',
            getActiveUniform: () => ({ name: 'stops[0]' }),
            getUniformLocation: () => ({}),
            useProgram: noop,
            deleteProgram: noop,
            createBuffer: () => ({}),
            bindBuffer: noop,
            bufferData: noop,
            getBufferSubData: noop,
            deleteBuffer: noop,
            vertexAttribPointer: noop,
            enableVertexAttribArray: noop,
            disableVertexAttribArray: noop,
            drawElements: noop,
            drawElementsInstanced: noop,
            drawArrays: onDraw || noop,
            drawArraysInstanced: noop,
            readPixels: noop,
            fenceSync: () => ({}),
            getSyncParameter: () => 0x9119,
            deleteSync: noop,
            uniform1i: noop,
            uniform1f: noop,
            uniform1fv: noop,
            uniform2f: noop,
            uniform2fv: noop,
            uniform3f: noop,
            uniform3fv: noop,
            uniform4fv: noop,
        };
    };
}

function bootWallpaperPage (pkg, { hidden = false, readyState = 'complete', glOptions = {} } = {}) {
    const docListeners = {};
    const winListeners = {};
    const canvasListeners = {};
    const timers = [];
    const rafQueue = new Map();
    let nextRaf = 1;
    let consoleErrors = 0;

    const getContext = createStubWebGL2(glOptions);
    const canvas = {
        width: 800,
        height: 500,
        clientWidth: 800,
        clientHeight: 500,
        getContext (kind, attrs) {
            const ctx = getContext(kind, attrs);
            if (ctx) {
                Object.defineProperty(ctx, 'drawingBufferWidth', { get: () => canvas.width, configurable: true });
                Object.defineProperty(ctx, 'drawingBufferHeight', { get: () => canvas.height, configurable: true });
            }
            return ctx;
        },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: canvas.clientWidth, height: canvas.clientHeight }),
        addEventListener (type, fn) { canvasListeners[type] = fn; },
    };

    const legendCtx = {
        scale () {},
        fillRect () {},
        fillText () {},
        createLinearGradient: () => ({ addColorStop () {} }),
    };
    const legend = {
        width: 0,
        height: 0,
        hidden: true,
        getContext: () => legendCtx,
    };

    const document = {
        hidden,
        readyState,
        getElementsByTagName: tag => (tag === 'canvas' ? [canvas] : []),
        querySelector: sel => (sel === 'canvas' ? canvas : null),
        getElementById: id => (id === 'legend' ? legend : null),
        addEventListener (type, fn) { docListeners[type] = fn; },
    };

    const window = {
        document,
        devicePixelRatio: 2,
        Image: function Image () { this.width = 64; this.height = 64; },
        console: {
            error () { consoleErrors++; },
            warn () {},
            log () {},
            trace () {},
        },
        setTimeout (fn, ms) {
            timers.push({ fn, ms });
            return timers.length;
        },
        requestAnimationFrame (fn) {
            const id = nextRaf++;
            rafQueue.set(id, fn);
            return id;
        },
        cancelAnimationFrame (id) { rafQueue.delete(id); },
        addEventListener (type, fn) { winListeners[type] = fn; },
    };
    window.window = window;
    window.globalThis = window;

    const html = fs.readFileSync(path.join(pkg.dir, pkg.manifest.file), 'utf8');
    const scripts = collectHtmlScripts(html);
    assert.ok(scripts.length >= 4, `${pkg.name} scripts`);
    assert.equal(scripts[0], 'host-bridge.js', `${pkg.name} loads host-bridge.js first`);

    for (const rel of scripts) {
        const code = fs.readFileSync(path.join(pkg.dir, rel), 'utf8');
        vm.runInNewContext(code, window, { filename: `${pkg.name}/${rel}` });
    }

    function flushRaf (nowMs) {
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, fn] of entries) fn(nowMs);
        return entries.length;
    }

    return {
        window,
        document,
        canvas,
        legend,
        docListeners,
        winListeners,
        canvasListeners,
        timers,
        rafQueue,
        flushRaf,
        get consoleErrors () { return consoleErrors; },
    };
}

const PACKAGES = discoverProductPackages();

test('discovers every product wallpaper under wallpapers/', () => {
    assert.deepEqual(PACKAGES.map(p => p.name), [
        'aurelia', 'clearwater', 'event-horizon', 'fluid-drift', 'fluid-flow', 'fluid-storm', 'fluid-vorticity',
        'morphogen', 'murmuration', 'separatrix', 'thunderhead',
    ]);
});

test('aurelia: speed zero skips settled frames, refreshes on changes and resumes drawing', () => {
    let draws = 0, now = 0;
    const pkg = PACKAGES.find(p => p.name === 'aurelia');
    const { canvas, canvasListeners, window, flushRaf } = bootWallpaperPage(pkg, {
        glOptions: { onDraw () { draws++; } },
    });
    const set = values => window.wallpaperPropertyListener.applyUserProperties(values);
    function drew () {
        draws = 0;
        flushRaf(now += 50);
        return draws > 0;
    }
    set({ flow_vitality: 0 });
    assert.ok(drew());
    assert.ok(!drew());
    set({ color_palette: 'moonlit' });
    for (let i = 0; i < 30; i++) assert.ok(drew());
    drew();
    assert.ok(!drew());
    set({ jelly_count: 1 });
    assert.ok(drew());
    assert.ok(!drew());
    canvas.clientWidth = 400;
    assert.ok(drew());
    assert.ok(!drew());
    canvasListeners.webglcontextlost({ preventDefault () {} });
    canvasListeners.webglcontextrestored();
    assert.ok(drew());
    assert.ok(!drew());
    set({ flow_vitality: 40 });
    assert.ok(drew() && drew());
});

for (const pkg of PACKAGES) {
    test(`${pkg.name}: controller exports uniform cross-cutting contract matching project.json`, () => {
        const mod = require(path.join(pkg.dir, 'controller.js'));
        const { createController, PROPERTY_OPTIONS, SLIDERS, DEFAULTS, POWER_PROFILES } = mod;
        assert.equal(typeof createController, 'function');
        assert.ok(PROPERTY_OPTIONS && typeof PROPERTY_OPTIONS === 'object');
        assert.ok(SLIDERS && typeof SLIDERS === 'object');
        assert.ok(DEFAULTS && typeof DEFAULTS === 'object');
        assert.deepEqual(Object.keys(POWER_PROFILES).sort(), ['balanced', 'eco', 'high']);

        const props = controls(pkg.manifest);
        const c = createController({ entropy: () => 0.25 });
        const state = c.getState();
        assert.deepEqual(state.settings, DEFAULTS);

        for (const [key, prop] of Object.entries(props)) {
            assert.deepEqual(DEFAULTS[key], prop.value, `${pkg.name}.${key} default`);
            if (prop.type === 'combo')
                assert.deepEqual(PROPERTY_OPTIONS[key], prop.options.map(o => o.value), `${pkg.name}.${key} options`);
            if (prop.type === 'slider')
                assert.deepEqual(SLIDERS[key], [prop.min, prop.max], `${pkg.name}.${key} slider bounds`);
            if (prop.type === 'bool') {
                c.applyUserProperties({ [key]: { value: !prop.value } });
                assert.equal(c.getState().settings[key], !prop.value, `${pkg.name}.${key} accepts updates`);
                c.applyUserProperties({ [key]: { value: prop.value } });
            }
        }

        // The host hands over every manifest entry, headings included, and a
        // heading changes nothing.
        assert.deepEqual(c.applyUserProperties(pkg.manifest.general.properties), { reset: false });
        assert.deepEqual(c.getState().settings, DEFAULTS);

        // Host FPS cap parsing, malformed value rejection and three-source pause machine.
        assert.equal(c.applyGeneralProperties({ fps: { value: '24' } }).hostFps, 24);
        assert.equal(c.getState().effectiveFps, 24);
        assert.equal(c.applyGeneralProperties({ fps: -10 }).hostFps, 24);
        assert.equal(c.applyGeneralProperties({ fps: '   ' }).hostFps, 24);
        assert.equal(c.applyGeneralProperties({ fps: 0 }).hostFps, null);

        assert.equal(c.setPaused(true), true);
        assert.equal(c.tick(1000), null);
        assert.equal(c.setDocumentHidden(true), true);
        assert.equal(c.setContextLost(true), true);
        assert.equal(c.setPaused(false), true);
        assert.equal(c.contextRestored(), true);
        assert.equal(c.getState().paused, true);
        assert.equal(c.setDocumentHidden(false), false);
        assert.equal(c.contextRestored(), false);
        assert.notEqual(c.tick(2000), null);

        // Seed trim and replay determinism.
        assert.deepEqual(c.applyUserProperties({ initial_seed: { value: '  horizon-7  ' } }), { reset: true });
        assert.equal(c.getState().seed, 'horizon-7');
        assert.deepEqual(c.applyUserProperties({ initial_seed: { value: 'horizon-7' } }), { reset: false });
    });

    test(`${pkg.name}: full HTML script chain obeys WebView hidden authority, Power Mode switches and context recovery`, () => {
        const harness = bootWallpaperPage(pkg, { hidden: true, readyState: 'complete' });
        const { window, document, canvas, docListeners, winListeners, canvasListeners, timers, rafQueue, flushRaf } = harness;

        assert.equal(timers.length, 1);
        assert.equal(timers[0].ms, 400);

        // Before host connects, explicit visibilitychange pauses a hidden browser tab.
        docListeners.visibilitychange();
        assert.equal(rafQueue.size, 0);

        // Pressing mouse while paused does not latch buttonDown.
        winListeners.mousedown({ button: 0, clientX: 100, clientY: 100 });

        // First host delivery claims pause authority even while document.hidden stays true.
        window.wallpaperPropertyListener.applyUserProperties({
            power_mode: { value: 'eco' },
            mouse_mode: { value: 'drag-only' },
        });
        assert.equal(rafQueue.size, 1);
        docListeners.visibilitychange();
        assert.equal(rafQueue.size, 1);

        flushRaf(1000);
        assert.equal(canvas.width, 800); // DPR 2 capped to Eco maxDpr 1.0
        flushRaf(1040);

        // Live Power Mode switch to High raises canvas DPR cap in place without errors.
        window.wallpaperPropertyListener.applyUserProperties({ power_mode: { value: 'high' } });
        flushRaf(1080);
        assert.equal(canvas.width, 1600);

        // Context loss while host-paused defers GPU rebuild until unpaused.
        window.wallpaperPropertyListener.setPaused(true);
        assert.equal(rafQueue.size, 0);
        let prevented = false;
        canvasListeners.webglcontextlost({ preventDefault () { prevented = true; } });
        assert.equal(prevented, true);
        canvasListeners.webglcontextrestored();
        assert.equal(rafQueue.size, 0);

        window.wallpaperPropertyListener.setPaused(false);
        assert.equal(rafQueue.size, 1);
        flushRaf(2000);
        flushRaf(2040);
        assert.equal(harness.consoleErrors, 0);
    });

    test(`${pkg.name}: full HTML script chain stays silent and unscheduled when WebGL is unavailable`, () => {
        const harness = bootWallpaperPage(pkg, { hidden: false, readyState: 'complete', glOptions: { failContext: true } });
        for (const timer of harness.timers) timer.fn();
        harness.flushRaf(1000);
        assert.equal(harness.consoleErrors, 0);
        assert.equal(harness.rafQueue.size, 0);
    });
}

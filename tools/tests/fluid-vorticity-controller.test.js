'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { options, createController, spectrum, grid, SIZE } =
    require('../../wallpapers/fluid-vorticity/controller.js');
const properties = require('../../wallpapers/fluid-vorticity/project.json').general.properties;
const { createHostBridge } = require('../../wallpapers/fluid-vorticity/host-bridge.js');

test('manifest and controller agree on order, defaults, bounds and options', () => {
    const { settings } = createController();
    assert.deepEqual(Object.keys(properties), Object.keys(settings));
    Object.entries(properties).forEach(([key, prop], i) => {
        assert.equal(prop.order, i);
        assert.equal(prop.value, settings[key]);
        if (prop.type === 'slider') {
            assert.deepEqual(options[key], [prop.value, prop.min, prop.max]);
            assert.equal(prop.step, 1);
            assert.equal(prop.fraction, false);
        }
        if (prop.type === 'combo')
            assert.deepEqual(new Set(prop.options.map(o => o.value)), new Set(options[key]));
    });
});

test('buffered deliveries, partial updates and seed restart', () => {
    const bridge = createHostBridge();
    const c = createController();
    assert.ok(c.takeRestart());
    bridge.listener.applyUserProperties({ color_bar: {value:true}, viscosity: {value:'123'} });
    bridge.listener.applyUserProperties({ field: {value:'speed'}, power_mode: {value:'high'} });
    bridge.connect({ applyUserProperties: c.apply });
    c.apply({ field: {value:'invalid'}, viscosity: {value:null}, drag: {value:-2} });
    assert.equal(c.settings.color_bar, true);
    assert.equal(c.settings.viscosity, 100);
    assert.equal(c.settings.drag, 1);
    assert.equal(c.settings.field, 'speed');
    assert.equal(c.settings.power_mode, 'high');
    assert.equal(c.takeRestart(), false);
    c.apply({ initial_seed: {value:' kelvin '} });
    assert.equal(c.seed, 'kelvin');
    assert.ok(c.takeRestart());
    c.apply({ initial_seed: {value:'kelvin'} });
    assert.equal(c.takeRestart(), false);
});

test('fixed steps, frame caps, stall bound and resume', () => {
    for (const [mode, cap, fps, hz] of [['eco',0,30,30], ['balanced',0,60,60],
        ['high',24,24,60], ['balanced',20,20,60], ['eco',60,30,30]]) {
        const c = createController();
        c.apply({ power_mode: {value:mode} });
        c.cap({fps:{value:String(cap)}});
        let frames = 0, steps = 0;
        for (let i = 0; i <= 240; i++) {
            const result = c.tick(i * 1000 / 120);
            if (result) {
                assert.equal(result.dt, 1 / hz);
                steps += result.steps;
                frames++;
            }
        }
        assert.equal(frames, fps*2 + 1);
        assert.equal(steps, hz*2);
        assert.equal(c.tick(30000).steps, 4);
        c.resetClock();
        assert.equal(c.tick(90000).steps, 0);
    }
});

test('mouse impulses are bounded, consumed once and gated independently of forcing', () => {
    const c = createController();
    c.apply({ mouse_mode: {value:'drag-only'}, flow_vitality: {value:0} });
    const move = (x, down) => c.pointer({x,y:0.4,down}, 2);
    move(0.1,false);
    move(0.15,false);
    assert.equal(c.takeImpulse(), null);
    move(0.2,true);
    assert.deepEqual(c.takeImpulse(), [0.2,0.4,0.16,0]);
    assert.equal(c.takeImpulse(), null);
    move(0.8,true);
    assert.equal(c.takeImpulse(), null);
    move(0.81,true);
    c.resetClock();
    assert.equal(c.takeImpulse(), null);
    c.apply({mouse_mode:{value:'off'}});
    move(0.1,true);
    move(0.15,true);
    assert.equal(c.takeImpulse(), null);
});

test('seeded spectrum replays and forcing decorrelates, with zero drive at zero gain', () => {
    const g = grid(1.7, 'balanced');
    const a = spectrum('a',g), b = spectrum('a',g), other = spectrum('b',g);
    const first = a('medium',1/60,1).slice();
    assert.deepEqual(first, b('medium',1/60,1));
    assert.notDeepEqual(first, other('medium',1/60,1));
    const second = a('medium',1/60,1);
    assert.deepEqual(second, b('medium',1/60,1));
    assert.notDeepEqual(first, second);
    const dot = (a,b) => a.reduce((sum,x,i) => sum + x*b[i],0);
    const similarity = v => dot(first,v) / Math.sqrt(dot(first,first) * dot(v,v));
    assert.ok(similarity(second) > 0.95);
    assert.ok(Math.abs(similarity(a('medium',12,1))) < 0.5);
    assert.ok(a('medium',1/60,0).every(v => v === 0));
});

test('packed velocity is transverse at both signs of k, band limited and RMS normalized', () => {
    for (const aspect of [16/9,9/16]) {
        const g = grid(aspect,'high');
        assert.equal(Math.min(g.w,g.h),512);
        assert.equal(Math.max(g.w,g.h),1024);
        for (const [name,peak] of [['large',3],['medium',4.5],['small',8]]) {
            const sample = spectrum('modes',g);
            let power = 0;
            for (let n = 0; n < 40; n++) {
                const f = sample(name,10,1);
                const dc = SIZE*(SIZE+1);
                assert.equal(f[dc],0);
                assert.equal(f[dc+1],0);
                for (let j = 0; j < SIZE/2; j++) {
                    for (let i = j ? 1-SIZE/2 : 1; i < SIZE/2; i++) {
                        const p = dc + 2*(j*SIZE+i), q = 2*dc-p;
                        const x = i/g.x, y = j/g.y;
                        const e = f[p]**2 + f[p+1]**2 + f[q]**2 + f[q+1]**2;
                        if (!e) continue;
                        assert.ok(Math.abs(Math.hypot(x,y)-peak) <= peak*0.5);
                        assert.ok(Math.abs(x*(f[p]+f[q])+y*(f[p+1]+f[q+1])) < 1e-6);
                        assert.ok(Math.abs(x*(f[p+1]-f[q+1])+y*(f[q]-f[p])) < 1e-6);
                        power += e;
                    }
                }
            }
            assert.ok(Math.abs(Math.sqrt(power/40)-1) < 0.06);
        }
    }
});

test('createGPU probes RG32F renderability and main shell stays dark and silent without WebGL 2', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const pkg = path.join(__dirname, '..', '..', 'wallpapers', 'fluid-vorticity');

    const sandbox = { Vortex: {} };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(pkg, 'gl.js'), 'utf8'), sandbox);

    // Incomplete RG32F framebuffer returns null and disposes probe resources.
    let deletedFbo = 0;
    let deletedTex = 0;
    const incompleteGl = {
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        isContextLost: () => false,
        getExtension: name => (name === 'EXT_color_buffer_float' ? {} : null),
        createTexture: () => ({}),
        bindTexture () {},
        texParameteri () {},
        texStorage2D () {},
        createFramebuffer: () => ({}),
        bindFramebuffer () {},
        framebufferTexture2D () {},
        checkFramebufferStatus: () => 0,
        deleteFramebuffer () { deletedFbo++; },
        deleteTexture () { deletedTex++; },
    };
    assert.equal(sandbox.Vortex.createGPU({ getContext: () => incompleteGl }), null);
    assert.equal(deletedFbo, 1);
    assert.equal(deletedTex, 1);

    // Page shell starts when readyState is already complete and stays silent when GPU is null.
    let errors = 0;
    let timeoutCallback = null;
    const rafQueue = new Map();
    let nextRaf = 1;
    const canvasListeners = {};
    const canvas = {
        width: 800,
        height: 500,
        clientWidth: 800,
        clientHeight: 500,
        getContext: () => null,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 500 }),
        addEventListener (type, fn) { canvasListeners[type] = fn; },
    };
    const legend = { hidden: true };
    const window = {
        console: { error () { errors++; } },
        devicePixelRatio: 1,
        document: {
            hidden: false,
            readyState: 'complete',
            querySelector: () => canvas,
            getElementById: () => legend,
            addEventListener () {},
        },
        setTimeout (fn) { timeoutCallback = fn; return 1; },
        requestAnimationFrame (fn) {
            const id = nextRaf++;
            rafQueue.set(id, fn);
            return id;
        },
        cancelAnimationFrame (id) { rafQueue.delete(id); },
        addEventListener () {},
    };
    window.window = window;
    window.globalThis = window;

    for (const script of ['host-bridge.js', 'controller-core.js', 'controller.js', 'gl.js', 'page-shell.js', 'main.js'])
        vm.runInNewContext(fs.readFileSync(path.join(pkg, script), 'utf8'), window);

    assert.equal(typeof timeoutCallback, 'function');
    timeoutCallback();
    assert.equal(rafQueue.size, 1);

    const [[, frameFn]] = [...rafQueue.entries()];
    rafQueue.clear();
    frameFn(1000);
    assert.equal(errors, 0);
    assert.equal(rafQueue.size, 0);
});

// Shared pluggable visual renderer registry for open-dye wallpapers.
//
// A renderer draws the live fluid one way. It is registered under an id
// with a factory, and the page keeps one renderer active:
//
//   SilkEngine.renderers.register(id, (gpu, quality) => renderer)
//
// The factory activates the renderer: it compiles its programs and allocates
// its own framebuffers, sized by the optional Power Mode quality budgets.
// The renderer then answers:
//
//   resize()                  the canvas changed size; reallocate its own
//                             framebuffers, disposing those it replaces
//   setQuality(quality)       optional: adopt new budgets live, returning
//                             true when it reallocated its framebuffers
//   update(fields, dt)        advance any state of its own
//   render(fields, palette, params)
//                             draw the frame to the canvas
//   dispose()                 free everything it allocated

(function (root) {
    'use strict';

    const SilkEngine = root.SilkEngine = root.SilkEngine || {};
    const factories = {};

    const registry = {
        register (id, factory) {
            factories[id] = factory;
        },
        has (id) {
            return Object.prototype.hasOwnProperty.call(factories, id);
        },
        create (id, gpu, quality) {
            return factories[id](gpu, quality);
        },
    };

    SilkEngine.renderers = registry;
    if (root.FluidFlow) root.FluidFlow.renderers = registry;
})(typeof window !== 'undefined' ? window : globalThis);

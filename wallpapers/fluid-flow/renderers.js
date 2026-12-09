// Fluid Flow: the pluggable visual renderer registry.
//
// A renderer draws the live fluid one way. It is registered under its
// visual_mode value with a factory, and the page keeps one renderer active:
//
//   FluidFlow.renderers.register(id, gpu => renderer)
//
// The factory activates the renderer: it compiles its programs and allocates
// its own framebuffers. The renderer then answers:
//
//   resize()                  the canvas changed size; reallocate its own
//                             framebuffers, disposing those it replaces
//   update(fields, dt)        advance any state of its own (particles, trails)
//   render(fields, palette, params)
//                             draw the frame to the canvas
//   dispose()                 free everything it allocated (on a mode switch)
//
// `fields` holds read-only views of the solver's live fields: velocity, curl,
// dye (red = density, green = density x hue) and the dithering noise. Each
// view has attach(unit), width, height, texelSizeX and texelSizeY. A renderer
// samples them and never draws into them, so switching renderers leaves the
// fluid untouched. `palette` is an entry of FluidFlow.palettes; `params`
// carries { time } in seconds.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow = root.FluidFlow || {};
    const factories = {};

    FluidFlow.renderers = {
        register (id, factory) {
            factories[id] = factory;
        },
        has (id) {
            return Object.prototype.hasOwnProperty.call(factories, id);
        },
        create (id, gpu) {
            return factories[id](gpu);
        },
    };
})(window);

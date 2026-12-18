// Fluid Flow: the pluggable visual renderer registry.
//
// A renderer draws the live fluid one way. It is registered under an id
// with a factory, and the page keeps one renderer active:
//
//   FluidFlow.renderers.register(id, (gpu, quality) => renderer)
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
        create (id, gpu, quality) {
            return factories[id](gpu, quality);
        },
    };
})(window);

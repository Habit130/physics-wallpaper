// Fluid Flow: WallpaperMachine host bridge.
//
// Loaded first and run synchronously, so window.wallpaperPropertyListener
// exists in global scope before the page finishes loading. The host calls
// applyUserProperties once after load with every property, then with only the
// properties that changed. Deliveries that arrive before the page has
// connected are held and handed over, in order, when it connects.

(function (root) {
    'use strict';

    const FluidFlow = root.FluidFlow = root.FluidFlow || {};
    const held = [];
    let receiver = null;
    let delivered = false;

    root.wallpaperPropertyListener = {
        applyUserProperties (properties) {
            delivered = true;
            if (receiver) receiver(properties);
            else held.push(properties);
        },
    };

    FluidFlow.host = {
        // Sends every held and future property delivery to `onProperties`.
        connect (onProperties) {
            receiver = onProperties;
            held.splice(0).forEach(properties => onProperties(properties));
        },
        // True once the host has delivered properties at least once.
        get delivered () {
            return delivered;
        },
    };
})(window);

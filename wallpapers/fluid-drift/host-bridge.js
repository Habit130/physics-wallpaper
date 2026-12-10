// Fluid Drift: WallpaperMachine host bridge.
//
// Loaded first and run synchronously in the page, so
// window.wallpaperPropertyListener exists in global scope before the page
// finishes loading. The host calls applyUserProperties once after load with
// every property, then with only the properties that changed; it also calls
// applyGeneralProperties with the host frame-rate limit and setPaused with
// the host pause state. Deliveries that arrive before the page connects are
// held and handed over, in arrival order, when it connects.
//
// Interface (FluidDrift.host in the page; createHostBridge() returns the same
// shape around a fresh bridge, for the Node tests):
//   listener.applyUserProperties(properties)
//   listener.applyGeneralProperties(properties)
//   listener.setPaused(isPaused)
//   connect({ applyUserProperties, applyGeneralProperties, setPaused })
//       Sends every held and future delivery to the matching handler, in
//       order. A handler the page does not provide simply drops its events.
//   delivered  true once user properties have been delivered at least once.

(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports)
        module.exports = api;
    else {
        const FluidDrift = (root.FluidDrift = root.FluidDrift || {});
        const bridge = api.createHostBridge();
        root.wallpaperPropertyListener = bridge.listener;
        FluidDrift.host = {
            connect: bridge.connect,
            get delivered () { return bridge.delivered; },
        };
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    function createHostBridge () {
        const held = [];
        let receiver = null;
        let delivered = false;

        function dispatch (event) {
            if (receiver) deliver(event);
            else held.push(event);
        }

        function deliver (event) {
            const handler = receiver[event.type];
            if (typeof handler === 'function') handler(event.payload);
        }

        const listener = {
            applyUserProperties (properties) {
                delivered = true;
                dispatch({ type: 'applyUserProperties', payload: properties });
            },
            applyGeneralProperties (properties) {
                dispatch({ type: 'applyGeneralProperties', payload: properties });
            },
            setPaused (isPaused) {
                dispatch({ type: 'setPaused', payload: !!isPaused });
            },
        };

        return {
            listener,
            connect (handlers) {
                // A bare function keeps the original one-callback shape: it
                // receives user-property deliveries only.
                receiver = typeof handlers === 'function'
                    ? { applyUserProperties: handlers }
                    : handlers || {};
                held.splice(0).forEach(deliver);
            },
            get delivered () { return delivered; },
        };
    }

    return { createHostBridge };
});

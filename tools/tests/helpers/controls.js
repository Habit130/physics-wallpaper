'use strict';

// The settings a wallpaper's controller owns: every property of its manifest
// except the section headings, which only lay out the host's panel.
module.exports = manifest => Object.fromEntries(
    Object.entries(manifest.general.properties).filter(([, property]) => property.type !== 'group'));

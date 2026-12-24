// Murmuration: the flock. Pure JavaScript shared by the page and the Node
// tests, after the StarDisplay model of Hildenbrandt, Carere and Hemelrijk
// (2010): each bird minds only its seven nearest neighbours, keeps its
// distance, matches their heading and closes up. Instead of circling a fixed
// roost, the birds follow a leading path, each a little earlier or later and to
// its own side, which folds and stretches the flock.
//
// Lengths are metres, times seconds. x runs to the right, y up, z towards the
// viewer; the screen is VIEW metres tall at z = 0.

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else (root.Murmuration = root.Murmuration || {}).flock = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const VIEW = 100;
    const EYE = 190;           // the viewer's distance from z = 0
    const MIDDLE = VIEW / 2;   // height of the viewer's eye
    const STEP = 1 / 30;
    const NEIGHBOURS = 7;
    const CELL = 1.6;          // search grid; a neighbour is at most two cells away
    const REFRESH = 6;         // a bird looks round for new neighbours every sixth step
    const CRUISE = 11, SLOWEST = 7, FASTEST = 22;
    const APART = 1.15;        // birds closer than this push away
    const MAX_ACCELERATION = 26; // up to three times that in fright
    const FEAR = 15;           // how near a falcon is noticed
    const LOW = 27, HIGH = 88; // the air the flock keeps to
    const KNOTS = 48;          // samples of the path from the last bird to the first

    function createFlock (max, random) {
        const p = new Float32Array(3 * max), v = new Float32Array(3 * max);
        const before = new Float32Array(3 * max), near = new Int32Array(NEIGHBOURS * max).fill(-1);
        const place = new Float32Array(3 * max), beat = new Float32Array(max);
        const cellOf = new Int32Array(max), order = new Int32Array(max);
        let heads = new Int32Array(1), count = 0, tick = 0;
        // Where each bird belongs: along the path (-1..1, crowded in the
        // middle) and to its sides (within the unit disc).
        for (let i = 0; i < max; i++) {
            const u = 2 * random() - 1, far = Math.sqrt(random()), turn = 2 * Math.PI * random();
            place[3 * i] = u * (0.35 + 0.65 * u * u);
            place[3 * i + 1] = far * Math.cos(turn);
            place[3 * i + 2] = far * Math.sin(turn);
            beat[i] = random();
        }

        // Where bird i belongs now: on the path, plus its own offset to the
        // sides. Fills `goal` with a point and a velocity.
        const goal = new Float64Array(6);
        function aim (path, i) {
            const along = (place[3 * i] + 1) / 2 * KNOTS, knot = Math.min(KNOTS - 1, Math.floor(along));
            const k = along - knot, row = 12 * knot, u = place[3 * i + 1], w = place[3 * i + 2];
            for (let c = 0; c < 6; c++) goal[c] = path[row + c] + (path[row + 12 + c] - path[row + c]) * k;
            for (let c = 0; c < 3; c++) goal[c] += u * path[row + 6 + c] + w * path[row + 9 + c];
        }

        // New birds appear where they belong, already flying.
        function setCount (wanted, path) {
            for (let i = count; i < wanted; i++) {
                aim(path, i);
                for (let k = 0; k < 3; k++) {
                    p[3 * i + k] = before[3 * i + k] = goal[k];
                    v[3 * i + k] = goal[3 + k];
                }
                near.fill(-1, NEIGHBOURS * i, NEIGHBOURS * (i + 1));
            }
            if (wanted < count)
                for (let i = 0; i < NEIGHBOURS * wanted; i++) if (near[i] >= wanted) near[i] = -1;
            count = wanted;
        }

        const lo = [0, 0, 0], dims = [1, 1, 1];
        function sortIntoCells () {
            const hi = [-Infinity, -Infinity, -Infinity];
            lo.fill(Infinity);
            for (let i = 0; i < 3 * count; i++) {
                const k = i % 3;
                if (p[i] < lo[k]) lo[k] = p[i];
                if (p[i] > hi[k]) hi[k] = p[i];
            }
            for (let k = 0; k < 3; k++) dims[k] = Math.min(128, Math.floor((hi[k] - lo[k]) / CELL) + 1);
            const cells = dims[0] * dims[1] * dims[2];
            if (heads.length < cells + 1) heads = new Int32Array(2 * cells + 1);
            heads.fill(0, 0, cells + 1);
            for (let i = 0; i < count; i++) {
                const c = cell(3 * i, 0) + dims[0] * (cell(3 * i, 1) + dims[1] * cell(3 * i, 2));
                cellOf[i] = c;
                heads[c + 1]++;
            }
            for (let c = 0; c < cells; c++) heads[c + 1] += heads[c];
            for (let i = count - 1; i >= 0; i--) order[--heads[cellOf[i] + 1]] = i;
            // heads[c + 1] is now the first bird of cell c.
        }
        function cell (at, k) { return Math.min(dims[k] - 1, Math.floor((p[at + k] - lo[k]) / CELL)); }

        const best = new Float64Array(NEIGHBOURS), who = new Int32Array(NEIGHBOURS);
        function look (i) {
            best.fill(Infinity);
            who.fill(-1);
            const cells = dims[0] * dims[1] * dims[2];
            const cx = cell(3 * i, 0), cy = cell(3 * i, 1), cz = cell(3 * i, 2);
            for (let z = Math.max(0, cz - 1); z <= Math.min(dims[2] - 1, cz + 1); z++)
                for (let y = Math.max(0, cy - 1); y <= Math.min(dims[1] - 1, cy + 1); y++)
                    for (let x = Math.max(0, cx - 1); x <= Math.min(dims[0] - 1, cx + 1); x++) {
                        const c = x + dims[0] * (y + dims[1] * z);
                        const end = c + 1 < cells ? heads[c + 2] : count;
                        for (let s = heads[c + 1]; s < end; s++) {
                            const j = order[s];
                            if (j === i) continue;
                            const dx = p[3 * j] - p[3 * i], dy = p[3 * j + 1] - p[3 * i + 1], dz = p[3 * j + 2] - p[3 * i + 2];
                            const d = dx * dx + dy * dy + dz * dz;
                            if (d >= best[NEIGHBOURS - 1]) continue;
                            let at = NEIGHBOURS - 1;
                            while (at > 0 && best[at - 1] > d) { best[at] = best[at - 1]; who[at] = who[at - 1]; at--; }
                            best[at] = d;
                            who[at] = j;
                        }
                    }
            near.set(who, NEIGHBOURS * i);
        }

        // One STEP. `path` holds KNOTS + 1 rows from place -1 to 1: a point, its
        // velocity, and the two half-widths of the flock there, as 12 numbers.
        // `falcons` are { x, y, z } or { x, y, sight: true }.
        function step (path, falcons) {
            before.set(p.subarray(0, 3 * count));
            sortIntoCells();
            for (let i = 0; i < count; i++) {
                if (i % REFRESH === tick % REFRESH || near[NEIGHBOURS * i] < 0) look(i);
                const at = 3 * i, x = p[at], y = p[at + 1], z = p[at + 2];
                let ax = 0, ay = 0, az = 0, mx = 0, my = 0, mz = 0, hx = 0, hy = 0, hz = 0, n = 0;
                for (let k = 0; k < NEIGHBOURS; k++) {
                    const j = 3 * near[NEIGHBOURS * i + k];
                    if (j < 0) break;
                    const dx = p[j] - x, dy = p[j + 1] - y, dz = p[j + 2] - z;
                    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-4;
                    if (d < APART) {
                        const push = 16 * (1 - d / APART) / d;
                        ax -= dx * push; ay -= dy * push; az -= dz * push;
                    }
                    mx += dx; my += dy; mz += dz;
                    hx += v[j]; hy += v[j + 1]; hz += v[j + 2];
                    n++;
                }
                const vx = v[at], vy = v[at + 1], vz = v[at + 2];
                if (n) {
                    ax += 1.1 * mx / n + 2.2 * (hx / n - vx);
                    ay += 1.1 * my / n + 2.2 * (hy / n - vy);
                    az += 1.1 * mz / n + 2.2 * (hz / n - vz);
                }
                // Fright comes first: it loosens the bird's hold on its place.
                let calm = 1;
                for (const f of falcons) {
                    // A falcon with `sight` stands everywhere along the
                    // viewer's line through (x, y) on the screen plane.
                    const away = f.sight ? 1 - z / EYE : 1;
                    const dx = x - f.x * away, dy = y - MIDDLE - (f.y - MIDDLE) * away, dz = f.sight ? 0 : z - f.z;
                    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-3;
                    if (d < FEAR) {
                        const push = 90 * (1 - d / FEAR) / d;
                        calm = Math.min(calm, d / FEAR);
                        ax += dx * push; ay += dy * push; az += dz * push;
                    }
                }
                aim(path, i);
                const gx = 0.55 * (goal[0] - x) + 0.9 * (goal[3] - vx);
                const gy = 0.55 * (goal[1] - y) + 0.9 * (goal[4] - vy);
                const gz = 0.55 * (goal[2] - z) + 0.9 * (goal[5] - vz);
                const g = Math.sqrt(gx * gx + gy * gy + gz * gz), ease = calm * (g > 13 ? 13 / g : 1);
                ax += gx * ease; ay += gy * ease; az += gz * ease;
                ax += 5 * (random() - 0.5); ay += 5 * (random() - 0.5); az += 5 * (random() - 0.5);
                let speed = Math.sqrt(vx * vx + vy * vy + vz * vz) + 1e-4;
                const drive = 0.5 * (CRUISE - speed) / speed;
                ax += vx * drive; ay += vy * drive; az += vz * drive;
                if (y < LOW) ay += 1.5 * (LOW - y);
                const pull = Math.sqrt(ax * ax + ay * ay + az * az);
                const most = MAX_ACCELERATION * (3 - 2 * calm), cap = pull > most ? most / pull : 1;
                let nx = vx + ax * cap * STEP, ny = vy + ay * cap * STEP, nz = vz + az * cap * STEP;
                speed = Math.sqrt(nx * nx + ny * ny + nz * nz) + 1e-4;
                const fit = speed < SLOWEST ? SLOWEST / speed : speed > FASTEST ? FASTEST / speed : 1;
                v[at] = nx * fit; v[at + 1] = ny * fit; v[at + 2] = nz * fit;
            }
            for (let i = 0; i < 3 * count; i++) p[i] += v[i] * STEP;
            tick++;
        }

        function centre () {
            const c = [0, 0, 0];
            for (let i = 0; i < 3 * count; i++) c[i % 3] += p[i] / count;
            return c;
        }

        return { setCount, step, centre, positions: p, place, velocities: v, before, near, beat, get count () { return count; } };
    }

    return { createFlock, KNOTS, VIEW, EYE, MIDDLE, STEP, NEIGHBOURS, REFRESH, CELL, CRUISE, SLOWEST, FASTEST, FEAR, LOW, HIGH };
});

// Parametric meshes, one indexed grid per level of detail. The same profile
// positions the rim and the roots of the fishing filaments on every stroke.
(function (root) {
    'use strict';
    const { LINK, KNOTS } = root.Aurelia;

    const COMMON = `
        uniform vec3 ice, gold, silk;
        uniform float signal, light, beat;
        float sq(float x) { return x*x; }
        float gauss(float x) { return exp(-x*x); }
        float flash(float delay) { return gauss((signal - delay - 0.33) * 4.5); }
    `;
    const VERTEX = COMMON + `
        uniform vec2 grid, centre;
        uniform float radius, aspect, roll, pitch, turn, squeeze, pixel, clock;
        const float tau = 6.2831853;
        vec2 coord() {
            int stride = int(grid.x) + 1;
            return vec2(gl_VertexID % stride, gl_VertexID / stride) / grid;
        }
        vec2 project(vec3 p) {
            vec2 q = vec2(p.x, p.y*cos(pitch) + p.z*sin(pitch));
            return mat2(cos(roll), -sin(roll), sin(roll), cos(roll)) * q;
        }
        void place(vec2 q) {
            gl_Position = vec4(2.0 * (centre + q * radius / vec2(aspect, 1.0)) - 1.0, 0.0, 1.0);
        }
        // The outer margin contracts more than the crown. The sixteen lobes
        // curl late in the stroke, with a small travelling wave along the lip.
        vec3 hood(float a, float v) {
            float lobe = cos(16.0*a);
            float ripple = sin(5.0*a + beat) + 0.35*sin(11.0*a - beat);
            float arc = v * (1.675 + squeeze*0.49);
            float edge = pow(v, 6.0);
            float r = sin(arc) * (1.0 - 0.14*squeeze) *
                (1.0 + (0.014*lobe + 0.019*ripple)*v + 0.024*edge*lobe);
            float h = (cos(arc) + 0.11 + 0.28*squeeze) * 0.85
                + edge*(0.055*ripple - 0.047*lobe + 0.016*cos(48.0*a));
            return vec3(r*cos(a+turn), h, r*sin(a+turn));
        }
    `;
    const DOME = VERTEX + `
        out vec2 st;
        out vec3 n;
        out float depth;
        void main() {
            st = coord();
            float a = tau * st.x, v = st.y;
            vec3 p = hood(a, v);
            float arc = v * (1.675 + 0.49*squeeze);
            float az = a + turn + 0.094*sin(16.0*a)*v;
            vec3 normal = normalize(vec3(sin(arc)*cos(az), 1.13*cos(arc), sin(arc)*sin(az)));
            n = vec3(project(normal), normal.z*cos(pitch)-normal.y*sin(pitch));
            depth = p.z;
            place(project(p));
        }
    `;
    const MEMBRANE = COMMON + `
        in vec2 st;
        in vec3 n;
        in float depth;
        out vec4 frag;
        float line(float d, float w, float aa) {
            float width = max(aa*0.65, w);
            return gauss(d/width)*w/width;
        }
        float hash(vec2 p) {
            vec3 q = fract(p.xyx * vec3(0.1031,0.1030,0.0973));
            q += dot(q, q.yzx + 33.33);
            return fract((q.x+q.y)*q.z);
        }
        void main() {
            float a = st.x*6.2831853, v = st.y;
            float side = smoothstep(-0.8, 0.7, depth);
            float facing = abs(n.z);
            float fresnel = pow(max(0.0,1.0-facing),3.5);
            float crown = max(0.0,dot(n,vec3(-0.42,0.84,0.34)));
            float ripple = sin(5.0*a+v*13.0) + 0.5*sin(31.0*a-33.0*v);
            float rib = 8.0*a + v*0.18*ripple;
            float lens = sq(cos(rib));
            float strand = abs(sin(rib));
            float aa = fwidth(rib);
            float vein = line(strand, 0.053, aa);
            // Narrow paired branches meet the main canal in a series of forks.
            float branch = abs(strand - 0.68*sq(sin(v*8.3 + 0.18*ripple)));
            float web = line(branch, 0.019, aa);
            float grain = sin(12.0*rib + 1.8*sin(40.0*v + a*7.0));
            float sheen = sq(lens)*(0.72+0.28*grain*(1.0-smoothstep(0.04,0.22,aa)));
            float fire = flash(v*0.67);
            float lip = line(1.0-v,0.012,fwidth(v));
            float ring = line(0.946-v+0.013*cos(a*16.0),0.004,fwidth(v));
            // Fixed to the tissue, so even the smallest flecks drift with it.
            vec2 cell = st * vec2(192.0,36.0);
            float fleck = hash(floor(cell));
            float dots = smoothstep(0.67,1.0,fleck) *
                exp(-40.0*dot(fract(cell)-0.5,fract(cell)-0.5)) * smoothstep(0.38,0.88,v)
                * (1.0-smoothstep(0.38,1.3,fwidth(cell.x)));
            float veins = (0.39*vein + 0.19*web + 0.11*sheen) * smoothstep(0.13,0.48,v);
            vec3 c = mix(ice, silk, 0.16 + 0.56*sq(v)) *
                (0.042 + 0.105*crown + 0.07*sheen + fresnel*(0.45+0.64*crown));
            c += ice * (0.48*pow(crown,12.0) + 0.086*gauss((v-0.84)*11.0));
            c += mix(ice,gold,smoothstep(0.44,1.0,v)) * veins * (1.0 + 2.7*fire);
            c += gold * (0.52*ring + dots*2.1 + 0.57*lip + 0.068*pow(v,8.0));
            // A second row of small luminous organs inside the scalloped lip.
            float bead = line(v-0.89-0.026*cos(16.0*a),0.013,fwidth(v))
                * line(abs(sin(a*32.0)),0.37,4.0*aa);
            c += gold * bead * (1.27+2.0*fire);
            c += ice * (0.26*lip + 0.62*fresnel*fresnel);
            c += mix(ice,gold,v)*fire*(0.13 + 0.32*sheen + 1.5*lip);
            frag = vec4(c * light * (0.51+0.49*side),1.0);
        }
    `;

    const CHAIN = VERTEX + `
        uniform vec4 backbone[${KNOTS}];
        vec3 axis(float distanceDown) {
            float g = clamp(distanceDown / ${LINK}, 0.0, ${KNOTS - 1}.0);
            int k = min(int(g), ${KNOTS - 2});
            return vec3(mix(backbone[k].xy,backbone[k+1].xy,g-float(k)), 0.0);
        }
    `;

    // Ruffled feeding arms. A wide sheet with more length at the hem folds
    // back on itself. The warm inner folds show through the blue outer tissue.
    const ARM = CHAIN + `
        out vec2 st;
        out float fold, front;
        void main() {
            st = coord();
            float i = float(gl_InstanceID), a = 1.5707963*i + turn, s = st.y;
            float w = st.x*2.0-1.0;
            float d = s*(2.22+0.48*sin(4.0*i+1.0));
            float b = a + 2.8*d + 0.84*sin(3.6*d - clock + i);
            float curl = sin(8.2*d + i*3.0 - clock) + 0.42*sin(16.0*d - beat + i);
            float phi = 44.0*d + 3.8*curl + 5.0*w - beat;
            fold = sin(phi);
            float width = (0.17+0.053*cos(8.3*d-i-clock)) * (1.0-smoothstep(0.63,1.0,s));
            float rr = 0.21 + 0.098*curl + 0.13*s;
            vec3 p = axis(d) + vec3(rr*cos(a+curl*0.54),0.38-0.14*squeeze,rr*sin(a+curl*0.54));
            p.xz += width*(vec2(cos(b),sin(b))*w +
                vec2(-sin(b),cos(b))*sq(w)*(0.56*fold + 0.22*sin(phi*2.47)));
            p.y += width * sq(w) * (0.48*cos(phi) + 0.16*cos(phi*2.47));
            p.x += 0.19*s*sin(i+3.0*d-clock);
            front = p.z;
            place(project(p));
        }
    `;
    const LACE = COMMON + `
        in vec2 st;
        in float fold, front;
        out vec4 frag;
        void main() {
            float hem = abs(st.x*2.0-1.0), s = st.y;
            float edge = pow(hem,6.0);
            float fine = gauss(hem*13.0);
            float hot = 0.86*gauss((s-0.14)*5.0) + 0.7*flash(0.52+1.26*s);
            vec3 c = mix(silk,ice,0.38+0.32*fold) * (0.052 + 0.082*edge + 0.045*fold);
            c += gold * ((0.26+0.075*fold)*edge + 0.09*fine + 0.12*hot) * (0.4+hot);
            frag = vec4(c*light*(0.7+front)*(1.0-smoothstep(0.66,1.0,s)),1.0);
        }
    `;

    // Tapered strips, padded by one pixel to keep subpixel strands continuous.
    const THREAD = CHAIN + `
        uniform float strands;
        out vec2 st;
        out float flux, seed;
        void main() {
            st = coord();
            float i = float(gl_InstanceID), a = tau*i/strands;
            seed = fract((i+1.0)*0.618034);
            float s = st.y, d = (1.48 + 3.26*seed)*s;
            vec3 base = hood(a,1.0);
            float phase = 3.1*d - clock*1.26 + a*3.0;
            vec3 p = axis(d) + base * (0.72+0.28*cos(1.9*d) + 0.15*sin(phase)*s);
            float sway = 0.21*sin(phase) + 0.19*cos(2.1*d-clock+18.0*seed)
                + 0.052*cos(7.3*d+34.0*seed-beat) + 0.018*sin(12.0*d-clock*2.1+a*8.0);
            p.x += (1.0-exp(-d)) * (sway + 0.32*sin(a*5.0+clock*0.61)*s);
            p.y += s*0.14*sin(phase+a);
            vec2 q = project(p);
            float w = (0.0028+0.0056*sq(seed))*(1.0-0.74*s);
            float padded = max(w, pixel*1.15);
            flux = (0.68+0.32*base.z)*w/padded;
            place(q + project(vec3((2.0*st.x-1.0)*padded,0.0,0.0)));
        }
    `;
    const HAIR = COMMON + `
        in vec2 st;
        in float flux, seed;
        out vec4 frag;
        void main() {
            float s = st.y;
            float wave = flash(0.66+s*(1.2+seed*1.2));
            float pearl = pow(max(0.0,sin(s*(53.0+90.0*seed)-beat+seed*31.0)),16.0);
            vec3 c = mix(ice,gold,smoothstep(0.55,0.85,seed)) * (0.45 + 1.5*wave + 0.21*seed);
            c += gold * pearl * (0.75+2.45*wave);
            float taper = 1.0 - smoothstep(0.42+0.40*wave,1.0,s);
            frag = vec4(c*light*gauss((st.x-0.5)*3.5)*flux*taper,1.0);
        }
    `;

    root.Aurelia.createMedusae = function (gpu) {
        const { gl } = gpu;
        const dome = gpu.program(MEMBRANE, DOME);
        const arms = gpu.program(LACE, ARM);
        const hair = gpu.program(HAIR, THREAD);

        function mesh (nx, ny) {
            const indices = new Uint16Array(nx*ny*6);
            let j = 0;
            for (let y = 0; y < ny; y++) {
                for (let x = 0; x < nx; x++) {
                    const k = x + y*(nx+1), m = k + nx + 1;
                    indices[j++] = k; indices[j++] = m; indices[j++] = k+1;
                    indices[j++] = k+1; indices[j++] = m; indices[j++] = m+1;
                }
            }
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
            return (shader, values, copies) => {
                shader.use({ ...values, grid: [nx, ny] });
                gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
                gl.drawElementsInstanced(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0, copies);
            };
        }

        const detail = (around, length, strands) => ({
            bell: mesh(around, around/4), arm: mesh(12, length), thread: mesh(1, length), strands,
        });
        const far = detail(48, 40, 16), medium = detail(112, 96, 32);
        const close = detail(224, 176, 64), fine = detail(288, 216, 80);

        return function draw (a, time, aspect, palette, height, power) {
            const lod = a.id > 1 ? far : a.id === 1 || power === 'eco' ? medium : power === 'high' ? fine : close;
            const values = {
                ...palette, aspect, radius: a.r, centre: [a.x, a.y], pitch: a.pitch, roll: a.roll,
                beat: a.phase, squeeze: a.squeeze, turn: a.spin + time*0.102,
                clock: a.offset + time*a.rate, signal: a.signal,
                light: a.visibility * CAST_LIGHT[a.id],
                backbone: { array: a.spine }, pixel: 1 / (height*a.r), strands: lod.strands,
            };
            lod.thread(hair, values, lod.strands);
            lod.arm(arms, values, 4);
            lod.bell(dome, values, 1);
        };
    };
    const CAST_LIGHT = [1, 0.64, 0.36, 0.25, 0.17, 0.15, 0.215, 0.14, 0.13, 0.25, 0.13, 0.13];
})(window);

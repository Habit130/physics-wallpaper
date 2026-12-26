// Deep water, plankton, the two focal planes, then three scales of scattered
// light. All colour is accumulated in half-float targets before display.
(function (root) {
    'use strict';

    const PALETTES = {
        tide: {
            sea: [0.006, 0.059, 0.134], ray: [0.04, 0.42, 0.56],
            ice: [0.18, 0.94, 1.22], silk: [0.27, 0.27, 1.02], gold: [1.64, 0.61, 0.16],
        },
        'rose-lavender': {
            sea: [0.052, 0.016, 0.126], ray: [0.4, 0.14, 0.41],
            ice: [1.33, 0.42, 0.84], silk: [0.39, 0.21, 1.35], gold: [0.42, 1.23, 1.45],
        },
        ember: {
            sea: [0.095, 0.011, 0.035], ray: [0.64, 0.15, 0.055],
            ice: [1.54, 0.42, 0.077], silk: [1.24, 0.026, 0.11], gold: [1.53, 1.05, 0.45],
        },
        moonlit: {
            sea: [0.008, 0.026, 0.078], ray: [0.18, 0.29, 0.51],
            ice: [0.65, 1.02, 1.22], silk: [0.19, 0.56, 1.15], gold: [0.93, 1.22, 1.35],
        },
    };

    function blend (from, to, k) {
        if (k === 1) return to;
        const result = {};
        for (const key in from)
            result[key] = from[key].map((v, i) => v + k*(to[key][i]-v));
        return result;
    }

    const WATER = `
        uniform vec3 sea, ray;
        uniform float aspect, time, salt, beams;
        out vec4 frag;
        float hash(vec2 p) {
            vec3 q = fract(p.xyx*vec3(0.1031,0.1030,0.0973));
            q += dot(q, q.yzx+33.33);
            return fract((q.x+q.y)*q.z);
        }
        float noise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f*f*(3.0-2.0*f);
            return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
                       mix(hash(i+vec2(0,1)),hash(i+1.0),f.x), f.y);
        }
        void main() {
            float z = 1.0-uv.y;
            vec2 p = vec2((uv.x-0.44)*aspect,z);
            // A shallow fan of shafts refracted by the distant free surface.
            float u = (p.x+0.27*z)/(0.58+z);
            vec2 q = vec2(6.0*u+salt,time*0.12);
            float rays = 0.57*noise(q)+0.29*noise(q*vec2(3.5,-1.2))+0.14*noise(q*vec2(13.0,1.8));
            vec2 m = p*3.0 + vec2(0.042,0.026)*time + salt;
            float haze = noise(m) + 0.47*noise(m*2.4) + 0.22*noise(m*5.7);
            float cone = exp(-2.85*z-1.54*u*u);
            float lit = beams * cone * (0.20+2.3*rays*rays) * (0.54+0.52*haze);
            vec3 water = sea*(0.097+0.57*exp(-3.0*z)*(0.42+0.72*haze));
            water += ray * (lit + 0.03*haze*exp(-2.6*z));
            frag = vec4(water,1.0);
        }
    `;

    // A passing pressure front reveals specks already present in the water.
    // Nothing in the picture is tied to the cursor once the pointer stops.
    const MOTES = `
        uniform vec3 ice, gold;
        uniform float aspect, time, salt, height;
        uniform vec4 waves[4], trail[12];
        out vec3 colour;
        out float blur;
        float hash(float x) {
            x = fract(x*0.1031);
            x *= x+33.33;
            return fract(x*(x+x));
        }
        void main() {
            float i = float(gl_VertexID) + salt;
            float depth = hash(i*1.45), h = hash(i*0.724);
            float t = time * (0.22 + 0.58*depth);
            vec2 p = vec2(hash(i), hash(i+9.33));
            p += vec2(0.045*cos(0.34*t+h*13.0)+0.011*sin(0.81*t+i),0.018*t + 0.011*sin(t+h*24.0));
            p = fract(p)*1.06-0.03;
            vec2 metric = vec2(aspect,1.0);
            float spark = 0.0;
            for (int k=0; k<4; k++) {
                vec4 w = waves[k];
                if (w.w==0.0) break;
                float r = length((p-w.xy)*metric);
                float d = (r-0.55*w.z)/(0.052+0.061*h);
                spark += exp(-d*d-1.65*r) * (1.1+0.9*h);
            }
            for (int k=0; k<12; k++) {
                vec4 v = trail[k];
                if (v.w==0.0) break;
                vec2 d = (p-v.xy)*metric;
                spark += exp(-dot(d,d)*280.0-2.6*v.z)*v.w;
            }
            spark = min(spark,2.0);
            blur = smoothstep(0.947,1.0,depth);
            float size = height*(0.0013+0.0034*depth*depth+0.021*blur+0.006*spark);
            gl_Position = vec4(p*2.0-1.0,0.0,1.0);
            gl_PointSize = max(1.5,size);
            float glint = 0.7+0.3*sin(2.3*t + h*73.0);
            colour = mix(ice,gold,0.69*smoothstep(0.82,0.99,h)) *
                (0.041+0.43*pow(h,5.0)+spark) * glint * min(1.0,size/1.5)*(1.0-0.89*blur);
        }
    `;
    // The first light at a disturbance. Each cloud stretches into loose
    // spiral arms as its initial radial velocity dies away in the current.
    const SPORES = `
        uniform vec3 ice, gold;
        uniform float height, aspect, salt;
        uniform vec4 waves[4];
        out vec3 colour;
        out float blur;
        void main() {
            vec4 w = waves[gl_InstanceID];
            float i = float(gl_VertexID), t = w.z;
            float h = fract(0.618034*i), f = fract(i*0.419716+salt);
            float q = fract(0.769345*i);
            float spread = (1.0-exp(-2.3*t))*(0.036+0.19*h);
            float angle = i*0.6981317 + f*0.41 + 1.9*h + t*(1.2-f);
            vec2 p = spread*vec2(cos(angle),sin(angle));
            p += 0.022*t*vec2(sin(3.0*t+f*9.0),1.4*q);
            gl_Position = vec4(2.0*(w.xy+p/vec2(aspect,1.0))-1.0,0.0,1.0);
            blur = 0.0;
            float size = height*(0.0015+0.005*q*q);
            gl_PointSize = max(1.5,size);
            float glow = smoothstep(0.0,0.13,t)*(1.0-smoothstep(0.24,1.75+f,t));
            colour = mix(ice,gold,h)*glow*(0.36+0.94*q)*min(1.0,size/1.5);
        }
    `;
    const DUST = `
        in vec3 colour;
        in float blur;
        out vec4 frag;
        void main() {
            vec2 d = gl_PointCoord*2.0-1.0;
            float r = dot(d,d);
            frag = vec4(colour*mix(exp(-4.4*r),1.0-smoothstep(0.4,1.0,r),blur),1.0);
        }
    `;

    const FOCUS = `
        uniform sampler2D image;
        uniform vec2 delta;
        out vec4 frag;
        void main() {
            vec2 d = delta, e = vec2(d.x,-d.y);
            frag = (texture(image,uv+d)+texture(image,uv-d)+texture(image,uv+e)+texture(image,uv-e))*0.18
                + texture(image,uv)*0.28;
        }
    `;
    const SPREAD = `
        uniform sampler2D image;
        uniform vec2 delta;
        out vec4 frag;
        void main() {
            vec2 d = delta, e = vec2(d.x,-d.y);
            frag = (texture(image,uv+d)+texture(image,uv-d)+texture(image,uv+e)+texture(image,uv-e))*0.25;
        }
    `;
    const FINISH = `
        uniform sampler2D image, smallGlow, mist, veil;
        out vec4 frag;
        void main() {
            // A small reconstruction filter softens high-contrast subpixel edges.
            vec2 d = vec2(0.46)/vec2(textureSize(image,0));
            vec2 e = vec2(d.x,-d.y);
            vec3 c = 0.56*texture(image,uv).rgb + 0.11*(texture(image,uv+d).rgb +
                texture(image,uv-d).rgb + texture(image,uv+e).rgb + texture(image,uv-e).rgb);
            c += 0.29*texture(smallGlow,uv).rgb + 0.34*texture(mist,uv).rgb + 0.5*texture(veil,uv).rgb;
            vec2 p = 2.0*uv-1.0;
            c *= 1.0 - 0.29*dot(p,p);
            c = pow(1.0-exp(-1.08*c),vec3(0.72));
            float grain = fract(52.982*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))))-0.5;
            frag = vec4(c+grain/255.0,1.0);
        }
    `;

    root.Aurelia.createDisplay = function (gpu) {
        const { gl } = gpu;
        const water = gpu.program(WATER), motes = gpu.program(DUST, MOTES), spores = gpu.program(DUST, SPORES);
        const focus = gpu.program(FOCUS), spread = gpu.program(SPREAD), finish = gpu.program(FINISH);
        const drawAnimal = root.Aurelia.createMedusae(gpu);
        const paletteFor = root.WallpaperShell.createPaletteFader({ byId: PALETTES, blend }, 'tide');
        const waves = new Float32Array(16), trail = new Float32Array(48);
        let scene, deep, levels = [];

        function resize (w, h) {
            if (scene && scene.w === w && scene.h === h) return;
            if (scene) {
                scene.dispose();
                deep.dispose();
                for (const t of levels) t.dispose();
            }
            const scaled = k => gpu.target(Math.ceil(w/k), Math.ceil(h/k));
            scene = scaled(1);
            deep = scaled(2);
            levels = [2, 4, 8, 16, 32].map(scaled);
        }

        function pack (data, list) {
            data.fill(0);
            list.forEach(({ x, y, age, strength = 1 }, i) => {
                data[4*i] = x;
                data[4*i+1] = y;
                data[4*i+2] = age;
                data[4*i+3] = strength;
            });
            return { array: data };
        }

        function draw (frame, aspect) {
            const { settings, animals, time, salt } = frame;
            const palette = paletteFor(settings.color_palette, frame.dt);
            const uniforms = { ...palette, time, salt, aspect };
            resize(gl.drawingBufferWidth, gl.drawingBufferHeight);
            water.use({ ...uniforms, beams: settings.sunbeams/100 });
            gpu.draw(deep);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE);
            for (const a of animals)
                if (a.id > 1 && a.visibility > 0)
                    drawAnimal(a, time, aspect, palette, deep.h, settings.power_mode);
            gl.disable(gl.BLEND);
            focus.use({ image: deep, delta: [0.76/deep.w,0.76/deep.h] });
            gpu.draw(scene);
            gl.enable(gl.BLEND);
            for (const a of animals)
                if (a.id <= 1 && a.visibility > 0)
                    drawAnimal(a, time, aspect, palette, scene.h, settings.power_mode);
            const particles = { ...uniforms, height: scene.h, waves: pack(waves, frame.waves), trail: pack(trail, frame.trail) };
            motes.use(particles);
            gl.drawArrays(gl.POINTS, 0, Math.min(8500, Math.round(2200*aspect)));
            if (frame.waves.length) {
                spores.use(particles);
                gl.drawArraysInstanced(gl.POINTS, 0, 270, frame.waves.length);
            }
            gl.disable(gl.BLEND);

            let image = scene;
            for (const level of levels) {
                spread.use({ image, delta: [0.9/image.w,0.9/image.h] });
                gpu.draw(level);
                image = level;
            }
            finish.use({ image: scene, smallGlow: levels[1], mist: levels[3], veil: levels[4] });
            gpu.draw(null);
            // The shared fader returns the target itself once the transition ends.
            return palette === PALETTES[settings.color_palette];
        }
        return { draw };
    };
})(window);

// Atmosphere shared by the dashboard and the sign-in page: the waving background,
// the blinking eye in the logo and, on sign-in, the ASCII trail behind the pointer.
(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // ------------------------------------------------------------------
    // Logo: blinks at irregular moments, sometimes twice
    // ------------------------------------------------------------------
    // Restarts the CSS blink animation on every logo mark.
    const blink = () => document.querySelectorAll('.mark').forEach(mark => {
        mark.classList.remove('blink');
        // Forced reflow so the animation can restart.
        void mark.getBoundingClientRect();
        mark.classList.add('blink');
    });
    // Schedules the next blink after 3-8 s, with a 20% chance of a quick second one.
    const scheduleBlink = () => setTimeout(() => {
        blink();
        if (Math.random() < 0.2) setTimeout(blink, 420);
        scheduleBlink();
    }, 3200 + Math.random() * 4800);
    if (!still) scheduleBlink();

    // ------------------------------------------------------------------
    // Background: slow, soft waves of colour
    // ------------------------------------------------------------------
    // Fullscreen WebGL shader painting slow noise waves; falls back to a flat canvas.
    function startAura(canvas) {
        const gl = canvas.getContext('webgl', { antialias: false, alpha: false });
        if (!gl) { canvas.classList.add('flat'); return; }

        // Compiles one shader stage.
        const compile = (type, code) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, code);
            gl.compileShader(shader);
            return shader;
        };
        // Link the program and upload one oversized triangle that covers the screen.
        const program = gl.createProgram();
        gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'));
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `
            precision mediump float;
            uniform vec2 res; uniform float time, strength; uniform vec3 base, a, b, c;
            float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
            float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
              return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);}
            float fbm(vec2 p){return .62*noise(p)+.26*noise(p*2.03+11.)+.12*noise(p*4.1+5.);}
            void main(){
              vec2 uv=gl_FragCoord.xy/res, p=uv*vec2(res.x/res.y,1.);
              vec2 warp=vec2(fbm(p*1.3+vec2(time*.055,0.)),fbm(p*1.2-vec2(0.,time*.045)+4.));
              vec2 q=p+(warp-.5)*1.15;
              q.y+=.09*sin(q.x*3.1+time*.32);
              float one=smoothstep(.28,.74,fbm(q*1.55+time*.035));
              float two=smoothstep(.42,.82,fbm(q*1.9-vec2(time*.05,time*.02)+7.));
              float three=smoothstep(.45,.85,fbm(q*1.25+vec2(-time*.03,time*.04)+19.));
              vec3 colour=mix(a,b,one); colour=mix(colour,c,two); colour=mix(colour,base,three*.55);
              float fall=mix(.45+.55*uv.y,1.,step(.9,strength));
              gl_FragColor=vec4(mix(base,colour,strength*fall),1.);
            }`));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { canvas.classList.add('flat'); return; }
        gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        const spot = gl.getAttribLocation(program, 'p');
        gl.enableVertexAttribArray(spot);
        gl.vertexAttribPointer(spot, 2, gl.FLOAT, false, 0, 0);

        // Uniform locations, hex-to-RGB conversion and the colours of each theme.
        const uniforms = Object.fromEntries(['res', 'time', 'strength', 'base', 'a', 'b', 'c']
            .map(name => [name, gl.getUniformLocation(program, name)]));
        const toRgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
        const palettes = {
            light: { base: '#f6f6f8', a: '#8496f8', b: '#4c56e4', c: '#c6b9f6' },
            dark: { base: '#0a0b10', a: '#17204d', b: '#3a52d0', c: '#4a2a72' }
        };
        const full = document.body.dataset.aura === 'full';
        let last = 0;

        // Renders one frame at quarter resolution with the current theme palette.
        const draw = (now) => {
            // Soft shapes need few pixels: render small and let the browser scale up.
            const width = Math.ceil(window.innerWidth / 4);
            const height = Math.ceil(window.innerHeight / 4);
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
                gl.viewport(0, 0, width, height);
            }
            const theme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
            gl.uniform2f(uniforms.res, width, height);
            gl.uniform1f(uniforms.time, still ? 12 : now / 1000);
            // Quieter behind data, so small grey labels stay readable.
            gl.uniform1f(uniforms.strength, full ? 1 : theme === 'dark' ? 0.4 : 0.28);
            Object.entries(palettes[theme]).forEach(([name, hex]) => gl.uniform3fv(uniforms[name], toRgb(hex)));
            gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        // Draw once, redraw on theme or size change, then loop at about 30 fps (static with reduced motion).
        draw(0);
        window.addEventListener('themechange', () => draw(performance.now()));
        window.addEventListener('resize', () => draw(performance.now()));
        if (still) return;
        const loop = (now) => {
            if (now - last > 33) { last = now; draw(now); }
            window.requestAnimationFrame(loop);
        };
        window.requestAnimationFrame(loop);
    }

    // ------------------------------------------------------------------
    // ASCII field: the pointer pours "ink" into a coarse grid. It drifts, spreads and fades,
    // and its density picks the character: faint edge, middle, core.
    // ------------------------------------------------------------------
    function startAsciiField(canvas) {
        const pen = canvas.getContext('2d');
        const CELL_W = 11;
        const CELL_H = 14;
        const REACH = 135;
        let cols = 0;
        let rows = 0;
        let ink, next, pushX, pushY;
        let target = null;
        let brush = null;
        let last = 0;

        // Sizes the canvas for the device pixel ratio and reallocates the grid buffers.
        const resize = () => {
            const ratio = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = window.innerWidth * ratio;
            canvas.height = window.innerHeight * ratio;
            pen.setTransform(ratio, 0, 0, ratio, 0, 0);
            cols = Math.ceil(window.innerWidth / CELL_W) + 1;
            rows = Math.ceil(window.innerHeight / CELL_H) + 1;
            [ink, next, pushX, pushY] = [0, 1, 2, 3].map(() => new Float32Array(cols * rows));
        };

        // Adds ink and push around (x, y), fading quadratically out to `reach`.
        const pour = (x, y, reach, amount, dx, dy) => {
            const c0 = Math.max(0, Math.floor((x - reach) / CELL_W));
            const c1 = Math.min(cols - 1, Math.ceil((x + reach) / CELL_W));
            const r0 = Math.max(0, Math.floor((y - reach) / CELL_H));
            const r1 = Math.min(rows - 1, Math.ceil((y + reach) / CELL_H));
            for (let r = r0; r <= r1; r++) {
                for (let c = c0; c <= c1; c++) {
                    const distance = ((c * CELL_W - x) ** 2 + (r * CELL_H - y) ** 2) / (reach * reach);
                    if (distance >= 1) continue;
                    const weight = (1 - distance) ** 2;
                    const i = r * cols + c;
                    ink[i] = Math.min(1.25, ink[i] + weight * amount);
                    pushX[i] += weight * dx;
                    pushY[i] += weight * dy;
                }
            }
        };

        // Advances the field one tick: pointer ink, wandering sources, then advection and diffusion.
        const step = (t) => {
            if (target) {
                // The brush trails the pointer a little, which rounds off sharp turns.
                const dx = (target.x - brush.x) * 0.26;
                const dy = (target.y - brush.y) * 0.26;
                const speed = Math.hypot(dx, dy);
                if (speed > 0.4) {
                    const parts = Math.ceil(speed / 22);
                    for (let k = 1; k <= parts; k++) {
                        pour(brush.x + dx * k / parts, brush.y + dy * k / parts, REACH,
                            Math.min(0.5, speed / 38) / Math.sqrt(parts),
                            dx / CELL_W * 0.09 / parts, dy / CELL_H * 0.09 / parts);
                    }
                }
                brush.x += dx;
                brush.y += dy;
            }
            // Two faint wandering sources keep something moving without a pointer.
            for (let k = 0; k < 2; k++) {
                const x = window.innerWidth * (0.5 + 0.42 * Math.sin(t * (0.11 + k * 0.05) + k * 2.6));
                const y = window.innerHeight * (0.55 + 0.36 * Math.sin(t * (0.17 - k * 0.04) + k * 4.1));
                pour(x, y, 170, 0.034, 0, 0);
            }
            // Move ink along the push field, blend with the four neighbours, then decay.
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const i = r * cols + c;
                    // Carry the ink along the push of the pointer and a slow swirl.
                    const sx = Math.max(0, Math.min(cols - 1.001, c - pushX[i] - 0.22 * Math.sin(r * 0.13 + t * 0.5)));
                    const sy = Math.max(0, Math.min(rows - 1.001, r - pushY[i] - 0.15 * Math.sin(c * 0.09 - t * 0.42)));
                    const x0 = sx | 0;
                    const y0 = sy | 0;
                    const fx = sx - x0;
                    const fy = sy - y0;
                    const j = y0 * cols + x0;
                    const carried = (ink[j] * (1 - fx) + ink[j + 1] * fx) * (1 - fy)
                        + (ink[j + cols] * (1 - fx) + ink[j + cols + 1] * fx) * fy;
                    const around = (ink[c ? i - 1 : i] + ink[c < cols - 1 ? i + 1 : i]
                        + ink[r ? i - cols : i] + ink[r < rows - 1 ? i + cols : i]) / 4;
                    next[i] = Math.max(0, (carried * 0.82 + around * 0.18) * 0.986 - 0.0011);
                    pushX[i] *= 0.93;
                    pushY[i] *= 0.93;
                }
            }
            [ink, next] = [next, ink];
        };

        // Draws one character per cell, chosen by its ink level.
        const draw = (t) => {
            pen.clearRect(0, 0, window.innerWidth, window.innerHeight);
            pen.font = '500 11px "Geist Mono", ui-monospace, monospace';
            pen.textAlign = 'center';
            pen.textBaseline = 'middle';
            pen.fillStyle = document.documentElement.dataset.theme === 'dark' ? '#c3ccff' : '#ffffff';
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const raw = ink[r * cols + c];
                    if (raw < 0.05) continue;
                    // Gentle unevenness turns round blots into organic shapes.
                    const level = raw * (0.86 + 0.3 * Math.sin(c * 0.17 + t * 0.6) * Math.sin(r * 0.23 - t * 0.5));
                    if (level < 0.07) continue;
                    pen.globalAlpha = Math.min(0.85, 0.3 + level * 0.8);
                    pen.fillText(level < 0.17 ? '_' : level < 0.46 ? '›' : 'o', c * CELL_W, r * CELL_H);
                }
            }
            pen.globalAlpha = 1;
        };

        // Animation loop capped at about 30 fps.
        const frame = (now) => {
            if (now - last >= 32) { last = now; step(now / 1000); draw(now / 1000); }
            window.requestAnimationFrame(frame);
        };

        // Pointer tracking and lifecycle.
        document.addEventListener('pointermove', (e) => {
            target = { x: e.clientX, y: e.clientY };
            brush = brush || { ...target };
        });
        document.documentElement.addEventListener('pointerleave', () => { target = null; brush = null; });
        window.addEventListener('resize', resize);
        resize();
        window.requestAnimationFrame(frame);
    }

    // Start whichever canvases the page provides.
    const aura = document.getElementById('aura');
    if (aura) startAura(aura);
    const ascii = document.getElementById('ascii');
    if (ascii && !still) startAsciiField(ascii);
})();

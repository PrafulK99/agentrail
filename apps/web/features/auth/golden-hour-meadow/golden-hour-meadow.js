/*!
 * Golden Hour Meadow: animated WebGL scene (wind in the grass, clouds drifting left to right).
 * Usage: GoldenHourMeadow.mount(element, { src, mask, controls, fit, wind, clouds, autoplay })
 */
let goldenHourMeadowApi;
(function (global) {
  function mount(root, options) {
    const opts = Object.assign(
      {
        src: 'assets/meadow.jpg', // scene image
        mask: 'assets/meadow-mask.png', // white = parts that stay still (raccoon, desk, computer)
        controls: true, // show the play / wind / clouds strip
        fit: 'contain', // 'contain' shows the whole picture, 'cover' fills the box (hero backgrounds)
        wind: 1,
        clouds: 1, // 0 to 2
        autoplay: true,
        label:
          'Raccoon coding at an iMac in a meadow at sunset, grass moving in the wind and clouds drifting left to right',
      },
      options || {},
    );
    if (typeof root === 'string') root = document.querySelector(root);
    if (!root) throw new Error('GoldenHourMeadow: container not found');

    root.classList.add(
      'ghm',
      opts.fit === 'cover' ? 'ghm--cover' : 'ghm--contain',
    );
    root.innerHTML = '';
    const frame = document.createElement('div');
    frame.className = 'ghm-frame';
    const canvas = document.createElement('canvas');
    canvas.className = 'ghm-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', opts.label);
    frame.appendChild(canvas);
    root.appendChild(frame);

    const mkRange = (name, value) => {
      const wrap = document.createElement('div');
      wrap.className = 'ghm-ctl';
      const id = 'ghm-' + name + '-' + Math.random().toString(36).slice(2, 7);
      wrap.innerHTML =
        '<label for="' +
        id +
        '">' +
        name +
        '</label><input id="' +
        id +
        '" type="range" min="0" max="2" step="0.05"><output for="' +
        id +
        '"></output>';
      const inp = wrap.querySelector('input'),
        out = wrap.querySelector('output');
      inp.value = value;
      out.textContent = (+value).toFixed(1);
      return { wrap, inp, out };
    };
    const windCtl = mkRange('Wind', opts.wind),
      cloudCtl = mkRange('Clouds', opts.clouds);
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'ghm-play';
    if (opts.controls) {
      const bar = document.createElement('div');
      bar.className = 'ghm-console';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Animation controls');
      bar.append(playBtn, windCtl.wrap, cloudCtl.wrap);
      root.appendChild(bar);
    }

    const loadImg = (url) =>
      new Promise((res, rej) => {
        const im = new Image();
        im.decoding = 'async';
        im.crossOrigin = 'anonymous';
        im.onload = () => res(im);
        im.onerror = () =>
          rej(new Error('GoldenHourMeadow: could not load ' + url));
        im.src = url;
      });

    const ASPECT = 1108 / 1419;
    const OVERSCAN = 1.035; // slight zoom so displaced pixels never sample past the image edge

    let srcImg, mskImg;

    const gl = canvas.getContext('webgl', {
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      frame.style.backgroundImage = 'url(' + opts.src + ')';
      frame.classList.add('ghm-fallback');
      canvas.remove();
      return {
        play() {},
        pause() {},
        destroy() {
          root.innerHTML = '';
        },
      };
    }

    const VS = `attribute vec2 p; varying vec2 vUv; void main(){ vUv = p*0.5+0.5; gl_Position = vec4(p,0.0,1.0); }`;
    const FS = `precision highp float;
varying vec2 vUv;
uniform sampler2D uImg; uniform sampler2D uMask; uniform sampler2D uSky; uniform sampler2D uBg;
uniform float uTime, uWind, uCloud, uScroll, uSkyV, uOver;
const vec2 SUN = vec2(0.859, 0.632);
float mir(float x){ float m = mod(x, 2.0); return m > 1.0 ? 2.0 - m : m; }
const float HZ = 0.647; // horizon line, as a fraction of image height

// 2D Simplex Noise (snoise): Copyright (C) 2011 Ashima Arts, MIT License (see LICENSES/MIT.txt).
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec2 mod289(vec2 x){return x-floor(x*(1.0/289.0))*289.0;}
vec3 permute(vec3 x){return mod289(((x*34.0)+1.0)*x);}
float snoise(vec2 v){
  const vec4 C=vec4(0.211324865405187,0.366025403784439,-0.577350269189626,0.024390243902439);
  vec2 i=floor(v+dot(v,C.yy)); vec2 x0=v-i+dot(i,C.xx);
  vec2 i1=(x0.x>x0.y)?vec2(1.0,0.0):vec2(0.0,1.0);
  vec4 x12=x0.xyxy+C.xxzz; x12.xy-=i1; i=mod289(i);
  vec3 p=permute(permute(i.y+vec3(0.0,i1.y,1.0))+i.x+vec3(0.0,i1.x,1.0));
  vec3 m=max(0.5-vec3(dot(x0,x0),dot(x12.xy,x12.xy),dot(x12.zw,x12.zw)),0.0); m=m*m; m=m*m;
  vec3 x=2.0*fract(p*C.www)-1.0; vec3 h=abs(x)-0.5; vec3 ox=floor(x+0.5); vec3 a0=x-ox;
  m*=1.79284291400159-0.85373472095314*(a0*a0+h*h);
  vec3 g; g.x=a0.x*x0.x+h.x*x0.y; g.yz=a0.yz*x12.xz+h.yz*x12.yw;
  return 130.0*dot(m,g);
}

void main(){
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  uv = 0.5 + (uv - 0.5) / uOver;
  float t = uTime;
  float freeW = 1.0 - texture2D(uMask, uv).r; // raccoon, desk and computer stay still
  vec2 off = vec2(0.0);
  float sheen = 0.0;

  // ---- grass: perspective-aware wind gusts rolling left to right ----
  float gy = uv.y - HZ;
  float gw = smoothstep(0.008, 0.05, gy) * freeW;
  if (gw > 0.0) {
    float depth = 1.0 / (gy + 0.02);
    vec2 w = vec2((uv.x - 0.5) * depth, depth);
    float persp = clamp(2.8 / depth, 0.0, 1.0);
    float gust = snoise(vec2(w.x*0.28 - t*0.30, w.y*0.22 + t*0.04)) * 0.5 + 0.5;
    gust = smoothstep(0.25, 0.85, gust);
    float sway = sin(w.x*1.9 + w.y*0.6 - t*1.3 + snoise(w*0.6 + vec2(t*0.08, 0.0))*1.6);
    float flutter = snoise(vec2(w.x*5.5 - t*2.1, w.y*5.5 + t*0.3));
    float amp = uWind * persp * (0.0018 + 0.0045*gust);
    off.x = amp * (0.8*sway + 0.35*flutter + 0.9*gust);
    off.y = amp * 0.22 * (flutter - 0.5*gust);
    off *= gw;
    sheen = uWind * gw * gust * (0.5 + 0.5*sway) * (0.35 + 0.65*persp);
  }

  vec3 c = texture2D(uImg, uv - off).rgb;

  // ---- sky: clouds scroll left to right forever ----
  // uSky is the sky with the raccoon, monitor and sun painted out; it is mirror-tiled so the
  // scroll wraps with no seam. uBg is its blurred gradient: we swap the scrolled gradient for the
  // fixed one, so only the clouds travel while the sunset colours and glow stay where they are.
  float sw = smoothstep(0.643, 0.625, uv.y) * freeW;
  if (sw > 0.0) {
    vec2 q = uv * vec2(2.2, 5.0);
    vec2 warp = vec2(snoise(q + vec2(-t*0.05, 0.0)), snoise(q + vec2(5.2, t*0.04))) * 0.0008 * uCloud;
    float vy = uv.y / uSkyV;
    vec2 suv = vec2(mir(uv.x - uScroll + warp.x), vy + warp.y);
    vec3 mov = texture2D(uSky, suv).rgb - texture2D(uBg, suv).rgb + texture2D(uBg, vec2(uv.x, vy)).rgb;
    vec2 ds = (uv - SUN) * vec2(1.0, 1419.0 / 1108.0);
    float sunKeep = 1.0 - smoothstep(0.034, 0.062, length(ds));
    c = mix(c, clamp(mov, 0.0, 1.0), sw * (1.0 - sunKeep));
  }

  float lum = dot(c, vec3(0.299, 0.587, 0.114));
  // warm light catching the grass as each gust bends it
  c += sheen * 0.055 * vec3(1.0, 0.82, 0.5) * (0.4 + lum);
  gl_FragColor = vec4(c, 1.0);
}`;

    function sh(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(s));
      return s;
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const loc = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const U = (n) => gl.getUniformLocation(prog, n);
    const uTime = U('uTime'),
      uWind = U('uWind'),
      uCloud = U('uCloud'),
      uScroll = U('uScroll'),
      uSkyV = U('uSkyV');
    gl.uniform1f(U('uOver'), OVERSCAN);
    gl.uniform1i(U('uImg'), 0);
    gl.uniform1i(U('uMask'), 1);
    gl.uniform1i(U('uSky'), 2);
    gl.uniform1i(U('uBg'), 3);

    function makeTex(unit) {
      const tx = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return tx;
    }
    const imgTex = makeTex(0),
      maskTex = makeTex(1),
      skyTex = makeTex(2),
      bgTex = makeTex(3);

    // The scene is pre-scaled on a 2D canvas to the display size, so the grass detail never aliases while it moves.
    const scaler = document.createElement('canvas');
    const sctx = scaler.getContext('2d');
    function uploadScene(w, h) {
      scaler.width = w;
      scaler.height = h;
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(srcImg, 0, 0, w, h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, imgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, scaler);
      buildSky(w, h);
    }

    // Clean sky plate: paint out the raccoon/desk and the sun row by row, so they never get dragged along with the clouds.
    function buildSky(w, h) {
      const rows = Math.ceil(h * 0.65);
      const sky = sctx.getImageData(0, 0, w, rows),
        px = sky.data;
      const mc = document.createElement('canvas');
      mc.width = w;
      mc.height = rows;
      const mctx = mc.getContext('2d');
      mctx.drawImage(mskImg, 0, 0, w, h);
      const md = mctx.getImageData(0, 0, w, rows).data;
      const sx = 0.859 * w,
        sy = 0.632 * h,
        sr = 0.05 * w,
        pad = Math.max(2, Math.round(w / 400));
      const hole = new Uint8Array(w);
      for (let y = 0; y < rows; y++) {
        hole.fill(0);
        for (let x = 0; x < w; x++) {
          const dx = x - sx,
            dy = y - sy;
          if (md[(y * w + x) * 4] > 30 || dx * dx + dy * dy < sr * sr) {
            for (
              let k = Math.max(0, x - pad);
              k <= Math.min(w - 1, x + pad);
              k++
            )
              hole[k] = 1;
          }
        }
        let x = 0;
        while (x < w) {
          if (!hole[x]) {
            x++;
            continue;
          }
          const a = x;
          while (x < w && hole[x]) x++;
          const b = x - 1;
          const avg = (from, to) => {
            const c = [0, 0, 0];
            let n = 0;
            for (let k = from; k <= to; k++) {
              if (k < 0 || k >= w || hole[k]) continue;
              const i = (y * w + k) * 4;
              c[0] += px[i];
              c[1] += px[i + 1];
              c[2] += px[i + 2];
              n++;
            }
            return n ? c.map((v) => v / n) : null;
          };
          let L = avg(a - 5, a - 1),
            R = avg(b + 1, b + 5);
          if (!L) L = R;
          if (!R) R = L;
          if (!L) continue;
          for (let k = a; k <= b; k++) {
            const f = (k - a + 1) / (b - a + 2),
              i = (y * w + k) * 4;
            px[i] = L[0] + (R[0] - L[0]) * f;
            px[i + 1] = L[1] + (R[1] - L[1]) * f;
            px[i + 2] = L[2] + (R[2] - L[2]) * f;
          }
        }
      }
      const cc = document.createElement('canvas');
      cc.width = w;
      cc.height = rows;
      const cctx = cc.getContext('2d');
      cctx.putImageData(sky, 0, 0);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, skyTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, cc);

      // Low-frequency gradient of the clean sky (tiny + box-blurred, mirrored at the sides like the scroll).
      const bw = 48,
        bh = Math.max(8, Math.round(((bw * rows) / w) * 1.4));
      const bc = document.createElement('canvas');
      bc.width = bw;
      bc.height = bh;
      const bctx = bc.getContext('2d');
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(cc, 0, 0, bw, bh);
      const bd = bctx.getImageData(0, 0, bw, bh);
      const blur = (src, horiz, r) => {
        const out = new Uint8ClampedArray(src.length);
        for (let y = 0; y < bh; y++)
          for (let x = 0; x < bw; x++) {
            const c = [0, 0, 0];
            for (let k = -r; k <= r; k++) {
              let xx = horiz ? x + k : x,
                yy = horiz ? y : y + k;
              if (xx < 0) xx = -xx - 1;
              if (xx >= bw) xx = 2 * bw - xx - 1;
              yy = Math.min(bh - 1, Math.max(0, yy));
              const i = (yy * bw + xx) * 4;
              c[0] += src[i];
              c[1] += src[i + 1];
              c[2] += src[i + 2];
            }
            const o = (y * bw + x) * 4;
            out[o] = c[0] / (2 * r + 1);
            out[o + 1] = c[1] / (2 * r + 1);
            out[o + 2] = c[2] / (2 * r + 1);
            out[o + 3] = 255;
          }
        return out;
      };
      let d = bd.data;
      for (let i = 0; i < 2; i++) {
        d = blur(d, true, 4);
        d = blur(d, false, 1);
      }
      bd.data.set(d);
      bctx.putImageData(bd, 0, 0);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, bgTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bc);
      gl.uniform1f(uSkyV, rows / h);
    }

    let lastW = 0,
      lastH = 0;
    function fit() {
      const r = frame.getBoundingClientRect();
      let w = r.width,
        h = w / ASPECT;
      if (opts.fit === 'cover' ? h < r.height : h > r.height) {
        h = r.height;
        w = h * ASPECT;
      }
      w = Math.max(1, Math.floor(w));
      h = Math.max(1, Math.floor(h));
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const bw = Math.min(2216, Math.round(w * dpr)),
        bh = Math.round(bw / ASPECT);
      if (bw !== lastW || bh !== lastH) {
        lastW = bw;
        lastH = bh;
        canvas.width = bw;
        canvas.height = bh;
        gl.viewport(0, 0, bw, bh);
        uploadScene(bw, bh);
        draw();
      }
    }

    const reduce = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    let playing = opts.autoplay && !reduce,
      time = 6.0,
      scroll = 0,
      prev = 0;
    const CLOUD_SPEED = 0.006; // image widths per second at Clouds = 1.0
    const wind = windCtl.inp,
      clouds = cloudCtl.inp;
    let raf = 0,
      ro = null,
      alive = true;
    const setLabel = () => {
      playBtn.innerHTML = playing ? '&gt;&gt; pause' : '&gt;&gt; play';
    };

    function draw() {
      gl.uniform1f(uTime, time);
      gl.uniform1f(uWind, +wind.value);
      gl.uniform1f(uCloud, +clouds.value);
      gl.uniform1f(uScroll, scroll);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function loop(now) {
      const dt = prev ? Math.min((now - prev) / 1000, 0.1) : 0;
      prev = now;
      if (playing && !document.hidden) {
        time += dt;
        scroll = (scroll + dt * +clouds.value * CLOUD_SPEED) % 2;
        draw();
      }
      if (alive) raf = requestAnimationFrame(loop);
    }

    for (const c of [windCtl, cloudCtl]) {
      c.inp.addEventListener('input', () => {
        c.out.textContent = (+c.inp.value).toFixed(1);
        draw();
      });
    }
    playBtn.addEventListener('click', () => {
      playing = !playing;
      setLabel();
    });
    setLabel();

    function start() {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, maskTex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.LUMINANCE,
        gl.LUMINANCE,
        gl.UNSIGNED_BYTE,
        mskImg,
      );
      fit();
      ro = new ResizeObserver(fit);
      ro.observe(frame);
      raf = requestAnimationFrame(loop);
    }
    const loaded = Promise.all([loadImg(opts.src), loadImg(opts.mask)]).then(
      ([a, b]) => {
        srcImg = a;
        mskImg = b;
        if (alive) start();
      },
    );
    loaded.catch((err) => console.error(err));

    const setVal = (c, v) => {
      c.inp.value = v;
      c.out.textContent = (+v).toFixed(1);
      draw();
    };
    return {
      ready: loaded,
      play() {
        playing = true;
        setLabel();
      },
      pause() {
        playing = false;
        setLabel();
      },
      setWind(v) {
        setVal(windCtl, v);
      },
      setClouds(v) {
        setVal(cloudCtl, v);
      },
      destroy() {
        alive = false;
        cancelAnimationFrame(raf);
        if (ro) ro.disconnect();
        const ext = gl.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext();
        root.innerHTML = '';
      },
    };
  }

  const api = { mount };
  goldenHourMeadowApi = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.GoldenHourMeadow = api;

  // Auto-mount any element with data-golden-hour-meadow
  function auto() {
    document.querySelectorAll('[data-golden-hour-meadow]').forEach((el) => {
      if (el.__ghm) return;
      const d = el.dataset;
      el.__ghm = mount(el, {
        src: d.src || undefined,
        mask: d.mask || undefined,
        controls: d.controls !== 'false',
        fit: d.fit || 'contain',
        wind: d.wind != null ? +d.wind : 1,
        clouds: d.clouds != null ? +d.clouds : 1,
        autoplay: d.autoplay !== 'false',
      });
    });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading')
      document.addEventListener('DOMContentLoaded', auto);
    else auto();
  }
})(
  typeof window !== 'undefined'
    ? window
    : typeof globalThis !== 'undefined'
      ? globalThis
      : null,
);

export default goldenHourMeadowApi;

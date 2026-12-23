// Small WebGL2 helpers shared by the two live figures.

/**
 * Compiles and links a program without holding up the page: the driver works in the background where it can, and this waits.
 * Resolves to {p, u, a}: the program, its uniform locations by name, and a lookup for its attributes. `feedback` lists the
 * outputs to capture.
 */
export async function program(gl, vs, fs, feedback) {
  const p = gl.createProgram();
  const shaders = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, `#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n${src}`);
    gl.compileShader(s);
    gl.attachShader(p, s);
    return s;
  });
  if (feedback) gl.transformFeedbackVaryings(p, feedback, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(p);
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(p, parallel.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 10));
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(shaders.map((s) => gl.getShaderInfoLog(s)).join('') || gl.getProgramInfoLog(p));
  const u = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
    const { name } = gl.getActiveUniform(p, i);
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u, a: (name) => gl.getAttribLocation(p, name) };
}

/**
 * Gives a canvas as many pixels as its box holds, at `dpr` pixels per CSS pixel. Any change of size makes the browser allocate
 * all of its buffers again, which can take 50 ms, so this comes before getContext() and changes only what differs.
 */
export function fit(canvas, dpr) {
  const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
}

/** Color stops [[position, 'rrggbb'], ...] as `n` RGB8 texels. */
export function ramp(stops, n = 256) {
  const rgb = stops.map(([t, h]) => [t, [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))]);
  const out = new Uint8Array(n * 3);
  for (let i = 0, k = 0; i < n; i++) {
    const t = i / (n - 1);
    while (k < rgb.length - 2 && t > rgb[k + 1][0]) k++;
    const [t0, a] = rgb[k], [t1, b] = rgb[k + 1];
    const f = Math.min(Math.max((t - t0) / (t1 - t0), 0), 1);
    for (let c = 0; c < 3; c++) out[3 * i + c] = Math.round(a[c] + (b[c] - a[c]) * f);
  }
  return out;
}

export function rampTexture(gl, stops) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 256, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, ramp(stops));
  for (const [k, v] of [['MIN_FILTER', 'LINEAR'], ['MAG_FILTER', 'LINEAR'], ['WRAP_S', 'CLAMP_TO_EDGE'], ['WRAP_T', 'CLAMP_TO_EDGE']]) {
    gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${k}`], gl[v]);
  }
  return t;
}

// The two color scales. The color bars in site.css repeat them, and tests/page.test.js compares the two.
// Pressure: blue low, white at zero, red high (ColorBrewer RdBu, its darkest ends lifted to read on a dark ground).
export const PRESSURE = [[0, '14509a'], [0.12, '2f79b8'], [0.26, '62a9d2'], [0.4, 'b6d6e8'], [0.5, 'f5f4f2'], [0.6, 'f8c9b0'], [0.74, 'e6866a'], [0.88, 'c4313a'], [1, '8c1127']];
// Speed: blue slower than the inlet, pale at the inlet speed, warm faster.
export const SPEED = [[0, '2f6fd0'], [0.25, '78b2ea'], [0.5, 'e9eff4'], [0.75, 'f6ab2d'], [1, 'ea4f33']];

/** Fetches a file, gunzipping it here unless the server or browser already did. */
export async function fetchGz(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const buf = await res.arrayBuffer();
  const b = new Uint8Array(buf, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}

/**
 * Calls frame(dt, ms) for every display frame while `element` is near the screen and the tab is visible; stops completely
 * otherwise. It starts paused, and while paused each request() draws one frame with dt = 0.
 */
export function animate(element, frame) {
  let raf = 0, then = 0, visible = false, paused = true;
  const tick = (now) => {
    raf = 0;
    const ms = then ? now - then : 16;
    then = now;
    frame(paused ? 0 : Math.min(ms / 1000, 0.05), ms);
    if (!paused) request();
  };
  const request = () => { if (!raf && visible && !document.hidden) raf = requestAnimationFrame(tick); };
  const wake = () => { then = 0; request(); };
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; wake(); }, { rootMargin: '80px' }).observe(element);
  document.addEventListener('visibilitychange', wake);
  return { request, pause(p) { paused = p; wake(); } };
}

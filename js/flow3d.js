// The hero figure: one AeroZoo sample, drawn live. The body is the sample's own surface mesh at full resolution, colored
// by its pressure coefficient. The lines are streamlines of its time-mean velocity, and the light that runs along each one
// moves at the local flow speed, because every point carries its true transit time.
import { program, rampTexture, fetchGz, animate, PRESSURE, SPEED } from './gl.js';

const FOV = (26 * Math.PI) / 180;
const RATE = 0.62; // body lengths per second at the inlet speed
const GAP = 2.6; // time between two lights on one line, in body lengths at the inlet speed
const CLASS_ALPHA = [1, 0.62, 0.8]; // near the body, far from it, in its wake

const BODY_VS = `
in vec3 aPos; in vec2 aNrm; in float aCp; in float aAo;
uniform mat4 uProj; uniform mat4 uView; uniform vec3 uLo, uSpan; uniform vec2 uCp; uniform float uSide;
out vec3 vN; out vec3 vP; out float vCp; out float vAo;
vec3 oct(vec2 e) {
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  return normalize(n);
}
void main() {
  vec4 p = uView * vec4(uLo + aPos * uSpan, 1.0);
  vN = mat3(uView) * (oct(aNrm) * vec3(1.0, 1.0, uSide)); vP = p.xyz; vCp = mix(uCp.x, uCp.y, aCp); vAo = aAo;
  gl_Position = uProj * p;
}`;

const BODY_FS = `
in vec3 vN; in vec3 vP; in float vCp; in float vAo;
uniform sampler2D uRamp; uniform vec2 uBar; uniform float uFade; uniform vec3 uBg;
out vec4 o;
void main() {
  vec3 n = normalize(vN), v = normalize(-vP);
  if (dot(n, v) < 0.0) n = -n;
  vec3 base = pow(texture(uRamp, vec2((vCp - uBar.x) / (uBar.y - uBar.x), 0.5)).rgb, vec3(2.2));
  float ao = mix(0.25, 1.0, vAo);
  float key = max(dot(n, normalize(vec3(-0.45, 0.75, 0.6))), 0.0);
  float fill = max(dot(n, normalize(vec3(0.8, 0.1, 0.45))), 0.0);
  float sky = 0.5 + 0.5 * n.y;
  vec3 h = normalize(normalize(vec3(-0.45, 0.75, 0.6)) + v);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.5);
  vec3 c = base * (1.12 * key + 0.2 * fill + 0.13 + 0.22 * sky) * ao;
  c += vec3(0.05) * pow(max(dot(n, h), 0.0), 42.0) * ao + vec3(0.16, 0.24, 0.36) * rim * 0.5 * vAo;
  o = vec4(mix(uBg, pow(c, vec3(1.0 / 2.2)), uFade), 1.0);
}`;

const LINE_VS = `
in vec3 aPrev, aPos, aNext; in float aTau; in vec4 aMeta; // speed, side, opacity, phase
uniform mat4 uProj, uView; uniform vec3 uLo, uSpan; uniform vec2 uRes, uScale; uniform float uFocal, uWidth, uMinPx, uDist;
out float vSide, vTau, vSpeed, vAlpha, vPhase, vHalf, vDepth;
void main() {
  mat4 m = uProj * uView;
  vec4 e = uView * vec4(uLo + aPos * uSpan, 1.0), c = uProj * e, p = m * vec4(uLo + aPrev * uSpan, 1.0), n = m * vec4(uLo + aNext * uSpan, 1.0);
  vec2 s = c.xy / c.w * uRes * 0.5;
  vec2 a = s - p.xy / p.w * uRes * 0.5, b = n.xy / n.w * uRes * 0.5 - s;
  float la = length(a), lb = length(b);
  a = la > 1e-3 ? a / la : (lb > 1e-3 ? b / lb : vec2(1.0, 0.0));
  b = lb > 1e-3 ? b / lb : a;
  vec2 t = a + b; t = length(t) > 1e-3 ? normalize(t) : a;
  float miter = 1.0 / max(dot(t, a), 0.6);
  float w = uWidth * uFocal / c.w; // width on screen, px
  float front = smoothstep(0.1, 0.3, e.z + uDist) * (1.0 - smoothstep(0.35, 0.75, length(e.xy))); // lines that would hide the body
  vAlpha = aMeta.z * min(w / uMinPx, 1.0) * (1.0 - 0.75 * front);
  vHalf = 0.5 * max(w, uMinPx) + 0.7;
  vSide = (aMeta.y * 2.0 - 1.0) * vHalf;
  s += vec2(-t.y, t.x) * vSide * miter;
  vTau = aTau * uScale.x; vSpeed = aMeta.x * uScale.y; vPhase = aMeta.w; vDepth = c.w;
  gl_Position = vec4(s / (uRes * 0.5) * c.w, c.z, c.w);
}`;

const LINE_FS = `
in float vSide, vTau, vSpeed, vAlpha, vPhase, vHalf, vDepth;
uniform sampler2D uRamp; uniform float uTime, uGap, uFade, uDist; uniform vec4 uQuiet; // direction and range of the dim side
out vec4 o;
void main() {
  float edge = clamp(vHalf - abs(vSide), 0.0, 1.0);
  float since = mod(uTime - vTau - vPhase * uGap, uGap); // since a light last passed this point
  float light = exp(-since / 0.34) * smoothstep(0.0, 0.03, since) + 0.35 * exp(-since / 1.1);
  float t = vSpeed < 1.0 ? 0.5 * vSpeed : 0.5 + 0.5 * min((vSpeed - 1.0) / 1.0, 1.0); // 0, 1, 2 inlet speeds
  vec3 c = texture(uRamp, vec2(t, 0.5)).rgb;
  float depth = clamp(1.25 - 0.5 * (vDepth - uDist + 1.4) / 2.8, 0.35, 1.0); // farther lines are dimmer
  float quiet = mix(uQuiet.w, 1.0, smoothstep(uQuiet.y, uQuiet.z, uQuiet.x > 0.5 ? gl_FragCoord.y : gl_FragCoord.x));
  float a = edge * vAlpha * depth * quiet * uFade * (0.13 + 0.87 * light);
  o = vec4(c * a, a * 0.75); // partly additive, so that lights glow where lines cross
}`;

export async function loadScene(url, signal) {
  const buf = await fetchGz(url, signal);
  const n = new DataView(buf).getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, n)));
  const T = { u8: Uint8Array, i8: Int8Array, u16: Uint16Array, u32: Uint32Array };
  const get = (k) => { const b = head.buffers[k]; return new T[b.type](buf, 8 + n + b.offset, b.count * b.comps); };
  return { head, get };
}

/** Each streamline as a ribbon: every point twice (left, right), its ends repeated so that neighbors can be read at a fixed offset. */
function ribbons(head, get) {
  const start = get('lineStart'), cls = get('lineClass'), pos = get('linePos'), speed = get('lineSpeed'), tau = get('lineTau');
  const nl = head.lines.count, np = head.lines.points;
  const verts = new ArrayBuffer((np + 2 * nl) * 2 * 12), u16 = new Uint16Array(verts), u8 = new Uint8Array(verts);
  const idx = new Uint32Array((np - nl) * 6), arc = new Float32Array(np);
  const [sx, sy, sz] = head.lines.hi.map((h, i) => (h - head.lines.lo[i]) / 65535);
  let v = 0, k = 0;
  for (let l = 0; l < nl; l++) {
    const a = start[l], b = start[l + 1], phase = ((l * 0.61803399) % 1) * 256, opacity = 255 * CLASS_ALPHA[cls[l]];
    arc[a] = 0;
    for (let i = a + 1; i < b; i++) {
      const dx = (pos[3 * i] - pos[3 * i - 3]) * sx, dy = (pos[3 * i + 1] - pos[3 * i - 2]) * sy, dz = (pos[3 * i + 2] - pos[3 * i - 1]) * sz;
      arc[i] = arc[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    const len = arc[b - 1] || 1, ends = Math.min(0.7, 0.25 * len);
    for (let i = a - 1; i <= b; i++) {
      const j = i < a ? a : i >= b ? b - 1 : i, fade = Math.min(arc[j] / ends, (len - arc[j]) / ends, 1);
      for (let side = 0; side < 2; side++, v++) {
        const w = 6 * v, c = 12 * v;
        u16[w] = pos[3 * j]; u16[w + 1] = pos[3 * j + 1]; u16[w + 2] = pos[3 * j + 2]; u16[w + 3] = tau[j];
        u8[c + 8] = speed[j]; u8[c + 9] = 255 * side; u8[c + 10] = opacity * fade * fade * (3 - 2 * fade); u8[c + 11] = phase;
      }
      if (i >= a && i < b - 1) { // two triangles to the next point; indices count from the first real point
        const q = v - 4;
        idx[k++] = q; idx[k++] = q + 1; idx[k++] = q + 2; idx[k++] = q + 2; idx[k++] = q + 1; idx[k++] = q + 3;
      }
    }
  }
  return { verts, idx };
}

export class FlowView {
  /** `frame()` gives the CSS-pixel box, relative to the canvas, where the body belongs, and the side where text needs quiet. */
  static async create(canvas, options) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    if (!gl) throw new Error('no WebGL2 on a GPU'); // the page then shows a still
    const [body, line] = await Promise.all([program(gl, BODY_VS, BODY_FS), program(gl, LINE_VS, LINE_FS)]);
    return new FlowView(canvas, gl, { ...options, body, line });
  }

  constructor(canvas, gl, { frame, background, body, line, onslow }) {
    Object.assign(this, { canvas, gl, frame, body, line, onslow, paused: true, yaw: 0, pitch: 0, bar: [-1, 1], side: 1, dyaw: 0, dpitch: 0, t: 0, fade: 0, sway: 0, slow: 0, scale: 1, scene: null });
    this.bg = [0, 2, 4].map((i) => parseInt(background.slice(1 + i, 3 + i), 16) / 255);
    this.pressure = rampTexture(gl, PRESSURE);
    this.speed = rampTexture(gl, SPEED);
    this.loop = animate(canvas, (dt, ms) => this.tick(dt, ms));
    this.pointer();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  /** Fits the canvas to its box and the display's pixels, then draws at once, because a new size leaves it blank. */
  resize() {
    const { canvas } = this;
    this.ratio = devicePixelRatio;
    this.dpr = Math.min(this.ratio, 2) * this.scale;
    this.w = canvas.clientWidth; this.h = canvas.clientHeight;
    canvas.width = Math.round(this.w * this.dpr); canvas.height = Math.round(this.h * this.dpr);
    this.draw();
  }

  pointer() {
    const { canvas } = this;
    let last = null;
    const drop = () => { last = null; this.held = false; this.dyaw = this.dpitch = 0; };
    canvas.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary) { drop(); return; } // a second finger: this is a pinch, which zooms the page
      if (e.button) return;
      last = [e.clientX, e.clientY]; this.held = true; canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!last || !e.isPrimary) return;
      this.dyaw = (e.clientX - last[0]) * 0.0075; this.dpitch = (e.clientY - last[1]) * 0.005;
      this.turn(this.dyaw, this.dpitch);
      last = [e.clientX, e.clientY];
    });
    canvas.addEventListener('pointerup', (e) => { if (e.isPrimary) { last = null; this.held = false; } }); // it keeps turning, as thrown
    canvas.addEventListener('pointercancel', drop); // the browser took the touch to scroll or zoom
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] }[e.key];
      if (d) { e.preventDefault(); this.turn(...d); }
    });
  }

  turn(yaw, pitch) {
    this.yaw += yaw; this.pitch = Math.min(Math.max(this.pitch + pitch, -1.2), 1.2);
    this.wake();
  }

  /**
   * Shows a scene: fades the old one out, then the new one in. `bar` is the range of its pressure colors. With `mirror`, the
   * case is drawn as its mirror image, which solves the same equations. Resolves to true once the scene is up, or to false if
   * another one was asked for meanwhile. If the file fails to load, the old scene stays.
   */
  async show(url, { yaw, pitch, bar, mirror }) {
    this.loading?.abort();
    const ctl = this.loading = new AbortController();
    this.leaving = false;
    this.wake();
    let scene;
    try { scene = await loadScene(url, ctl.signal); } catch (e) { if (ctl.signal.aborted) return false; throw e; }
    if (this.scene && !this.paused) { this.leaving = true; this.wake(); await new Promise((r) => { this.left = r; setTimeout(r, 900); }); }
    if (ctl.signal.aborted) return false;
    Object.assign(this, { yaw, pitch, bar, side: mirror ? -1 : 1, dyaw: 0, dpitch: 0, sway: 0, leaving: false });
    this.upload(scene);
    this.fade = this.paused ? 1 : 0;
    this.wake();
    return true;
  }

  upload({ head, get }) {
    const { gl, body, line } = this;
    for (const v of this.scene?.arrays ?? []) gl.deleteVertexArray(v);
    for (const b of this.scene?.buffers ?? []) gl.deleteBuffer(b);
    const buffers = [];
    const make = (target, data) => { const b = gl.createBuffer(); buffers.push(b); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; };
    const attr = (prog, name, comps, type, norm, stride = 0, offset = 0) => {
      const a = prog.a(name); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, comps, type, norm, stride, offset);
    };
    const bodyVao = gl.createVertexArray(); gl.bindVertexArray(bodyVao);
    make(gl.ARRAY_BUFFER, get('bodyPos')); attr(body, 'aPos', 3, gl.UNSIGNED_SHORT, true);
    make(gl.ARRAY_BUFFER, get('bodyNrm')); attr(body, 'aNrm', 2, gl.BYTE, true);
    make(gl.ARRAY_BUFFER, get('bodyCp')); attr(body, 'aCp', 1, gl.UNSIGNED_BYTE, true);
    make(gl.ARRAY_BUFFER, get('bodyAo')); attr(body, 'aAo', 1, gl.UNSIGNED_BYTE, true);
    make(gl.ELEMENT_ARRAY_BUFFER, get('bodyIdx'));
    const r = ribbons(head, get), S = 12;
    const lineVao = gl.createVertexArray(); gl.bindVertexArray(lineVao);
    make(gl.ARRAY_BUFFER, r.verts);
    attr(line, 'aPrev', 3, gl.UNSIGNED_SHORT, true, S, 0);
    attr(line, 'aPos', 3, gl.UNSIGNED_SHORT, true, S, 2 * S);
    attr(line, 'aNext', 3, gl.UNSIGNED_SHORT, true, S, 4 * S);
    attr(line, 'aTau', 1, gl.UNSIGNED_SHORT, true, S, 2 * S + 6);
    attr(line, 'aMeta', 4, gl.UNSIGNED_BYTE, true, S, 2 * S + 8);
    make(gl.ELEMENT_ARRAY_BUFFER, r.idx);
    gl.bindVertexArray(null);
    this.scene = { head, buffers, arrays: [bodyVao, lineVao], bodyVao, lineVao, bodyCount: head.body.tris * 3, bodyType: head.buffers.bodyIdx.type === 'u32' ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, lineCount: r.idx.length };
  }

  wake() { this.loop.request(); }
  pause(paused) { this.paused = paused; if (paused) this.fade = 1; this.loop.pause(paused); }

  tick(dt, ms) {
    if (!this.scene) return;
    if (this.ratio !== devicePixelRatio) this.resize(); // the window has moved to another display
    if (dt > 0) {
      this.pace(ms);
      this.t += dt * RATE;
      const spin = Math.exp(-dt * (this.held ? 25 : 4.5)); // a throw keeps turning for a while; a body held still loses its spin
      if (!this.held) {
        this.sway += dt;
        this.yaw += this.dyaw + 0.045 * Math.cos(this.sway * 0.3) * dt; // a slow sway, about 9 degrees each way
        this.pitch = Math.min(Math.max(this.pitch + this.dpitch, -1.2), 1.2);
      }
      this.dyaw *= spin; this.dpitch *= spin;
      this.fade = Math.min(Math.max(this.fade + Math.min(ms, 250) / (this.leaving ? -250 : 900), 0), 1); // by the clock, so that slow displays do not wait
      if (this.leaving && this.fade === 0) this.left?.();
    }
    this.draw();
  }

  /**
   * Lowers the resolution whenever nearly every frame of the last two seconds took over 40 ms, and when that is not enough
   * asks, once, for a pause. A steady 33 ms is fine: phones that save power run at it.
   */
  pace(ms) {
    this.slow += ((ms > 40) - this.slow) * (1 - Math.exp(-ms / 1000));
    if (this.slow < 0.9) return;
    this.slow = 0;
    if (this.dpr > 0.75) { this.scale *= 0.75; this.resize(); } else { this.onslow?.(); this.onslow = null; }
  }

  draw() {
    if (!this.scene || !this.w) return; // nothing loaded yet, or hidden as in print
    const { gl, scene: { head, ...s }, canvas, w, h } = this;
    const box = this.frame();
    const ext = [0, 1].map((i) => head.body.hi[i] - head.body.lo[i]);
    const px = Math.min((box.fill ?? 0.76) * box.h / ext[1], 0.7 * box.w / Math.hypot(ext[0], 0.35 * (head.body.hi[2] - head.body.lo[2]))); // CSS px per body length
    const place = ({ lo, hi }) => [[lo[0], lo[1], this.side * lo[2]], [hi[0] - lo[0], hi[1] - lo[1], this.side * (hi[2] - lo[2])]];
    const focal = (0.5 * h) / Math.tan(FOV / 2), dist = focal / px;
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const view = [cy, sp * sy, -cp * sy, 0, 0, cp, sp, 0, sy, -sp * cy, cp * cy, 0, 0, 0, -dist, 1];
    const f = 1 / Math.tan(FOV / 2), near = 0.1 * dist, far = dist + 9;
    const shift = [(2 * (box.x + box.w / 2)) / w - 1, 1 - (2 * (box.y + box.h / 2)) / h]; // a lens shift puts the body in its box
    const proj = [(f * h) / w, 0, 0, 0, 0, f, 0, 0, -shift[0], -shift[1], -(far + near) / (far - near), -1, 0, 0, (-2 * far * near) / (far - near), 0];
    const ease = this.fade * this.fade * (3 - 2 * this.fade);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...this.bg, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE0);

    const b = this.body.u;
    gl.useProgram(this.body.p); gl.disable(gl.BLEND); gl.depthMask(true);
    gl.bindTexture(gl.TEXTURE_2D, this.pressure);
    gl.uniformMatrix4fv(b.uProj, false, proj); gl.uniformMatrix4fv(b.uView, false, view);
    const [bodyLo, bodySpan] = place(head.body), [lineLo, lineSpan] = place(head.lines);
    gl.uniform3fv(b.uLo, bodyLo); gl.uniform3fv(b.uSpan, bodySpan); gl.uniform1f(b.uSide, this.side);
    gl.uniform2f(b.uCp, head.cp.min, head.cp.max); gl.uniform2fv(b.uBar, this.bar);
    gl.uniform1f(b.uFade, ease); gl.uniform3fv(b.uBg, this.bg);
    gl.bindVertexArray(s.bodyVao); gl.drawElements(gl.TRIANGLES, s.bodyCount, s.bodyType, 0);

    const l = this.line.u, k = canvas.width / w;
    gl.useProgram(this.line.p); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
    gl.bindTexture(gl.TEXTURE_2D, this.speed);
    gl.uniformMatrix4fv(l.uProj, false, proj); gl.uniformMatrix4fv(l.uView, false, view);
    gl.uniform3fv(l.uLo, lineLo); gl.uniform3fv(l.uSpan, lineSpan);
    gl.uniform2f(l.uRes, canvas.width, canvas.height); gl.uniform2f(l.uScale, head.tauMax, head.speedMax);
    gl.uniform1f(l.uFocal, focal * k); gl.uniform1f(l.uWidth, 0.0032); gl.uniform1f(l.uMinPx, 1.1 * k);
    gl.uniform1f(l.uTime, 40 + this.t); gl.uniform1f(l.uGap, GAP); gl.uniform1f(l.uFade, ease); gl.uniform1f(l.uDist, dist);
    const q = box.quiet; // {axis: 'x'|'y', from, to, level} in CSS px
    gl.uniform4f(l.uQuiet, q.axis === 'y' ? 1 : 0, (q.axis === 'y' ? h - q.from : q.from) * k, (q.axis === 'y' ? h - q.to : q.to) * k, q.level);
    gl.bindVertexArray(s.lineVao); gl.drawElements(gl.TRIANGLES, s.lineCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }
}

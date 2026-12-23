// The picture around the airfoil: the panel method's velocity, summed on the GPU at every texel, then drawn as pressure
// color and as streaks that move with the flow. Everything here is in display axes: chord units, origin at the quarter
// chord, freestream along +x, so the airfoil pitches and the wind stays level.
import { program } from './gl.js';

const TRAIL = 14; // points per streak
const TRAIL_TIME = 0.17; // its length, in chords at the freestream speed

const QUAD_VS = `
out vec2 vUv;
void main() { vUv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(vUv * 2.0 - 1.0, 0.0, 1.0); }`;

// The kernels are documented at the top of panel.js.
const FIELD_FS = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSeg; uniform int uCount, uBody; uniform vec4 uRegion; uniform vec2 uTurn;
void main() {
  vec2 d = mix(uRegion.xy, uRegion.zw, vUv);
  vec2 p = vec2(uTurn.x * d.x - uTurn.y * d.y + 0.25, uTurn.y * d.x + uTurn.x * d.y);
  vec2 v = uTurn;
  float inside = 0.0;
  for (int j = 0; j < uCount; j++) {
    vec4 e = texelFetch(uSeg, ivec2(2 * j, 0), 0);
    vec2 s = texelFetch(uSeg, ivec2(2 * j + 1, 0), 0).xy;
    vec2 a = p - e.xy, b = p - e.zw, t = normalize(e.zw - e.xy);
    float L = log((dot(a, a) + 1e-9) / (dot(b, b) + 1e-9)) * 0.0795774715;
    float B = atan(a.x * b.y - a.y * b.x, dot(a, b)) * 0.1591549431;
    vec2 S = vec2(L * t.x - B * t.y, L * t.y + B * t.x);
    v += s.x * S + s.y * vec2(S.y, -S.x);
    if (j < uBody) inside += B;
  }
  o = vec4(uTurn.x * v.x + uTurn.y * v.y, uTurn.x * v.y - uTurn.y * v.x, inside, 1.0);
}`;

const PRESSURE_FS = `
in vec2 vUv; out vec4 o;
uniform sampler2D uField; uniform vec4 uRegion, uView; uniform vec3 uBg;
void main() {
  vec2 d = mix(uView.xy, uView.zw, vUv);
  vec3 f = texture(uField, (d - uRegion.xy) / (uRegion.zw - uRegion.xy)).xyz;
  float cp = 1.0 - dot(f.xy, f.xy);
  vec3 c = cp < 0.0 ? vec3(0.24, 0.56, 0.86) : vec3(0.86, 0.24, 0.26);
  float a = 0.85 * (1.0 - exp(-1.1 * pow(abs(cp), 1.35)));
  vec2 edge = smoothstep(vec2(0.0), vec2(0.06, 0.16), vUv) * smoothstep(vec2(0.0), vec2(0.06, 0.16), 1.0 - vUv);
  o = vec4(mix(uBg, c, f.z > 0.5 ? 0.0 : a * edge.x * edge.y), 1.0);
}`;

const FIELD_GLSL = `
uniform sampler2D uField; uniform vec4 uRegion;
vec3 field(vec2 d) { return textureLod(uField, (d - uRegion.xy) / (uRegion.zw - uRegion.xy), 0.0).xyz; }`;

const MOVE_VS = `
in vec4 aState; out vec4 vState; // x, y, age, life
uniform float uDt; uniform uint uSeed; ${FIELD_GLSL}
uint seed;
float rnd() { seed = seed * 747796405u + 2891336453u; uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u; return float((w >> 22u) ^ w) / 4294967296.0; }
void main() {
  seed = uint(gl_VertexID) * 1973u + uSeed * 9277u;
  vec2 p = aState.xy;
  vec3 m = field(p + 0.5 * uDt * field(p).xy);
  p += uDt * m.xy;
  float age = aState.z + uDt, life = aState.w;
  if (age > life || m.z > 0.5 || any(lessThan(p, uRegion.xy)) || any(greaterThan(p, uRegion.zw))) {
    rnd(); p = mix(uRegion.xy, uRegion.zw, vec2(rnd(), rnd())); life = 0.7 + 1.3 * rnd(); age = 0.0;
  }
  vState = vec4(p, age, life);
}`;

const STREAK_VS = `
in vec4 aState; out float vSide, vHalf, vAlpha;
uniform vec4 uView; uniform vec2 uRes; uniform float uWide, uTime; ${FIELD_GLSL}
void main() {
  int k = gl_VertexID >> 1;
  float h = uTime / float(${TRAIL}), ok = 1.0;
  vec2 p = aState.xy;
  vec3 f = field(p);
  for (int i = 0; i < k; i++) { // back along the streamline to where this streak was
    p -= h * field(p - 0.5 * h * f.xy).xy;
    f = field(p);
    if (f.z > 0.5) ok = 0.0;
  }
  float s = float(k) / float(${TRAIL});
  vec2 px = (p - uView.xy) / (uView.zw - uView.xy) * uRes, t = normalize(f.xy + 1e-6);
  vHalf = 0.5 * uWide + 0.6;
  vSide = (float(gl_VertexID & 1) * 2.0 - 1.0) * vHalf;
  px += vec2(-t.y, t.x) * vSide;
  vec2 uv = (p - uView.xy) / (uView.zw - uView.xy), edge = smoothstep(vec2(0.0), vec2(0.03, 0.1), uv) * smoothstep(vec2(0.0), vec2(0.03, 0.1), 1.0 - uv);
  vAlpha = edge.x * edge.y * ok * pow(1.0 - s, 1.3) * smoothstep(0.0, 0.18, aState.z) * smoothstep(0.0, 0.18, aState.w - aState.z);
  gl_Position = vec4(px / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;

const STREAK_FS = `
in float vSide, vHalf, vAlpha; out vec4 o;
void main() { float a = 0.72 * vAlpha * clamp(vHalf - abs(vSide), 0.0, 1.0); o = vec4(vec3(0.93, 0.96, 1.0) * a, a); }`;

export class AirfoilFlow {
  constructor(canvas, background, count) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) throw new Error('no WebGL2 float targets');
    Object.assign(this, { canvas, gl, count, seed: 1 });
    this.bg = [0, 2, 4].map((i) => parseInt(background.slice(1 + i, 3 + i), 16) / 255);
    this.fieldProgram = program(gl, QUAD_VS, FIELD_FS);
    this.pressureProgram = program(gl, QUAD_VS, PRESSURE_FS);
    this.streakProgram = program(gl, STREAK_VS, STREAK_FS);
    this.moveProgram = this.transform();
    this.segments = this.texture(gl.NEAREST);
    this.field = this.texture(gl.LINEAR);
    this.target = gl.createFramebuffer();
    this.empty = gl.createVertexArray();
    const start = Float32Array.from({ length: 4 * count }, (_, i) => (i % 4 === 3 ? 0 : 9)); // all dead, so that all are born at the first step
    this.states = [0, 1].map(() => {
      const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, start, gl.DYNAMIC_COPY);
      const vao = (prog, divisor) => {
        const v = gl.createVertexArray(), a = prog.a('aState'); gl.bindVertexArray(v);
        gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(a, divisor);
        return v;
      };
      return { buffer, move: vao(this.moveProgram, 0), draw: vao(this.streakProgram, 1) };
    });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null); // a buffer that is still bound here may not take feedback
    this.feedback = gl.createTransformFeedback();
  }

  transform() {
    const { gl } = this;
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, MOVE_VS], [gl.FRAGMENT_SHADER, 'out vec4 o; void main() { o = vec4(0.0); }']]) {
      const s = gl.createShader(type); gl.shaderSource(s, `#version 300 es\nprecision highp float;\n${src}`); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.transformFeedbackVaryings(p, ['vState'], gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = Object.fromEntries(['uDt', 'uSeed', 'uField', 'uRegion'].map((k) => [k, gl.getUniformLocation(p, k)]));
    return { p, u, a: (name) => gl.getAttribLocation(p, name) };
  }

  texture(filter) {
    const { gl } = this, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [['MIN_FILTER', filter], ['MAG_FILTER', filter], ['WRAP_S', gl.CLAMP_TO_EDGE], ['WRAP_T', gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${k}`], v);
    return t;
  }

  /** The visible rectangle [x0, y0, x1, y1] in chords; the field reaches a little farther, so that streaks enter from outside. */
  setView(view) {
    const { gl } = this;
    this.view = view;
    this.region = [view[0] - 0.12, view[1] - 0.06, view[2] + 0.03, view[3] + 0.06];
    const width = Math.round(Math.min(Math.max(170 * (view[2] - view[0]), 320), 640)), height = Math.round((width * (this.region[3] - this.region[1])) / (this.region[2] - this.region[0]));
    this.size = [width, height];
    gl.bindTexture(gl.TEXTURE_2D, this.field);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.field, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Takes PanelMethod.solve()'s result and computes the velocity field for it. */
  setSolution(s, alphaDeg) {
    const { gl, fieldProgram: { p, u } } = this;
    const nBody = s.sigma.length, nWake = s.wakeSigma.length, n = nBody + nWake;
    const data = new Float32Array(8 * n);
    for (let j = 0; j < nBody; j++) data.set([s.points[2 * j], s.points[2 * j + 1], s.points[2 * j + 2], s.points[2 * j + 3], s.sigma[j], s.vortex[j]], 8 * j);
    for (let k = 0; k < nWake; k++) data.set([s.wakePoints[2 * k], s.wakePoints[2 * k + 1], s.wakePoints[2 * k + 2], s.wakePoints[2 * k + 3], s.wakeSigma[k], 0], 8 * (nBody + k));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.segments);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2 * n, 1, 0, gl.RGBA, gl.FLOAT, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, ...this.size);
    gl.disable(gl.BLEND);
    gl.useProgram(p);
    gl.uniform1i(u.uCount, n); gl.uniform1i(u.uBody, nBody); gl.uniform4fv(u.uRegion, this.region);
    const a = (alphaDeg * Math.PI) / 180;
    gl.uniform2f(u.uTurn, Math.cos(a), Math.sin(a));
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Moves the streaks by dt (chords at the freestream speed) and draws one frame. */
  draw(dt, dpr, still) {
    const { gl, canvas } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.field);
    if (dt > 0 || !this.born) {
      for (let i = this.born ? 1 : still ? 40 : 90; i > 0; i--) this.move(this.born ? dt : 0.02); // the first frame starts from a settled crowd
      this.born = true;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    const { p, u } = this.pressureProgram;
    gl.useProgram(p); gl.disable(gl.BLEND);
    gl.uniform4fv(u.uRegion, this.region); gl.uniform4fv(u.uView, this.view); gl.uniform3fv(u.uBg, this.bg);
    gl.bindVertexArray(this.empty); gl.drawArrays(gl.TRIANGLES, 0, 3);

    const s = this.streakProgram;
    gl.useProgram(s.p); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.uniform4fv(s.u.uRegion, this.region); gl.uniform4fv(s.u.uView, this.view);
    gl.uniform2f(s.u.uRes, canvas.width, canvas.height); gl.uniform1f(s.u.uWide, 1.15 * dpr); gl.uniform1f(s.u.uTime, still ? 2.2 * TRAIL_TIME : TRAIL_TIME);
    gl.bindVertexArray(this.states[0].draw);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (TRAIL + 1), this.count);
    gl.bindVertexArray(null);
  }

  move(dt) {
    const { gl, moveProgram: { p, u }, states } = this;
    gl.useProgram(p); gl.enable(gl.RASTERIZER_DISCARD);
    gl.uniform1f(u.uDt, dt); gl.uniform1ui(u.uSeed, this.seed++); gl.uniform4fv(u.uRegion, this.region);
    gl.bindVertexArray(states[0].move);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.feedback);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, states[1].buffer);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, this.count); gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    states.reverse();
  }
}

// The airfoil section: a shape the visitor can pull on, analyzed by NeuralFoil at every frame. The network gives the forces
// and the boundary layer; the panel method (panel.js) turns them into the flow outside; airfoil-flow.js draws it.
import { animate } from './gl.js';
import { loadNeuralFoil } from './neuralfoil.js';
import { PRESETS, coords, surfaceY, drag, constrain } from './airfoil.js';
import { PanelMethod } from './panel.js';
import { AirfoilFlow } from './airfoil-flow.js';
import { reduceDrag } from './optimize.js';

const RAD = Math.PI / 180;
const ALPHAS = Float64Array.from({ length: 49 }, (_, i) => -8 + 0.5 * i);
const LAYER = 'rgba(246, 171, 45, 0.6)';
const START = { preset: 'naca4412', alpha: 4, re: 1e6 };

// The two charts share the lift axis, as in a printed airfoil data sheet. All in the SVG's own pixels.
const BOX = { top: 26, bottom: 236, a: [30, 176], b: [204, 366] };
const yCL = (cl) => BOX.bottom - ((cl + 0.8) / 3.2) * (BOX.bottom - BOX.top);
const xAlpha = (a) => BOX.a[0] + ((a + 8) / 24) * (BOX.a[1] - BOX.a[0]);
const xCD = (cd) => BOX.b[0] + (cd / 0.03) * (BOX.b[1] - BOX.b[0]);

export async function startAirfoil(root, { still, background, weights }) {
  const $ = (name) => root.querySelector(`[data-el="${name}"]`);
  const box = $('canvas'), space = $('lab-space'), glCanvas = $('gl'), ink = $('ink'), pen = ink.getContext('2d');
  const [nf, flow] = await Promise.all([
    loadNeuralFoil(weights),
    AirfoilFlow.create(glCanvas, background, innerWidth < 700 ? 500 : 1700).catch((e) => { console.info('Airfoil flow picture off:', e.message); glCanvas.remove(); return null; }),
  ]);
  const panel = new PanelMethod(120);

  let preset, shape, alpha = START.alpha, Re = START.re, ghost = null, result = null, polar = null;
  let newShape = true, newPoint = true, newPolar = true, frameCount = 0, job = null, hover = null, grab = null;
  let w = 0, h = 0, dpr = 1, chord = 1, view = [0, 0, 1, 1];

  // ---- geometry on screen ----
  const toScreen = (x, y) => {
    const c = Math.cos(alpha * RAD), s = Math.sin(alpha * RAD), dx = x - 0.25;
    return [(c * dx + s * y - view[0]) * chord, (view[3] + s * dx - c * y) * chord];
  };
  const toAirfoil = (px, py) => {
    const c = Math.cos(alpha * RAD), s = Math.sin(alpha * RAD), dx = px / chord + view[0], dy = view[3] - py / chord;
    return [c * dx - s * dy + 0.25, s * dx + c * dy];
  };
  /** The surface point nearest to a screen position, if within `reach` pixels. */
  const nearest = (px, py, reach) => {
    let best = null;
    for (const side of ['upper', 'lower']) for (let i = 0; i <= 80; i++) {
      const x = 0.012 + 0.95 * (0.5 - 0.5 * Math.cos((Math.PI * i) / 80)), [a, b] = toScreen(x, surfaceY(shape, side, x)), d = Math.hypot(a - px, b - py);
      if (d < (best?.d ?? reach)) best = { side, x, d };
    }
    return best;
  };

  function resize() {
    w = box.clientWidth; h = box.clientHeight; dpr = Math.min(devicePixelRatio || 1, 2);
    const room = space.getBoundingClientRect(), x = room.left - box.getBoundingClientRect().left; // where the airfoil goes
    chord = Math.min(0.8 * room.width, 1.45 * h);
    const left = x + (room.width - chord) / 2 + 0.25 * chord, up = 0.47 * h;
    view = [-left / chord, -(h - up) / chord, (w - left) / chord, up / chord];
    for (const c of [glCanvas, ink]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    flow?.setView(view);
    newPoint = true;
    loop?.request();
  }

  // ---- physics ----
  function compute() {
    if (newShape || newPoint) {
      result = nf.analyze(shape, alpha, Re);
      if (newShape) panel.setShape(shape);
      const outer = panel.solve(alpha, result);
      flow?.setSolution(outer, alpha);
      result.trusted = Math.abs(outer.CL - result.CL) < 0.1;
      result.wake = outer.wakePoints;
      newPolar ||= newShape;
      newShape = newPoint = false;
      readout();
    }
    if (newPolar && (!(grab || job) || frameCount % 3 === 0)) {
      polar = nf.polar(shape, ALPHAS, Re);
      newPolar = false;
      curve('now', polar);
      if (ghost) curve('was', ghost.polar);
    }
    dot();
  }

  // ---- text and charts ----
  const text = (name, value) => { const el = $(name); if (el.textContent !== value) el.textContent = value; };
  function readout() {
    text('cl', result.CL.toFixed(2).replace('-', '−'));
    text('cd', result.CD.toFixed(4));
    text('ld', Math.round(result.CL / result.CD).toString().replace('-', '−'));
    text('conf', `${Math.round(100 * result.confidence)}%`);
    text('alpha-value', `${alpha.toFixed(1).replace('-', '−')}°`);
    text('re-value', Number(Re.toPrecision(2)).toLocaleString('en-US'));
    root.classList.toggle('is-stalled', !result.trusted);
  }
  function curve(name, p) {
    let a = '', b = '', up = false;
    for (let i = 0; i < ALPHAS.length; i++) {
      if (p.confidence[i] < 0.35) { up = false; continue; }
      const y = yCL(p.CL[i]).toFixed(1), c = up ? 'L' : 'M';
      a += `${c}${xAlpha(ALPHAS[i]).toFixed(1)} ${y}`;
      b += `${c}${xCD(p.CD[i]).toFixed(1)} ${y}`;
      up = true;
    }
    $(`${name}-a`).setAttribute('d', a);
    $(`${name}-b`).setAttribute('d', b);
  }
  function dot() {
    const y = yCL(result.CL);
    for (const [name, x] of [['dot-a', xAlpha(alpha)], ['dot-b', Math.min(xCD(result.CD), BOX.b[1] + 6)]]) { $(name).setAttribute('cx', x); $(name).setAttribute('cy', y); }
  }
  const say = (message) => text('status', message);

  // ---- drawing on top of the flow ----
  function outline(s) {
    const xy = coords(s, 70);
    pen.beginPath();
    for (let i = 0; i < xy.length; i += 2) pen.lineTo(...toScreen(xy[i], xy[i + 1]));
    pen.closePath();
  }
  /** The boundary layer's thickness at station i, from the network's theta and H by Drela's formula. */
  const thickness = ({ theta, H }, i) => Math.min(theta[i] * (3.15 + 1.72 / Math.max(H[i] - 1, 0.1) + H[i]), 0.5);
  const fill = (points) => { pen.beginPath(); for (const p of points) pen.lineTo(...p); pen.closePath(); pen.fill(); };
  /** Fills one side's layer; returns its outer edge at the trailing edge, where the wake takes over. */
  function layer(side) {
    const sign = side === 'upper' ? 1 : -1, n = nf.blX.length, wall = [], edge = [];
    for (let i = 0; i <= n; i++) {
      const x = i < n ? nf.blX[i] : 1, a = Math.max(x - 1e-3, 0), b = Math.min(x + 1e-3, 1), y = surfaceY(shape, side, x);
      const slope = (surfaceY(shape, side, b) - surfaceY(shape, side, a)) / (b - a), d = (sign * thickness(result[side], Math.min(i, n - 1))) / Math.hypot(1, slope);
      wall.push(toScreen(x, y)); edge.push(toScreen(x - slope * d, y + d));
    }
    fill([...wall, ...edge.slice().reverse()]);
    return edge[n];
  }
  /** Beyond the trailing edge both layers go on as the wake, drawn along the panel method's wake line and fading out. */
  function wake(top, bottom) {
    const at = result.wake, n = at.length / 2, up = [top], down = [bottom], last = nf.blX.length - 1;
    for (let k = 1; k < n; k++) {
      const dx = at[2 * k] - at[2 * k - 2], dy = at[2 * k + 1] - at[2 * k - 1], l = Math.hypot(dx, dy) || 1, s = 1 - (0.35 * k) / (n - 1);
      for (const [list, d] of [[up, s * thickness(result.upper, last)], [down, -s * thickness(result.lower, last)]]) list.push(toScreen(at[2 * k] - (dy / l) * d, at[2 * k + 1] + (dx / l) * d));
    }
    const fade = pen.createLinearGradient(...toScreen(1, 0), ...toScreen(at[2 * n - 2], at[2 * n - 1]));
    fade.addColorStop(0, LAYER); fade.addColorStop(1, 'rgba(246, 171, 45, 0)');
    pen.fillStyle = fade;
    fill([...up, ...down.reverse()]);
  }
  function paint() {
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.clearRect(0, 0, w, h);
    if (!flow) { pen.fillStyle = background; pen.fillRect(0, 0, w, h); }
    pen.fillStyle = LAYER;
    wake(layer('upper'), layer('lower'));
    outline(shape); pen.fillStyle = '#eef2f7'; pen.fill();
    if (ghost) { outline(ghost.shape); pen.setLineDash([5, 4]); pen.lineWidth = 1.3; pen.strokeStyle = '#5d6b7e'; pen.stroke(); pen.setLineDash([]); }
    const at = grab ?? hover;
    if (at) {
      const [x, y] = toScreen(at.x, surfaceY(shape, at.side, at.x));
      pen.beginPath(); pen.arc(x, y, grab ? 9 : 7, 0, 7); pen.fillStyle = '#0c121b'; pen.fill(); pen.lineWidth = 2.5; pen.strokeStyle = '#f6ab2d'; pen.stroke();
    }
  }

  // ---- actions ----
  const cancel = () => { if (job) { job = null; say(''); } $('optimize').disabled = false; };
  function choose(id) {
    cancel();
    preset = PRESETS.find((p) => p.id === id);
    shape = preset.shape; ghost = null; newShape = true;
    for (const c of ['was-a', 'was-b']) $(c).setAttribute('d', '');
    $('preset').value = id;
    say('');
    loop.request();
  }
  const setAlpha = (value) => { alpha = value; $('alpha').value = value; newPoint = true; };
  const remember = () => { ghost = { shape, polar: polar ?? nf.polar(shape, ALPHAS, Re), CD: result.CD }; };

  function optimize() {
    cancel();
    if (alpha < -2 || alpha > 8 || result.CL < 0.05) setAlpha(Math.min(Math.max(alpha, 2), 6));
    newShape = true; compute();
    remember();
    job = { steps: reduceDrag(nf, shape, alpha, Re), CD: result.CD, ms: 0, calls: 0 };
    $('optimize').disabled = true;
    root.classList.add('is-used');
    say('Searching…');
    if (still) while (job) step();
    loop.request();
  }
  function step() {
    const t0 = performance.now(), { value, done } = job.steps.next();
    job.ms += performance.now() - t0;
    if (!done) { shape = value.shape; setAlpha(value.alpha); job.calls = value.calls; newShape = true; return; }
    const now = nf.analyze(shape, alpha, Re).CD, saved = Math.round(100 * (1 - now / job.CD));
    const seconds = (job.ms / 1000).toFixed(1), calls = job.calls.toLocaleString('en-US');
    say(saved >= 2 ? `${saved}% less drag at the same lift and pitching moment, after ${calls} analyses in ${seconds} sec. Dashed: where it started.`
      : `Already close to the best this search can find (${calls} analyses in ${seconds} sec).`);
    job = null;
    $('optimize').disabled = false;
    newPolar = true;
  }

  // ---- pointer ----
  const place = (e) => { const r = ink.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  ink.addEventListener('pointermove', (e) => {
    const [px, py] = place(e);
    if (grab) {
      const [, y] = toAirfoil(px + grab.dx, py + grab.dy);
      shape = constrain(drag(grab.shape, grab.side, grab.x, y), grab.side);
      newShape = true;
    } else hover = e.pointerType === 'mouse' ? nearest(px, py, 26) : null;
    ink.style.cursor = grab ? 'grabbing' : hover ? 'grab' : 'default';
    loop.request();
  });
  ink.addEventListener('pointerdown', (e) => {
    const [px, py] = place(e), at = nearest(px, py, e.pointerType === 'mouse' ? 26 : 44);
    if (!at) return;
    cancel();
    const [sx, sy] = toScreen(at.x, surfaceY(shape, at.side, at.x));
    if (!ghost) remember();
    grab = { ...at, shape, dx: sx - px, dy: sy - py };
    ink.setPointerCapture(e.pointerId);
    root.classList.add('is-used');
    say('');
    loop.request();
  });
  const release = () => { if (grab) { grab = null; newPolar = true; loop.request(); } };
  for (const type of ['pointerup', 'pointercancel']) ink.addEventListener(type, release);
  ink.addEventListener('pointerleave', () => { if (!grab) { hover = null; loop.request(); } });
  ink.addEventListener('touchstart', (e) => { // a touch on the airfoil reshapes it; anywhere else it scrolls the page
    const [px, py] = place(e.touches[0]);
    if (nearest(px, py, 44)) e.preventDefault();
  }, { passive: false });

  // ---- controls ----
  $('preset').replaceChildren(...PRESETS.map((p) => new Option(p.name, p.id)));
  $('preset').addEventListener('change', (e) => choose(e.target.value));
  $('alpha').addEventListener('input', (e) => { cancel(); alpha = +e.target.value; newPoint = true; loop.request(); });
  $('re').addEventListener('input', (e) => { cancel(); Re = 10 ** +e.target.value; newPoint = newPolar = true; if (ghost) ghost.polar = nf.polar(ghost.shape, ALPHAS, Re); loop.request(); });
  $('optimize').addEventListener('click', optimize);
  $('reset').addEventListener('click', () => { alpha = START.alpha; Re = START.re; $('alpha').value = alpha; $('re').value = Math.log10(Re); newPoint = true; choose(preset.id); });

  const loop = animate(box, (dt, ms) => {
    frameCount++;
    for (let i = ms > 40 ? 4 : 1; job && i > 0; i--) step(); // one step per frame shows the search; slow displays skip some
    compute();
    flow?.draw(dt * 0.85, dpr, still);
    paint();
    if (newPolar || job) loop.request();
  }, still);
  new ResizeObserver(resize).observe(box);
  resize();
  choose(START.preset);
  $('alpha').value = alpha; $('re').value = Math.log10(Re);
  compute();
  root.classList.add('is-live');

  // How long one analysis takes on this device, for the caption.
  const t0 = performance.now();
  let n = 0;
  while (performance.now() - t0 < 12 || n < 20) { nf.analyze(shape, alpha, Re); n++; }
  const ms = (performance.now() - t0) / n;
  text('speed', `${ms < 0.095 ? ms.toFixed(2) : ms.toFixed(1)} ms`);
  return { pause: loop.pause };
}

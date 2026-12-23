// The airfoil section: a shape the visitor can pull on, analyzed by NeuralFoil at every frame. The network gives the forces
// and the boundary layer; the panel method (panel.js) turns them into the flow outside; airfoil-flow.js draws it.
import { animate, fit } from './gl.js';
import { loadNeuralFoil } from './neuralfoil.js';
import { PRESETS, coords, surfaceY, drag, constrain } from './airfoil.js';
import { PanelMethod } from './panel.js';
import { AirfoilFlow } from './airfoil-flow.js';
import { reduceDrag } from './optimize.js';

const RAD = Math.PI / 180;
const ALPHAS = Float64Array.from({ length: 49 }, (_, i) => -8 + 0.5 * i);
const LAYER = 'rgba(246, 171, 45, 0.6)';
const START = { preset: 'naca4412', alpha: 4, re: 1e6 };
const SURE = 0.5; // below this confidence XFOIL, which the network learned from, would more likely fail than not

// The two charts share the lift axis, as in a printed airfoil data sheet. All in the SVG's own pixels.
const BOX = { top: 26, bottom: 236, a: [30, 176], b: [204, 366] };
const yCL = (cl) => BOX.bottom - ((cl + 0.8) / 3.2) * (BOX.bottom - BOX.top);
const xAlpha = (a) => BOX.a[0] + ((a + 8) / 24) * (BOX.a[1] - BOX.a[0]);
const xCD = (cd) => BOX.b[0] + (cd / 0.03) * (BOX.b[1] - BOX.b[0]);

export async function startAirfoil(root, { still, background, weights }) {
  const $ = (name) => root.querySelector(`[data-el="${name}"]`);
  const box = $('canvas'), space = $('lab-space'), ink = $('ink'), pen = ink.getContext('2d');
  let flow = null, loop = null;
  const [nf] = await Promise.all([loadNeuralFoil(weights), startPicture()]);
  const panel = new PanelMethod(120);

  /** Starts the picture of the flow, again if the device takes the graphics away and gives them back. The rest works without it. */
  async function startPicture() {
    const canvas = $('gl');
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); flow = null; root.classList.add('no-picture'); loop?.request(); });
    canvas.addEventListener('webglcontextrestored', async () => { canvas.replaceWith(canvas.cloneNode()); await startPicture(); resize(); });
    fit(canvas, Math.min(devicePixelRatio, 2));
    try { flow = await AirfoilFlow.create(canvas, background, innerWidth < 700 ? 500 : 1700); } catch (e) { console.info('Airfoil flow picture off:', e.message); }
    root.classList.toggle('no-picture', !flow);
  }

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
    w = box.clientWidth; h = box.clientHeight; dpr = Math.min(devicePixelRatio, 2);
    if (!w) return; // hidden, as in print
    const room = space.getBoundingClientRect(), x = room.left - box.getBoundingClientRect().left; // where the airfoil goes
    chord = Math.min(0.8 * room.width, 1.45 * h);
    const left = x + (room.width - chord) / 2 + 0.25 * chord, up = 0.47 * h;
    view = [-left / chord, -(h - up) / chord, (w - left) / chord, up / chord];
    for (const c of [$('gl'), ink]) fit(c, dpr);
    flow?.setView(view);
    newPoint = true;
    frame(0, 0); // at once, because a new size leaves the canvases blank
  }

  // ---- physics ----
  function compute() {
    if (newShape || newPoint) {
      result = nf.analyze(shape, alpha, Re);
      result.sure = result.confidence >= SURE;
      if (newShape) panel.setShape(shape);
      const outer = panel.solve(alpha, result.sure ? result : null);
      flow?.setSolution(outer, alpha);
      result.agrees = Math.abs(outer.CL - result.CL) < 0.15 * Math.max(1, Math.abs(result.CL));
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
    root.classList.toggle('is-unsure', !result.sure);
    text('warning', !result.sure ? 'Low confidence: the network has seen little like this, so don’t trust its numbers.'
      : flow && !result.agrees ? 'Here the flow picture and the network disagree on the lift, so take the picture as a sketch.' : '');
  }
  function curve(name, p) {
    let a = '', b = '', up = false;
    for (let i = 0; i < ALPHAS.length; i++) {
      if (p.confidence[i] < SURE) { up = false; continue; }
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
  /** The outer edge of one side's layer: along the wall, then along the panel method's wake line, thinning a little. */
  function edge(side, sign) {
    const { wake } = result, last = nf.blX.length - 1, steps = wake.length / 2 - 1, points = [];
    for (let i = 0; i <= last + 1; i++) {
      const x = i <= last ? nf.blX[i] : 1, a = Math.max(x - 1e-3, 0), b = Math.min(x + 1e-3, 1);
      const slope = (surfaceY(shape, side, b) - surfaceY(shape, side, a)) / (b - a), d = (sign * thickness(result[side], Math.min(i, last))) / Math.hypot(1, slope);
      points.push(toScreen(x - slope * d, surfaceY(shape, side, x) + d));
    }
    for (let k = 1; k <= steps; k++) {
      const dx = wake[2 * k] - wake[2 * k - 2], dy = wake[2 * k + 1] - wake[2 * k - 1], d = (sign * (1 - (0.35 * k) / steps) * thickness(result[side], last)) / (Math.hypot(dx, dy) || 1);
      points.push(toScreen(wake[2 * k] - dy * d, wake[2 * k + 1] + dx * d));
    }
    return points;
  }
  /** Both layers and the wake as one shape, which fades out downstream. The body is painted over its inside. */
  function layer() {
    const { wake } = result, fade = pen.createLinearGradient(...toScreen(1, 0), ...toScreen(...wake.slice(-2)));
    fade.addColorStop(0, LAYER); fade.addColorStop(1, 'rgba(246, 171, 45, 0)');
    pen.beginPath();
    for (const p of [...edge('upper', 1), ...edge('lower', -1).reverse()]) pen.lineTo(...p);
    pen.fillStyle = fade; pen.fill();
  }
  function paint() {
    pen.setTransform(dpr, 0, 0, dpr, 0, 0);
    pen.clearRect(0, 0, w, h);
    if (!flow) { pen.fillStyle = background; pen.fillRect(0, 0, w, h); }
    if (result.sure) layer();
    outline(shape); pen.fillStyle = '#eef2f7'; pen.fill();
    if (ghost) { outline(ghost.shape); pen.setLineDash([5, 4]); pen.lineWidth = 1.3; pen.strokeStyle = '#5d6b7e'; pen.stroke(); pen.setLineDash([]); }
    const at = grab ?? hover;
    if (at) {
      const [x, y] = toScreen(at.x, surfaceY(shape, at.side, at.x));
      pen.beginPath(); pen.arc(x, y, grab ? 9 : 7, 0, 7); pen.fillStyle = '#0c121b'; pen.fill(); pen.lineWidth = 2.5; pen.strokeStyle = '#f6ab2d'; pen.stroke();
    }
  }

  // ---- actions ----
  const cancel = () => { job = null; say(''); $('optimize').disabled = false; }; // what the last search said holds only for its own angle and speed
  function choose(id) {
    cancel();
    preset = PRESETS.find((p) => p.id === id);
    shape = preset.shape; ghost = null; newShape = true;
    for (const c of ['was-a', 'was-b']) $(c).setAttribute('d', '');
    $('preset').value = id;
    loop.request();
  }
  const setAlpha = (value) => { alpha = value; $('alpha').value = value; newPoint = true; };
  const remember = () => { ghost = { shape, polar: polar ?? nf.polar(shape, ALPHAS, Re) }; };

  function optimize() {
    cancel();
    const from = alpha;
    if (alpha < -2 || alpha > 8 || result.CL < 0.05) setAlpha(Math.min(Math.max(alpha, 2), 6)); // the search needs some lift, and room below stall
    newShape = true; compute();
    remember();
    job = { steps: reduceDrag(nf, shape, alpha, Re), before: result, ms: 0, at: alpha === from ? '' : `Starting at ${alpha}°: ` };
    $('optimize').disabled = true;
    root.classList.add('is-used');
    say('Searching…');
    if (still) while (job) step();
    loop.request();
  }
  function step() {
    const t0 = performance.now(), { value, done } = job.steps.next();
    job.ms += performance.now() - t0;
    if (!done) { shape = value.shape; setAlpha(value.alpha); newShape = true; return; }
    const saved = Math.round(100 * (1 - nf.analyze(shape, alpha, Re).CD / job.before.CD));
    const effort = `${value.calls.toLocaleString('en-US')} analyses in ${(job.ms / 1000).toFixed(1)} sec`;
    say(job.at + (!job.before.sure ? `A shape near yours that the network is surer of, after ${effort}. Dashed: yours.`
      : saved >= 2 ? `${saved}% less drag at the same lift, with nearly the same pitching moment, after ${effort}. Dashed: where it started.`
        : `Already close to the best this search can find (${effort}).`));
    job = null;
    $('optimize').disabled = false;
    newPolar = true;
  }

  /** Saves the section as a Selig-format coordinate file, which XFOIL and CAD tools read. */
  function save() {
    const xy = coords(shape, 80), name = ghost ? `${preset.name} modified` : preset.name;
    const rows = Array.from({ length: xy.length / 2 }, (_, i) => `${xy[2 * i].toFixed(6).padStart(9)} ${xy[2 * i + 1].toFixed(6).padStart(9)}`);
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([`${name}\n${rows.join('\n')}\n`], { type: 'text/plain' })), download: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.dat` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  // ---- pointer ----
  const place = (e) => { const r = ink.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  ink.addEventListener('pointermove', (e) => {
    const [px, py] = place(e);
    if (grab) {
      if (e.pointerId !== grab.id) return;
      const [, y] = toAirfoil(px + grab.dx, py + grab.dy);
      shape = constrain(drag(grab.shape, grab.side, grab.x, y), grab.side);
      newShape = true;
    } else hover = e.pointerType === 'mouse' ? nearest(px, py, 26) : null;
    ink.style.cursor = grab ? 'grabbing' : hover ? 'grab' : 'default';
    loop.request();
  });
  ink.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button) return;
    const [px, py] = place(e), at = nearest(px, py, e.pointerType === 'mouse' ? 26 : 44);
    if (!at) return;
    cancel();
    const [sx, sy] = toScreen(at.x, surfaceY(shape, at.side, at.x));
    if (!ghost) remember();
    grab = { ...at, id: e.pointerId, shape, dx: sx - px, dy: sy - py };
    ink.setPointerCapture(e.pointerId);
    root.classList.add('is-used');
    loop.request();
  });
  const release = () => { if (grab) { grab = null; newPolar = true; loop.request(); } };
  for (const type of ['pointerup', 'pointercancel']) ink.addEventListener(type, release);
  ink.addEventListener('pointerleave', () => { if (!grab) { hover = null; loop.request(); } });
  ink.addEventListener('touchstart', (e) => { // one finger on the airfoil reshapes it; anywhere else it scrolls the page
    if (e.touches.length === 1 && nearest(...place(e.touches[0]), 44)) e.preventDefault();
  }, { passive: false });

  // ---- controls ----
  $('preset').replaceChildren(...PRESETS.map((p) => new Option(p.name, p.id)));
  $('preset').addEventListener('change', (e) => choose(e.target.value));
  $('alpha').addEventListener('input', (e) => { cancel(); alpha = +e.target.value; newPoint = true; loop.request(); });
  $('re').addEventListener('input', (e) => { cancel(); Re = 10 ** +e.target.value; newPoint = newPolar = true; if (ghost) ghost.polar = nf.polar(ghost.shape, ALPHAS, Re); loop.request(); });
  $('optimize').addEventListener('click', optimize);
  $('save').addEventListener('click', save);
  $('reset').addEventListener('click', () => { alpha = START.alpha; Re = START.re; $('alpha').value = alpha; $('re').value = Math.log10(Re); newPoint = true; choose(preset.id); });

  function frame(dt, ms) {
    if (!w) return;
    if (dpr !== Math.min(devicePixelRatio, 2)) { resize(); return; } // the window has moved to another display
    frameCount++;
    for (let i = ms > 40 ? 4 : 1; job && i > 0; i--) step(); // one step per frame shows the search; slow displays skip some
    compute();
    flow?.draw(dt * 0.85, dpr);
    paint();
    if (newPolar || job) loop.request();
  }
  loop = animate($('grid'), frame); // the whole section, because on a phone the picture leaves the screen before the controls do
  choose(START.preset);
  $('alpha').value = alpha; $('re').value = Math.log10(Re);
  resize();
  new ResizeObserver(resize).observe(box);
  root.classList.add('is-live');

  // How long one analysis takes on this device, for the caption.
  const t0 = performance.now();
  let n = 0;
  while (performance.now() - t0 < 12 || n < 20) { nf.analyze(shape, alpha, Re); n++; }
  const ms = (performance.now() - t0) / n;
  text('speed', `${ms < 0.095 ? ms.toFixed(2) : ms.toFixed(1)} ms`);
  return { pause: loop.pause };
}

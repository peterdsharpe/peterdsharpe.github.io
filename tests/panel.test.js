// The panel method against exact potential flows, XFOIL's inviscid lift, and NeuralFoil's viscous lift.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { PRESETS, constrain, drag, surfaceY } from '../js/airfoil.js';
import { NeuralFoil } from '../js/neuralfoil.js';
import { PanelMethod } from '../js/panel.js';

const RAD = Math.PI / 180;
const weights = gunzipSync(readFileSync(new URL('../data/neuralfoil-large.bin.gz', import.meta.url)));
const nf = new NeuralFoil(weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength));
const range = (a, b, step) => Array.from({ length: Math.round((b - a) / step) + 1 }, (_, i) => a + i * step);

test('cylinder: speed 2 |sin theta| and no lift', (t) => {
  const n = 120;
  const points = [];
  for (let k = 0; k <= n; k++) points.push(0.5 + 0.5 * Math.cos((2 * Math.PI * k) / n), 0.5 * Math.sin((2 * Math.PI * k) / n));
  const panels = new PanelMethod(n);
  panels.setPoints(points);
  const r = panels.solve(0, null);
  let worst = 0;
  r.Cp.forEach((cp, i) => {
    worst = Math.max(worst, Math.abs(cp - (1 - 4 * Math.sin((2 * Math.PI * (i + 0.5)) / n) ** 2)));
  });
  t.diagnostic(`max |Cp error| ${worst.toExponential(1)}, CL ${r.CL.toExponential(1)}`);
  assert.ok(worst < 0.01);
  assert.ok(Math.abs(r.CL) < 1e-10);
});

// Flow past a Karman-Trefftz airfoil: the map z = k (1 + w^k) / (1 - w^k), w = (c - 1) / (c + 1), of a circle through c = 1.
function karmanTrefftz(nPanels, alphaDeg, centre = [-0.09, 0.05], tailDeg = 12) {
  const k = 2 - tailDeg / 180;
  const alpha = alphaDeg * RAD;
  const R = Math.hypot(1 - centre[0], centre[1]);
  const beta = Math.asin(centre[1] / R);
  const mul = ([a, b], [c, d]) => [a * c - b * d, a * d + b * c];
  const div = ([a, b], [c, d]) => [(a * c + b * d) / (c * c + d * d), (b * c - a * d) / (c * c + d * d)];
  const pow = ([a, b], p) => {
    const r = Math.hypot(a, b) ** p;
    const angle = Math.atan2(b, a) * p;
    return [r * Math.cos(angle), r * Math.sin(angle)];
  };
  const at = (theta) => {
    const c = [centre[0] + R * Math.cos(theta), centre[1] + R * Math.sin(theta)];
    const w = div([c[0] - 1, c[1]], [c[0] + 1, c[1]]);
    const wk = pow(w, k);
    const gap = [1 - wk[0], -wk[1]];
    const z = div([k * (1 + wk[0]), k * wk[1]], gap);
    // dz/dc = 4 k^2 w^(k - 1) / ((1 - w^k)^2 (c + 1)^2)
    const dz = div(pow(w, k - 1), mul(mul(gap, gap), mul([c[0] + 1, c[1]], [c[0] + 1, c[1]])));
    const speed = Math.abs(2 * Math.sin(theta - alpha) + 2 * Math.sin(alpha + beta)) / (4 * k * k * Math.hypot(...dz));
    return { z, speed };
  };
  // From the trailing edge (theta = -beta) counterclockwise once round.
  const theta = (i) => -beta + (2 * Math.PI * i) / nPanels;
  const z = Array.from({ length: nPanels + 1 }, (_, i) => (i % nPanels ? at(theta(i)).z : [k, 0]));
  const xMin = Math.min(...z.map((p) => p[0]));
  const chord = k - xMin;
  return {
    points: z.flatMap((p) => [(p[0] - xMin) / chord, p[1] / chord]),
    Cp: Array.from({ length: nPanels }, (_, i) => 1 - at(theta(i + 0.5)).speed ** 2),
    CL: (8 * Math.PI * R * Math.sin(alpha + beta)) / chord,
  };
}

test('Karman-Trefftz airfoil: CL and Cp', (t) => {
  for (const alpha of [-4, 0, 4, 10]) {
    const errors = [120, 240].map((n) => {
      const exact = karmanTrefftz(n, alpha);
      const panels = new PanelMethod(n);
      panels.setPoints(exact.points);
      const r = panels.solve(alpha, null);
      const byPanel = [...r.Cp].map((cp, i) => Math.abs(cp - exact.Cp[i]));
      const rms = Math.sqrt(byPanel.reduce((s, e) => s + e * e, 0) / n);
      return { exact: exact.CL, CL: r.CL, rms, worst: Math.max(...byPanel.slice(3, -3)) };
    });
    const [e, fine] = errors;
    t.diagnostic(`alpha ${alpha}: CL ${e.CL.toFixed(4)}, exact ${e.exact.toFixed(4)}; Cp error rms ${e.rms.toFixed(4)}, `
      + `max ${e.worst.toFixed(3)} (240 panels: CL ${fine.CL.toFixed(4)}, rms ${fine.rms.toFixed(4)})`);
    assert.ok(Math.abs(e.CL - e.exact) < 0.03 * Math.max(1, Math.abs(e.exact)));
    assert.ok(e.rms < 0.05);
  }
});

test('velocity() meets the wall conditions and is source-free outside', () => {
  const { shape } = PRESETS[2];
  const panels = new PanelMethod();
  panels.setShape(shape);
  const bl = nf.analyze(shape, 5, 1e6);
  for (const layer of [null, bl]) {
    const r = panels.solve(5, layer);
    for (let i = 2; i < 118; i++) {
      const [x0, y0, x1, y1] = r.points.subarray(2 * i, 2 * i + 4);
      const length = Math.hypot(x1 - x0, y1 - y0);
      const [tx, ty] = [(x1 - x0) / length, (y1 - y0) / length];
      const [u, v] = panels.velocity((x0 + x1) / 2 + 1e-7 * ty, (y0 + y1) / 2 - 1e-7 * tx);
      assert.ok(Math.abs(u * tx + v * ty - r.Vt[i]) < 1e-4);
      assert.ok(Math.abs(u * ty - v * tx - (layer ? panels._blow[i] : 0)) < 1e-4);
    }
    const h = 1e-4;
    const [x, y] = [0.4, 0.3];
    const divergence = (panels.velocity(x + h, y)[0] - panels.velocity(x - h, y)[0] + panels.velocity(x, y + h)[1] - panels.velocity(x, y - h)[1]) / (2 * h);
    assert.ok(Math.abs(divergence) < 1e-6);
  }
});

test('inviscid CL of the presets against XFOIL', (t) => {
  const reference = JSON.parse(readFileSync(new URL('fixtures/xfoil-inviscid.json', import.meta.url))).cases;
  const panels = new PanelMethod();
  for (const { id, name, shape } of PRESETS) {
    panels.setShape(shape);
    const row = reference[id].map(({ alpha, CL }) => ({ alpha, CL, got: panels.solve(alpha, null).CL }));
    t.diagnostic(`${name.padEnd(12)} ${row.map((c) => `alpha ${c.alpha}: ${c.got.toFixed(3)}, XFOIL ${c.CL.toFixed(3)}`).join(' | ')}`);
    for (const c of row) assert.ok(Math.abs(c.got - c.CL) < 0.04, `${name} ${c.alpha}`);
  }
});

test('coupled CL of the presets against NeuralFoil, Re 1e6, alpha -4 to 10', (t) => {
  const panels = new PanelMethod();
  let sum = 0;
  let count = 0;
  for (const { name, shape } of PRESETS) {
    panels.setShape(shape);
    const difference = (alpha) => {
      const bl = nf.analyze(shape, alpha, 1e6);
      return panels.solve(alpha, bl).CL - bl.CL;
    };
    const d = range(-4, 10, 1).map(difference);
    const worst = Math.max(...d.map(Math.abs));
    const firstBad = range(0, 20, 0.5).find((alpha) => Math.abs(difference(alpha)) > 0.1);
    sum += d.reduce((s, e) => s + Math.abs(e), 0);
    count += d.length;
    t.diagnostic(`${name.padEnd(12)} mean ${(d.reduce((s, e) => s + e, 0) / d.length).toFixed(3)}, max ${worst.toFixed(3)}; `
      + `off by more than 0.1 from alpha ${firstBad ?? '> 20'}`);
    assert.ok(worst < 0.12, name);
  }
  t.diagnostic(`mean |difference| ${(sum / count).toFixed(3)}`);
});

test('the coupled field stays bounded and smooth through stall, for dragged shapes too', (t) => {
  const panels = new PanelMethod();
  let fastest = 0;
  let jump = 0;
  const shapes = PRESETS.flatMap(({ shape }) => [shape, constrain(drag(shape, 'upper', 0.3, surfaceY(shape, 'upper', 0.3) + 0.06), 'upper'),
    constrain(drag(shape, 'lower', 0.7, surfaceY(shape, 'lower', 0.7) + 0.05), 'lower')]);
  for (const shape of shapes) {
    panels.setShape(shape);
    for (const Re of [1e5, 1e6, 1e7]) {
      let before = null;
      for (const alpha of range(-20, 20, 0.25)) {
        const r = panels.solve(alpha, nf.analyze(shape, alpha, Re));
        assert.ok([...r.sigma, ...r.wakeSigma, ...r.wakePoints, ...r.Vt].every(Number.isFinite));
        fastest = Math.max(fastest, ...[...r.Vt].map(Math.abs));
        if (before !== null) jump = Math.max(jump, Math.abs(r.CL - before));
        before = r.CL;
      }
    }
  }
  t.diagnostic(`highest surface speed ${fastest.toFixed(1)}, largest CL change per 0.25 deg ${jump.toFixed(3)}`);
  assert.ok(fastest < 12);
  assert.ok(jump < 0.45);
});

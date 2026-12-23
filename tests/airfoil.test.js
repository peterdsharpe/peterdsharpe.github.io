// Shapes against AeroSandbox, and the behavior of drag() and constrain() under wild pointers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PRESETS, constrain, coords, drag, fit, surfaceY } from '../js/airfoil.js';

const geometry = JSON.parse(readFileSync(new URL('fixtures/geometry.json', import.meta.url)));
const flat = (s) => [...s.upper, ...s.lower, s.le, s.te];
const maxDiff = (a, b) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);
const X = Array.from({ length: 199 }, (_, i) => (i + 1) / 200);
const thickness = (s, x) => surfaceY(s, 'upper', x) - surfaceY(s, 'lower', x);

function random(seed) {
  let s = seed;
  return () => {
    s = (s * 48271) % 2147483647;
    return s / 2147483647;
  };
}

test('coords and fit equal AeroSandbox', (t) => {
  let worstCoords = 0;
  let worstFit = 0;
  for (const g of geometry) {
    worstCoords = Math.max(worstCoords, maxDiff([...coords(g.shape, 61)], g.coords));
    worstFit = Math.max(worstFit, maxDiff(flat(fit(g.raw)), flat(g.shape)));
  }
  t.diagnostic(`max |coords error| ${worstCoords.toExponential(1)} chord, max |fitted weight error| ${worstFit.toExponential(1)}`);
  assert.ok(worstCoords < 1e-14);
  assert.ok(worstFit < 1e-9);
});

test('presets are the database fits, and constrain leaves them alone', () => {
  assert.deepEqual(PRESETS.map((p) => p.id), geometry.map((g) => g.id));
  PRESETS.forEach((p, i) => {
    assert.ok(maxDiff(flat(p.shape), flat(geometry[i].shape)) < 1e-5);
    assert.deepEqual(flat(constrain(p.shape)), flat(p.shape), p.name);
  });
});

test('drag passes through the pointer with one local bump', (t) => {
  let widest = 0;
  for (const { shape } of PRESETS) {
    for (const side of ['upper', 'lower']) {
      for (const x of [0.02, 0.1, 0.3, 0.5, 0.7, 0.9, 0.96]) {
        const y = surfaceY(shape, side, x) + 0.02;
        const next = drag(shape, side, x, y);
        assert.ok(Math.abs(surfaceY(next, side, x) - y) < 1e-14);
        const other = side === 'upper' ? 'lower' : 'upper';
        assert.deepEqual(next[other], shape[other]);
        const bump = X.map((xi) => surfaceY(next, side, xi) - surfaceY(shape, side, xi));
        const turns = bump.slice(2).filter((b, i) => (b - bump[i + 1]) * (bump[i + 1] - bump[i]) < 0).length;
        assert.ok(bump.every((b) => b > -1e-15) && turns <= 1, 'one bump of one sign');
        const half = X.filter((_, i) => bump[i] > 0.01);
        widest = Math.max(widest, half.at(-1) - half[0]);
        if (x >= 0.1 && x <= 0.9) assert.ok(Math.max(...bump) < 0.02 * 1.25, `peak at the pointer: ${x} ${Math.max(...bump)}`);
      }
    }
  }
  t.diagnostic(`widest bump at half its height: ${widest.toFixed(2)} chord`);
});

test('any pointer path gives valid airfoils, without jumps, and comes back exactly', (t) => {
  const next = random(7);
  let steepest = 0;
  let thinnest = Infinity;
  const times = [];
  for (const { shape } of PRESETS) {
    for (const side of ['upper', 'lower']) {
      for (let path = 0; path < 6; path++) {
        const x = 0.03 + 0.92 * next();
        const start = surfaceY(shape, side, x);
        const at = (y) => {
          const t0 = performance.now();
          const s = constrain(drag(shape, side, x, y), side);
          times.push(performance.now() - t0);
          return s;
        };
        let before = null;
        for (let step = 0; step <= 160; step++) {
          const s = at(start + 0.4 * Math.sin((step / 160) * 2 * Math.PI)); // far through the other side and back
          for (const xi of X) thinnest = Math.min(thinnest, thickness(s, xi) / (Math.sqrt(xi) * (1 - xi)));
          assert.ok(s.upper[0] > 0.0499 && s.lower[0] < -0.0499, 'rounded nose');
          if (before) for (const xi of X) steepest = Math.max(steepest, Math.abs(surfaceY(s, side, xi) - surfaceY(before, side, xi)));
          before = s;
        }
        assert.ok(maxDiff(flat(at(start)), flat(shape)) < 1e-12, 'returns');
      }
    }
  }
  times.sort((a, b) => a - b);
  const pointerStep = 0.4 * 2 * Math.PI / 160;
  t.diagnostic(`largest surface motion / pointer motion ${(steepest / pointerStep).toFixed(2)}, `
    + `smallest thickness ${thinnest.toFixed(4)} sqrt(x)(1 - x), `
    + `drag + constrain median ${times[times.length >> 1].toFixed(3)} ms, 99% ${times[Math.floor(times.length * 0.99)].toFixed(2)} ms`);
  assert.ok(thinnest > 0.05);
  assert.ok(steepest / pointerStep < 1.6);
});

test('a long drag built step by step on its own result stays valid too', () => {
  const next = random(11);
  let s = PRESETS[0].shape;
  for (let k = 0; k < 2000; k++) {
    const side = next() < 0.5 ? 'upper' : 'lower';
    const x = next();
    s = constrain(drag(s, side, x, surfaceY(s, side, x) + 0.1 * (next() - 0.5)), side);
    assert.ok(flat(s).every(Number.isFinite));
    for (const xi of X) assert.ok(thickness(s, xi) > 0, `crossed at step ${k}, x = ${xi}`);
  }
});

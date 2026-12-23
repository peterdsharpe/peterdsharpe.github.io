// The search for less drag keeps its promises: the same lift and moment, a section as thick, and an answer the network trusts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { PRESETS, surfaceY } from '../js/airfoil.js';
import { NeuralFoil } from '../js/neuralfoil.js';
import { reduceDrag } from '../js/optimize.js';

const weights = gunzipSync(readFileSync(new URL('../data/neuralfoil-large.bin.gz', import.meta.url)));
const nf = new NeuralFoil(weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength));
const thickest = (s) => Math.max(...Array.from({ length: 99 }, (_, i) => surfaceY(s, 'upper', (i + 1) / 100) - surfaceY(s, 'lower', (i + 1) / 100)));

for (const { name, shape } of PRESETS) {
  test(`${name} at 4 degrees, Re 1e6`, (t) => {
    let last;
    for (const step of reduceDrag(nf, shape, 4, 1e6)) last = step;
    const before = nf.analyze(shape, 4, 1e6), after = nf.analyze(last.shape, last.alpha, 1e6);
    t.diagnostic(`drag ${(100 * (after.CD / before.CD - 1)).toFixed(0)}%, ${last.calls} analyses`);
    assert.ok(after.CD < 0.95 * before.CD);
    assert.ok(Math.abs(after.CL - before.CL) < 0.01);
    assert.ok(Math.abs(after.CM - before.CM) < 0.015);
    assert.ok(after.confidence > 0.88);
    assert.ok(thickest(last.shape) > 0.9 * thickest(shape));
  });
}

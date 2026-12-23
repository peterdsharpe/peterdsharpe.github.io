// NeuralFoil in JavaScript against the released Python package, on 100 random cases.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { NeuralFoil, loadNeuralFoil } from '../js/neuralfoil.js';

const here = new URL('.', import.meta.url);
const weights = readFileSync(new URL('../data/neuralfoil-large.bin.gz', here));
const bufferOf = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const doubles = (name) => new Float64Array(bufferOf(readFileSync(new URL(`fixtures/${name}`, here))));

const inputs = doubles('nf-inputs.f64');
const N_IN = 23;
const N_OUT = 198;
const nCases = inputs.length / N_IN;
const caseOf = (k) => {
  const v = inputs.subarray(k * N_IN, (k + 1) * N_IN);
  return {
    shape: { upper: v.slice(0, 8), lower: v.slice(8, 16), le: v[16], te: v[17] },
    alpha: v[18],
    Re: v[19],
    opts: { nCrit: v[20], xtrUpper: v[21], xtrLower: v[22] },
  };
};

for (const size of ['large']) {
  test(`${size}: analyze and polar match Python on ${nCases} cases`, (t) => {
    const nf = new NeuralFoil(bufferOf(gunzipSync(weights)));
    const reference = doubles(`nf-${size}.f64`);
    const worst = {};
    const see = (key, error) => {
      worst[key] = Math.max(worst[key] ?? 0, Number.isNaN(error) ? Infinity : error);
    };
    for (let k = 0; k < nCases; k++) {
      const { shape, alpha, Re, opts } = caseOf(k);
      const ref = reference.subarray(k * N_OUT, (k + 1) * N_OUT);
      const got = nf.analyze(shape, alpha, Re, opts);
      see('confidence', Math.abs(got.confidence - ref[0]));
      see('CL', Math.abs(got.CL - ref[1]));
      see('CD rel', Math.abs(got.CD / ref[2] - 1));
      see('CM', Math.abs(got.CM - ref[3]));
      see('xtr', Math.max(Math.abs(got.xtrUpper - ref[4]), Math.abs(got.xtrLower - ref[5])));
      for (const [side, at] of [[got.upper, 6], [got.lower, 102]]) {
        for (let i = 0; i < 32; i++) {
          see('H rel', Math.abs(side.H[i] / ref[at + 32 + i] - 1));
          see('ue', Math.abs(side.ue[i] - ref[at + 64 + i]));
          // theta divides by |ue|, which passes through zero, so compare the momentum defect that it stands for.
          see('ue theta', Math.abs(side.theta[i] * Math.abs(side.ue[i]) - ref[at + i] * Math.abs(ref[at + 64 + i])));
        }
      }
      const p = nf.polar(shape, [alpha - 3, alpha, alpha + 1], Re, opts);
      see('polar vs analyze', Math.abs(p.CL[1] - got.CL) + Math.abs(p.CD[1] - got.CD) + Math.abs(p.CM[1] - got.CM)
        + Math.abs(p.confidence[1] - got.confidence) + Math.abs(p.xtrUpper[1] - got.xtrUpper) + Math.abs(p.xtrLower[1] - got.xtrLower));
    }
    t.diagnostic(`${size} max errors: ${Object.entries(worst).map(([k, v]) => `${k} ${v.toExponential(1)}`).join(', ')}`);
    for (const [key, value] of Object.entries(worst)) assert.ok(value < 1e-9, `${key}: ${value}`);
  });
}

test('loadNeuralFoil unpacks gzip only when the bytes are gzipped', async () => {
  for (const body of [weights, gunzipSync(weights)]) {
    const nf = await loadNeuralFoil(`data:application/octet-stream;base64,${body.toString('base64')}`);
    const { shape, alpha, Re, opts } = caseOf(0);
    assert.ok(Number.isFinite(nf.analyze(shape, alpha, Re, opts).CL));
    assert.equal(nf.size, 'large');
  }
});

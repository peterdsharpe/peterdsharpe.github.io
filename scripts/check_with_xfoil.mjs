#!/usr/bin/env node
// Is the airfoil section's drag saving real, or does the search only fool the network? This asks XFOIL (it must be on the PATH):
// for every preset at three Reynolds numbers, the drag before and after the search, at the same lift, from both.
// The page quotes the two medians that this prints. Takes about a minute.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { PRESETS, coords } from '../js/airfoil.js';
import { NeuralFoil } from '../js/neuralfoil.js';
import { reduceDrag } from '../js/optimize.js';

const weights = gunzipSync(readFileSync(new URL('../data/neuralfoil-large.bin.gz', import.meta.url)));
const nf = new NeuralFoil(weights.buffer.slice(weights.byteOffset, weights.byteOffset + weights.byteLength));
const dir = mkdtempSync(join(tmpdir(), 'xfoil-'));

/** XFOIL's drag at lift CL, approached from below; null where it does not converge. */
function xfoilDrag(shape, Re, CL) {
  const xy = coords(shape, 80), rows = Array.from({ length: xy.length / 2 }, (_, i) => `${xy[2 * i].toFixed(6)} ${xy[2 * i + 1].toFixed(6)}`);
  writeFileSync(join(dir, 'a.dat'), `section\n${rows.join('\n')}\n`);
  rmSync(join(dir, 'polar.txt'), { force: true });
  const targets = [CL - 0.3, CL - 0.15, CL].map((v) => `CL ${Math.max(v, 0).toFixed(4)}`).join('\n');
  spawnSync('xfoil', { cwd: dir, timeout: 40_000, input: `PLOP\nG F\n\nLOAD a.dat\n\nPPAR\nN 200\n\n\nOPER\nVISC ${Re}\nITER 200\nPACC\npolar.txt\n\n${targets}\n\nQUIT\n` });
  let text = '';
  try { text = readFileSync(join(dir, 'polar.txt'), 'utf8'); } catch {}
  const row = text.split('\n').map((l) => l.trim().split(/\s+/).map(Number)).find((r) => r.length >= 7 && Math.abs(r[1] - CL) < 0.005);
  return row ? row[2] : null;
}

const change = (a, b) => 100 * (b / a - 1), signed = (v) => `${v > 0 ? '+' : ''}${v.toFixed(0)}%`;
const median = (v) => { const s = [...v].sort((a, b) => a - b), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const pairs = [];
for (const Re of [5e5, 1e6, 6e6]) for (const { name, shape } of PRESETS) {
  let last;
  for (const step of reduceDrag(nf, shape, 4, Re)) last = step;
  const before = nf.analyze(shape, 4, Re), after = nf.analyze(last.shape, last.alpha, Re);
  const x0 = xfoilDrag(shape, Re, before.CL), x1 = xfoilDrag(last.shape, Re, before.CL), network = change(before.CD, after.CD);
  if (x0 && x1) pairs.push([network, change(x0, x1)]);
  console.log(`${name.padEnd(12)} Re ${Re.toExponential(0)}  CL ${before.CL.toFixed(2)}  network ${signed(network)}  XFOIL ${x0 && x1 ? signed(change(x0, x1)) : 'did not converge'}`);
}
rmSync(dir, { recursive: true });
console.log(`${pairs.length} cases: network median ${signed(median(pairs.map((p) => p[0])))}, XFOIL median ${signed(median(pairs.map((p) => p[1])))}, XFOIL range ${signed(Math.min(...pairs.map((p) => p[1])))} to ${signed(Math.max(...pairs.map((p) => p[1])))}`);

// Airfoil design with NeuralFoil in the loop: less drag at the same lift and pitching moment.
// The unknowns are the 17 Kulfan weights. Gradients are finite differences, because an analysis costs only 0.1 ms, and the
// search direction is BFGS's, so the cost falls at every step.
import { constrain, surfaceY } from './airfoil.js';

const N = 17;
const SPREAD = 1.5; // drag is averaged over the design angle and this many degrees either side, so it cannot win at one angle only
const STEP = 1e-4; // finite-difference step in the weights
const STATIONS = [[0.1, 0.85], [0.3, 1], [0.5, 0.9], [0.7, 0.8], [0.9, 0.8]]; // [x, share of the thickness that must stay]

const pack = (s) => Float64Array.from([...s.upper, ...s.lower, s.le]);
const unpack = (v, te) => ({ upper: v.slice(0, 8), lower: v.slice(8, 16), le: v[16], te });
const thickness = (s, x) => surfaceY(s, 'upper', x) - surfaceY(s, 'lower', x);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);

/** Yields {shape, alpha, calls} after every step, until the cost stops falling; returns the final {calls}. */
export function* reduceDrag(nf, start, alpha0, Re, maxSteps = 90) {
  let calls = 0;
  const run = (shape, alpha) => { calls += 3; return nf.polar(shape, [alpha - SPREAD, alpha, alpha + SPREAD], Re); };
  const p0 = run(start, alpha0), CL0 = p0.CL[1], CM0 = p0.CM[1];
  const t0 = STATIONS.map(([x]) => thickness(start, x));
  const wiggle = (s) => ['upper', 'lower'].reduce((sum, side) => { const w = s[side]; for (let i = 1; i < 7; i++) sum += (w[i - 1] - 2 * w[i] + w[i + 1]) ** 2; return sum; }, 0);
  const wiggle0 = wiggle(start) + 0.05;

  const evaluate = (v, guess) => {
    const shape = unpack(v, start.te);
    const q = run(shape, guess); // the angle that keeps the lift
    const alpha = guess - Math.min(Math.max((q.CL[1] - CL0) / Math.max((q.CL[2] - q.CL[0]) / (2 * SPREAD), 0.04), -1), 1);
    const p = run(shape, alpha);
    let f = 60 * (p.CL[1] - CL0) ** 2 + 800 * Math.max(0, Math.abs(p.CM[1] - CM0) - 0.004) ** 2 + 0.6 * Math.max(0, wiggle(shape) / wiggle0 - 1);
    for (let k = 0; k < 3; k++) f += (k === 1 ? 0.5 : 0.25) * Math.log(p.CD[k]) + 20 * Math.max(0, 0.92 - p.confidence[k]) ** 2;
    STATIONS.forEach(([x, share], i) => { f += 150 * Math.max(0, share - thickness(shape, x) / t0[i]) ** 2; });
    return { f, alpha, guess };
  };

  let x = pack(start), now = evaluate(x, alpha0), H = null, g = null, idle = 0;
  const gradient = () => {
    now = evaluate(x, now.alpha); // from the same guess as its neighbours below, or the difference would show the guess
    return Float64Array.from({ length: N }, (_, i) => { const y = x.slice(); y[i] += STEP; return (evaluate(y, now.guess).f - now.f) / STEP; });
  };
  for (let k = 0; k < maxSteps; k++) {
    g ??= gradient();
    H ??= Array.from({ length: N }, (_, i) => Float64Array.from({ length: N }, (_, j) => (i === j ? 0.004 : 0)));
    let d = H.map((row) => -dot(row, g));
    if (dot(d, g) >= 0) { H = null; d = Array.from(g, (v) => -0.004 * v); }
    const longest = Math.max(...d.map(Math.abs));
    let s = Math.min(1, 0.03 / longest), next = null, y = null; // no weight moves more than 0.03 at once
    for (let j = 0; j < 9; j++, s *= 0.45) {
      y = pack(constrain(unpack(x.map((v, i) => v + s * d[i]), start.te)));
      next = evaluate(y, now.alpha);
      if (next.f < now.f + 1e-4 * s * dot(d, g)) break;
      next = null;
    }
    if (!next) { if (!H || ++idle > 1) break; H = null; continue; }
    const fall = now.f - next.f, dx = y.map((v, i) => v - x[i]), old = g;
    x = y; now = next;
    yield { shape: unpack(x, start.te), alpha: now.alpha, calls };
    idle = fall < 2e-4 ? idle + 1 : 0;
    if (idle > 5) break;
    g = gradient();
    const dg = g.map((v, i) => v - old[i]), sy = dot(dx, dg);
    if (H && sy > 1e-10) {
      const Hy = H.map((row) => dot(row, dg)), yHy = dot(dg, Hy);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) H[i][j] += ((1 + yHy / sy) * dx[i] * dx[j] - dx[i] * Hy[j] - Hy[i] * dx[j]) / sy;
    }
  }
  return { calls };
}

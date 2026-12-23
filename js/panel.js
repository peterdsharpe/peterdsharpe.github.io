// Hess-Smith panel method in chord units with unit freestream speed, coupled one way to NeuralFoil's boundary layer.
//
// Panels run between consecutive points in Selig order: upper trailing edge, leading edge, lower trailing edge, that is
// counterclockwise, with the body on the left. Panel j has unit tangent t = (tx, ty) and outward normal n = (ty, -tx).
//
// The kernel, which a shader can repeat term by term. For the point p, with r1 = p - (start of j) and r2 = p - (end of j):
//   L = ln(|r1|^2 / |r2|^2) / (4 pi),   B = atan2(r1.x r2.y - r1.y r2.x, r1.x r2.x + r1.y r2.y) / (2 pi)
//   source of unit strength (volume per length, positive = blowing):       S = (L tx - B ty, L ty + B tx)
//   vortex of unit strength (circulation per length, positive = clockwise): (S.y, -S.x)
//   velocity(p) = (cos alpha, sin alpha) + sum_j [sigma_j S_j + vortex_j (S_j.y, -S_j.x)] + sum_wake sigma_k S_k
// B jumps across a panel, from -1/2 on its right (outside the body) to +1/2 on its left. The field inside the body has no
// meaning.
//
// Every body panel has its own sigma. The vortex strengths have one unknown, gamma: vortex_j = gamma w_j, and positive gamma
// gives positive lift. The fixed weight w_j is 1 except within TAPER of arc length from the trailing edge, where it falls to 0.
// With w = 1 everywhere, thin or cusped tails would carry a finite load right up to the trailing edge, against the Kutta
// condition, and large opposed sources above and below would have to cancel it: at 120 panels DAE-11 then loses 10% of its lift.
//
// What the boundary layer adds (as in XFOIL's viscous-inviscid coupling, but one way: the layer does not respond):
// - Displacement: the wall blows with v = d(ue delta*)/ds, delta* = H theta, which moves the outer streamlines away from the
//   wall as the real layer does. Between NeuralFoil's 32 stations per side, ue delta* is a monotone cubic in arc length.
//   It is signed (the lower side negative), so it runs smoothly through the stagnation point.
// - Wake: a line of sources leaves the trailing edge along the local flow. Its mass defect falls from the trailing-edge
//   value to the far-wake value CD / 2 over one chord. NeuralFoil says nothing about the wake; the fourth-power decay is
//   an assumption that resembles XFOIL's wakes.
// - Separation: the blowing speed saturates at V_BLOW_MAX, so a stalled section gives a wide, smooth displaced flow. That is a
//   picture of the outer flow past the separated region, not a simulation of the recirculation inside it.

import { coords } from './airfoil.js';

const N_WAKE = 12;
const TAPER = 0.2;
const WAKE_LENGTH = 1;
const WAKE_FIRST = 0.015; // length of the first wake segment
const V_BLOW_MAX = 0.8;
const H_ATTACHED = 4; // turbulent layers separate at H of about 3 to 4
const RAD = Math.PI / 180;
const INV_2PI = 1 / (2 * Math.PI);

export class PanelMethod {
  constructor(nPanels = 120) {
    if (nPanels % 2) throw new Error('PanelMethod needs an even number of panels');
    const n = (this.nPanels = nPanels);
    const m = n + 1;
    for (const name of ['_tx', '_ty', '_length', '_xm', '_ym', '_weight', '_vortexN', '_vortexT', '_blow', '_wakeT', '_log']) {
      this[name] = new Float64Array(m);
    }
    this._sourceN = new Float64Array(n * n); // velocity at panel i along its normal due to a unit source on panel j
    this._sourceT = new Float64Array(n * n);
    this._lu = new Float64Array(m * m);
    this._pivot = new Int32Array(m);
    this._unit = [0, 1, 2].map(() => new Float64Array(m)); // solutions: freestream along x, along y, and the viscous part
    this._knotS = new Float64Array(64);
    this._knotQ = new Float64Array(64);
    this._knotSlope = new Float64Array(64);
    this._nodeS = new Float64Array(m);
    this._wakePoints = new Float64Array(2 * (N_WAKE + 1));
    this._wakeSigma = new Float64Array(N_WAKE);
    // Segment lengths grow geometrically and add up to WAKE_LENGTH.
    let ratio = 1.2;
    for (let i = 0; i < 60; i++) ratio = (1 + (WAKE_LENGTH / WAKE_FIRST) * (ratio - 1)) ** (1 / N_WAKE);
    this._wakeS = Float64Array.from({ length: N_WAKE + 1 }, (_, k) => (WAKE_FIRST * (ratio ** k - 1)) / (ratio - 1));
    this._velocity = new Float64Array(2);
  }

  setShape(shape) {
    this.setPoints(coords(shape, this.nPanels / 2 + 1));
  }

  // Panels between any nPanels + 1 points, flat [x0, y0, ...] in Selig order with the leading edge at the middle one.
  setPoints(points) {
    const n = this.nPanels;
    const m = n + 1;
    const { _tx: tx, _ty: ty, _length: length, _xm: xm, _ym: ym, _sourceN: N, _sourceT: T, _log: log, _weight: weight } = this;
    if (points.length !== 2 * m) throw new Error(`expected ${m} points`);
    this.points = Float64Array.from(points);
    this._nodeS[0] = 0;
    for (let j = 0; j < n; j++) {
      const dx = points[2 * j + 2] - points[2 * j];
      const dy = points[2 * j + 3] - points[2 * j + 1];
      length[j] = Math.hypot(dx, dy);
      tx[j] = dx / length[j];
      ty[j] = dy / length[j];
      xm[j] = points[2 * j] + dx / 2;
      ym[j] = points[2 * j + 1] + dy / 2;
      this._nodeS[j + 1] = this._nodeS[j] + length[j];
    }

    for (let j = 0; j < n; j++) {
      const middle = this._nodeS[j] + length[j] / 2;
      const d = Math.min(1, middle / TAPER, (this._nodeS[n] - middle) / TAPER);
      weight[j] = d * (2 - d);
    }

    const lu = this._lu;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < m; j++) log[j] = Math.log((xm[i] - points[2 * j]) ** 2 + (ym[i] - points[2 * j + 1]) ** 2);
      let sumN = 0;
      let sumT = 0;
      for (let j = 0; j < n; j++) {
        let normal = 0.5; // a panel's own outer face
        let tangential = 0;
        if (i !== j) {
          const ax = xm[i] - points[2 * j];
          const ay = ym[i] - points[2 * j + 1];
          const bx = xm[i] - points[2 * j + 2];
          const by = ym[i] - points[2 * j + 3];
          const L = (log[j] - log[j + 1]) * (INV_2PI / 2);
          const B = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * INV_2PI;
          const u = L * tx[j] - B * ty[j];
          const v = L * ty[j] + B * tx[j];
          normal = u * ty[i] - v * tx[i];
          tangential = u * tx[i] + v * ty[i];
        }
        N[i * n + j] = lu[i * m + j] = normal;
        T[i * n + j] = tangential;
        sumN += weight[j] * normal;
        sumT += weight[j] * tangential;
      }
      // Turning the source velocity by -90 degrees swaps the roles of the two components.
      this._vortexN[i] = lu[i * m + n] = sumT;
      this._vortexT[i] = -sumN;
    }
    // Kutta condition: equal speeds off both sides of the trailing edge. The tangents there are opposed, hence the plus.
    const last = n - 1;
    for (let j = 0; j < n; j++) lu[n * m + j] = T[j] + T[last * n + j];
    lu[n * m + n] = this._vortexT[0] + this._vortexT[last];

    factor(lu, this._pivot, m);
    const [alongX, alongY] = this._unit;
    for (let i = 0; i < n; i++) {
      alongX[i] = -ty[i];
      alongY[i] = tx[i];
    }
    alongX[n] = -tx[0] - tx[last];
    alongY[n] = -ty[0] - ty[last];
    substitute(lu, this._pivot, m, alongX);
    substitute(lu, this._pivot, m, alongY);
    this._placeStations();
  }

  // bl: a result of NeuralFoil.analyze() at the same shape and angle, or null for inviscid flow.
  solve(alphaDeg, bl) {
    const n = this.nPanels;
    const [alongX, alongY, viscous] = this._unit;
    const { _tx: tx, _ty: ty, _blow: blow, _wakeT: wakeT, _wakePoints: wakePoints, _wakeSigma: wakeSigma } = this;
    const cos = (this._cos = Math.cos(alphaDeg * RAD));
    const sin = (this._sin = Math.sin(alphaDeg * RAD));
    const sigma = (this._sigma = new Float64Array(n));
    const vortex = (this._vortex = new Float64Array(n));
    const combine = (scale) => {
      for (let i = 0; i < n; i++) sigma[i] = cos * alongX[i] + sin * alongY[i] + scale * viscous[i];
      this._gamma = cos * alongX[n] + sin * alongY[n] + scale * viscous[n];
      for (let i = 0; i < n; i++) vortex[i] = this._gamma * this._weight[i];
    };

    wakeT.fill(0);
    wakeSigma.fill(0);
    if (bl) {
      const mass = this._setBlowing(bl);
      viscous.set(blow);
      viscous[n] = 0;
      substitute(this._lu, this._pivot, n + 1, viscous);
      combine(1);
      this._traceWake();
      for (let k = 0; k < N_WAKE; k++) {
        wakeSigma[k] = (this._defect(k + 1, mass, bl.CD) - this._defect(k, mass, bl.CD)) / (this._wakeS[k + 1] - this._wakeS[k]);
      }
      const V = this._velocity;
      for (let i = 0; i < n; i++) {
        V[0] = V[1] = 0;
        addPanels(V, this._xm[i], this._ym[i], wakePoints, N_WAKE, wakeSigma, null);
        wakeT[i] = V[0] * tx[i] + V[1] * ty[i];
        viscous[i] = blow[i] - (V[0] * ty[i] - V[1] * tx[i]);
      }
      viscous[n] = -wakeT[0] - wakeT[n - 1];
      substitute(this._lu, this._pivot, n + 1, viscous);
      combine(1);
    } else {
      combine(0);
      this._traceWake(); // carries no sources, but a segment of zero length would make the kernel divide by zero
    }

    // Speed along each panel's tangent, so negative on the upper side where the flow runs against the panel order.
    const Vt = new Float64Array(n);
    const Cp = new Float64Array(n);
    let fx = 0;
    let fy = 0;
    let CM = 0;
    for (let i = 0; i < n; i++) {
      let v = cos * tx[i] + sin * ty[i] + this._gamma * this._vortexT[i] + wakeT[i];
      for (let j = 0, at = i * n; j < n; j++) v += this._sourceT[at + j] * sigma[j];
      Vt[i] = v;
      Cp[i] = 1 - v * v;
      const dfx = -Cp[i] * ty[i] * this._length[i];
      const dfy = Cp[i] * tx[i] * this._length[i];
      fx += dfx;
      fy += dfy;
      CM += this._ym[i] * dfx - (this._xm[i] - 0.25) * dfy; // about the quarter chord, nose up positive
    }
    return {
      points: this.points, // nPanels + 1 panel ends, flat [x0, y0, ...]
      sigma,
      vortex,
      wakePoints: wakePoints.slice(), // N_WAKE + 1 ends of the wake segments, flat
      wakeSigma: wakeSigma.slice(), // all zero without bl
      Vt,
      Cp,
      CL: fy * cos - fx * sin,
      CM,
    };
  }

  // Velocity of the last solve at any point, as [u, v].
  velocity(x, y) {
    const V = [this._cos, this._sin];
    addPanels(V, x, y, this.points, this.nPanels, this._sigma, this._vortex);
    addPanels(V, x, y, this._wakePoints, N_WAKE, this._wakeSigma, null);
    return V;
  }

  // Arc length of the 64 boundary-layer stations, x = 1/64, 3/64, ... per side, counted along the panel order.
  _placeStations() {
    const n = this.nPanels;
    const { points, _nodeS: nodeS, _knotS: knotS } = this;
    for (let k = 0, j = 0; k < 64; k++) {
      const x = k < 32 ? (63 - 2 * k) / 64 : (2 * k - 63) / 64;
      if (k === 32) j = n / 2;
      while (j < n - 1 && (k < 32 ? points[2 * j + 2] > x : points[2 * j + 2] < x)) j++;
      const f = (x - points[2 * j]) / (points[2 * j + 2] - points[2 * j]);
      knotS[k] = nodeS[j] + f * (nodeS[j + 1] - nodeS[j]);
    }
  }

  // Sets the wall's blowing speed on every panel; returns the total volume flow, the mass defect at the trailing edge.
  _setBlowing({ upper, lower }) {
    const { _knotS: s, _knotQ: q, _knotSlope: slope, _nodeS: nodeS, _blow: blow } = this;
    // The flow leaves the stagnation point against the panel order above and along it below, so with NeuralFoil's signs
    // (ue > 0 above, < 0 below) minus ue delta* is a volume flow along the panel order.
    for (let k = 0; k < 32; k++) {
      q[k] = -upper.ue[31 - k] * upper.H[31 - k] * upper.theta[31 - k];
      q[32 + k] = -lower.ue[k] * lower.H[k] * lower.theta[k];
    }
    // Fritsch-Butland slopes: monotone between knots, so the interpolant cannot overshoot.
    for (let k = 1; k < 63; k++) {
      const h0 = s[k] - s[k - 1];
      const h1 = s[k + 1] - s[k];
      const d0 = (q[k] - q[k - 1]) / h0;
      const d1 = (q[k + 1] - q[k]) / h1;
      slope[k] = d0 * d1 <= 0 ? 0 : (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
    }
    slope[0] = trailingSlope((q[1] - q[0]) / (s[1] - s[0]), (q[2] - q[1]) / (s[2] - s[1]), upper.H[31]);
    slope[63] = trailingSlope((q[63] - q[62]) / (s[63] - s[62]), (q[62] - q[61]) / (s[62] - s[61]), lower.H[31]);
    let total = 0;
    let before = 0;
    for (let j = 0, k = 0; j <= this.nPanels; j++) {
      const at = nodeS[j];
      while (k < 62 && s[k + 1] < at) k++;
      let value;
      if (at <= s[0]) value = q[0] + (at - s[0]) * slope[0];
      else if (at >= s[63]) value = q[63] + (at - s[63]) * slope[63];
      else {
        const h = s[k + 1] - s[k];
        const f = (at - s[k]) / h;
        const g = 1 - f;
        value = g * g * ((1 + 2 * f) * q[k] + f * h * slope[k]) + f * f * ((3 - 2 * f) * q[k + 1] - g * h * slope[k + 1]);
      }
      if (j > 0) {
        const v = (value - before) / this._length[j - 1];
        blow[j - 1] = V_BLOW_MAX * Math.tanh(v / V_BLOW_MAX);
        total += blow[j - 1] * this._length[j - 1];
      }
      before = value;
    }
    return total;
  }

  _defect(k, mass, CD) {
    return CD / 2 + (mass - CD / 2) * (1 - this._wakeS[k] / WAKE_LENGTH) ** 4;
  }

  // The wake leaves along the bisector of the trailing edge and then follows the velocity of the current solution.
  _traceWake() {
    const n = this.nPanels;
    const { _tx: tx, _ty: ty, points, _wakePoints: wake, _wakeS: s, _velocity: V } = this;
    wake[0] = (points[0] + points[2 * n]) / 2;
    wake[1] = (points[1] + points[2 * n + 1]) / 2;
    V[0] = tx[n - 1] - tx[0];
    V[1] = ty[n - 1] - ty[0];
    for (let k = 0; k < N_WAKE; k++) {
      const step = (s[k + 1] - s[k]) / Math.hypot(V[0], V[1]);
      const x = (wake[2 * k + 2] = wake[2 * k] + step * V[0]);
      const y = (wake[2 * k + 3] = wake[2 * k + 1] + step * V[1]);
      V[0] = this._cos;
      V[1] = this._sin;
      addPanels(V, x, y, points, n, this._sigma, this._vortex);
    }
  }
}

// Slope of ue delta* beyond the last station (x = 63/64), from the last two differences. The layer thickens ever faster into the
// trailing edge, and lift is sensitive to that through the Kutta condition; growing the slope by twice its last change comes
// closest to XFOIL there. The limits keep it between one and three times the last difference. A separated layer (large H) leaves
// the trailing edge as a free shear layer instead, so there the slope fades out, and with it the noise in the last difference.
function trailingSlope(last, previous, H) {
  if (last === 0) return 0;
  const attached = 1 / (1 + (Math.max(H - H_ATTACHED, 0) / 1.5) ** 2);
  return attached * last * (1 + Math.min(Math.max(2 * (1 - previous / last), 0), 2));
}

// Adds to V the velocity at (x, y) of n panels between consecutive points; see the kernel at the top.
function addPanels(V, x, y, points, n, sigma, vortex) {
  let ax = x - points[0];
  let ay = y - points[1];
  let logA = Math.log(ax * ax + ay * ay);
  let u = 0;
  let v = 0;
  for (let j = 0; j < n; j++) {
    const bx = x - points[2 * j + 2];
    const by = y - points[2 * j + 3];
    const logB = Math.log(bx * bx + by * by);
    const dx = ax - bx;
    const dy = ay - by;
    const inverse = 1 / Math.sqrt(dx * dx + dy * dy);
    const L = (logA - logB) * (INV_2PI / 2) * inverse;
    const B = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * INV_2PI * inverse;
    const su = L * dx - B * dy;
    const sv = L * dy + B * dx;
    const gamma = vortex ? vortex[j] : 0;
    u += sigma[j] * su + gamma * sv;
    v += sigma[j] * sv - gamma * su;
    ax = bx;
    ay = by;
    logA = logB;
  }
  V[0] += u;
  V[1] += v;
}

// LU factors with partial pivoting, in place, rows physically swapped.
function factor(a, pivot, m) {
  for (let k = 0; k < m; k++) {
    let p = k;
    for (let i = k + 1; i < m; i++) if (Math.abs(a[i * m + k]) > Math.abs(a[p * m + k])) p = i;
    pivot[k] = p;
    if (p !== k) {
      for (let j = 0; j < m; j++) {
        const swap = a[k * m + j];
        a[k * m + j] = a[p * m + j];
        a[p * m + j] = swap;
      }
    }
    const inverse = 1 / a[k * m + k];
    for (let i = k + 1; i < m; i++) {
      const f = (a[i * m + k] *= inverse);
      const to = i * m;
      const from = k * m;
      for (let j = k + 1; j < m; j++) a[to + j] -= f * a[from + j];
    }
  }
}

// Replaces b by the solution of A x = b.
function substitute(lu, pivot, m, b) {
  for (let k = 0; k < m; k++) {
    const p = pivot[k];
    const swap = b[k];
    b[k] = b[p];
    b[p] = swap;
  }
  for (let i = 1; i < m; i++) {
    let sum = b[i];
    for (let j = 0, at = i * m; j < i; j++) sum -= lu[at + j] * b[j];
    b[i] = sum;
  }
  for (let i = m - 1; i >= 0; i--) {
    let sum = b[i];
    for (let j = i + 1, at = i * m; j < m; j++) sum -= lu[at + j] * b[j];
    b[i] = sum / lu[i * m + i];
  }
}

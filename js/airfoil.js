// Airfoil shapes as Kulfan (CST) weights, the same parameterization as AeroSandbox's KulfanAirfoil:
//   y(x) = sqrt(x) (1 - x) sum_i w_i B_i(x)  +  le x (1 - x)^8.5  +-  te x / 2,    B_i = Bernstein polynomials of degree 7,
// with one set of 8 weights per side. A shape is {upper: Float64Array(8), lower: Float64Array(8), le, te}.
// Functions never change their arguments.
//
// Dragging: keep the shape from the moment the pointer went down, and for every pointer position compute
//   constrain(drag(grabbed, side, xGrab, pointerY), side)
// from it. The result then depends only on where the pointer is, so moving back restores the airfoil exactly.

const N = 8;
const BINOMIAL = [1, 7, 21, 35, 35, 21, 7, 1];

const bernstein = (i, x) => BINOMIAL[i] * x ** i * (1 - x) ** (N - 1 - i);
const classFunction = (x) => Math.sqrt(x) * (1 - x);
const copy = (s) => ({ upper: Float64Array.from(s.upper), lower: Float64Array.from(s.lower), le: s.le, te: s.te });

export function surfaceY(shape, side, x) {
  const w = shape[side];
  let sum = 0;
  for (let i = 0; i < N; i++) sum += w[i] * bernstein(i, x);
  const te = side === 'upper' ? shape.te : -shape.te;
  return classFunction(x) * sum + shape.le * x * (1 - x) ** (N + 0.5) + (te * x) / 2;
}

// Flat [x0, y0, x1, y1, ...]: 2 nPerSide - 1 points, upper trailing edge to leading edge to lower trailing edge.
export function coords(shape, nPerSide) {
  const last = nPerSide - 1;
  const out = new Float64Array(2 * (2 * nPerSide - 1));
  for (let k = 0; k <= last; k++) {
    const x = k === last ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * k) / last);
    const u = 2 * (last - k);
    const l = 2 * (last + k);
    out[u] = out[l] = x;
    out[l + 1] = surfaceY(shape, 'lower', x);
    out[u + 1] = surfaceY(shape, 'upper', x);
  }
  return out;
}

// Least-squares shape for a flat Selig-ordered coordinate array of any position, size and angle.
export function fit(coordsXY) {
  const xy = normalize(coordsXY);
  const m = xy.length / 2;
  let leIndex = 0;
  for (let k = 1; k < m; k++) if (xy[2 * k] < xy[2 * leIndex]) leIndex = k;

  const system = (nUnknowns) => {
    const A = Array.from({ length: nUnknowns }, () => new Float64Array(m));
    const b = new Float64Array(m);
    for (let k = 0; k < m; k++) {
      const x = Math.max(xy[2 * k], 0);
      const isUpper = k <= leIndex;
      for (let i = 0; i < N; i++) A[isUpper ? N + i : i][k] = classFunction(x) * bernstein(i, x);
      A[2 * N][k] = x * Math.max(1 - x, 0) ** (N + 0.5);
      if (nUnknowns > 2 * N + 1) A[2 * N + 1][k] = isUpper ? x / 2 : -x / 2;
      b[k] = xy[2 * k + 1];
    }
    return leastSquares(A, b);
  };
  let v = system(2 * N + 2);
  if (v[2 * N + 1] < 0) v = system(2 * N + 1); // crossed trailing edge: fit again with zero thickness there
  return { upper: v.slice(N, 2 * N), lower: v.slice(0, N), le: v[2 * N], te: v[2 * N + 1] ?? 0 };
}

// As Airfoil.normalize(): the point farthest from the trailing edge goes to (0, 0), the trailing edge to (1, 0).
function normalize(xy) {
  const n = xy.length;
  const xt = (xy[0] + xy[n - 2]) / 2;
  const yt = (xy[1] + xy[n - 1]) / 2;
  let le = 0;
  let chord = 0;
  for (let k = 0; k < n; k += 2) {
    const d = Math.hypot(xy[k] - xt, xy[k + 1] - yt);
    if (d > chord) [chord, le] = [d, k];
  }
  const cos = (xt - xy[le]) / chord ** 2;
  const sin = (yt - xy[le + 1]) / chord ** 2;
  const out = new Float64Array(n);
  for (let k = 0; k < n; k += 2) {
    const dx = xy[k] - xy[le];
    const dy = xy[k + 1] - xy[le + 1];
    out[k] = cos * dx + sin * dy;
    out[k + 1] = cos * dy - sin * dx;
  }
  return out;
}

// Householder QR; A is an array of columns. Overwrites both.
function leastSquares(A, b) {
  const n = A.length;
  const m = b.length;
  const diagonal = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    const v = A[j];
    let norm = 0;
    for (let k = j; k < m; k++) norm += v[k] * v[k];
    norm = Math.sqrt(norm) * (v[j] > 0 ? -1 : 1);
    diagonal[j] = norm;
    v[j] -= norm;
    const scale = -1 / (norm * v[j]);
    for (let c = j + 1; c <= n; c++) {
      const column = c < n ? A[c] : b;
      let dot = 0;
      for (let k = j; k < m; k++) dot += v[k] * column[k];
      for (let k = j; k < m; k++) column[k] -= dot * scale * v[k];
    }
  }
  const x = new Float64Array(n);
  for (let j = n - 1; j >= 0; j--) {
    let sum = b[j];
    for (let c = j + 1; c < n; c++) sum -= A[c][j] * x[c];
    x[j] = sum / diagonal[j];
  }
  return x;
}

// The shape whose `side` passes through targetY at x. Of all weight changes that do so, this is the smallest one when
// weight i costs exp(+((p_i - x) / REACH)^2), where p_i = (i + 1/2) / 8.5 is where that weight moves the surface most.
// The result is a single smooth bump around x, always of one sign, so it cannot ripple.
const REACH = 0.22;
export function drag(shape, side, x, targetY) {
  const dy = targetY - surfaceY(shape, side, x);
  // At the ends no weight can move the surface, so there the bump is that of the nearest movable point.
  const xc = Math.min(Math.max(x, 0.01), 0.97);
  const change = new Float64Array(N);
  let atX = 0;
  for (let i = 0; i < N; i++) {
    const effect = classFunction(xc) * bernstein(i, xc);
    change[i] = effect * Math.exp(-((((i + 0.5) / (N + 0.5) - xc) / REACH) ** 2));
    atX += effect * change[i];
  }
  const out = copy(shape);
  for (let i = 0; i < N; i++) out[side][i] += (change[i] * dy) / atX;
  return out;
}

// The airfoils that constrain() allows. The weight limits are NeuralFoil's training mean +- 2.7 standard deviations, and
// the first weights (they set the nose radius, w^2 / 2 per side) also keep their sign. Thickness is
// sqrt(x) (1 - x) T(x), with T between the limits below; NACA 0012 has T near 0.3.
const UPPER_MIN = [0.05, -0.27, -0.29, -0.6, -0.51, -0.8, -0.35, -0.59];
const UPPER_MAX = [0.46, 0.67, 0.8, 0.95, 1.1, 1.08, 0.87, 0.9];
const LOWER_MIN = [-0.38, -0.56, -0.68, -0.85, -1.04, -0.92, -0.75, -0.7];
const LOWER_MAX = [-0.05, 0.34, 0.55, 0.77, 0.78, 0.99, 0.56, 0.82];
const T_MIN = 0.06;
const T_MAX = 0.9;
const LE_RANGE = [-0.85, 1.15];
const TE_RANGE = [0, 0.02];

const N_CHECK = 21; // stations, evenly spaced over 0 <= x <= 1, where T is held between its limits
const CHECK = Array.from({ length: N_CHECK }, (_, k) => Float64Array.from({ length: N }, (_, i) => bernstein(i, k / (N_CHECK - 1))));
const CHECK_NORM = CHECK.map((row) => row.reduce((sum, b) => sum + b * b, 0));

// The nearest valid airfoil. With `side` given only that side gives way, so that a dragged surface stops short of the
// other one instead of pushing it. This is the Euclidean projection onto a convex set, hence valid shapes come back
// unchanged, and the result never moves farther than the input did: no jumps, however wild the pointer.
export function constrain(shape, side) {
  const out = copy(shape);
  out.le = Math.min(Math.max(shape.le, LE_RANGE[0]), LE_RANGE[1]);
  out.te = Math.min(Math.max(shape.te, TE_RANGE[0]), TE_RANGE[1]);
  const { upper, lower } = out;
  const moveUpper = side !== 'lower' ? 1 : 0;
  const moveLower = side !== 'upper' ? 1 : 0;

  // Hildreth's method: sweep over the constraints, each with a multiplier >= 0 (lo and hi in one signed number).
  const mUpper = new Float64Array(N);
  const mLower = new Float64Array(N);
  const mCheck = new Float64Array(N_CHECK);
  for (let sweep = 0; sweep < 300; sweep++) {
    let moved = 0;
    for (let k = 0; k < N_CHECK; k++) {
      const row = CHECK[k];
      let T = 0;
      for (let i = 0; i < N; i++) T += row[i] * (upper[i] - lower[i]);
      const norm = CHECK_NORM[k] * (moveUpper + moveLower);
      const free = T - mCheck[k] * norm;
      const next = (Math.min(Math.max(free, T_MIN), T_MAX) - free) / norm;
      const step = next - mCheck[k];
      if (step === 0) continue;
      mCheck[k] = next;
      moved = Math.max(moved, Math.abs(step));
      for (let i = 0; i < N; i++) {
        upper[i] += moveUpper * step * row[i];
        lower[i] -= moveLower * step * row[i];
      }
    }
    if (moveUpper) moved = Math.max(moved, clampWeights(upper, mUpper, UPPER_MIN, UPPER_MAX));
    if (moveLower) moved = Math.max(moved, clampWeights(lower, mLower, LOWER_MIN, LOWER_MAX));
    if (moved < 1e-8) break;
  }
  return out;
}

function clampWeights(w, multiplier, min, max) {
  let moved = 0;
  for (let i = 0; i < N; i++) {
    const free = w[i] - multiplier[i];
    const next = Math.min(Math.max(free, min[i]), max[i]);
    moved = Math.max(moved, Math.abs(next - w[i]));
    w[i] = next;
    multiplier[i] = next - free;
  }
  return moved;
}

// Least-squares fits to the coordinates in AeroSandbox's airfoil database.
const preset = (id, name, upper, lower, le, te) => ({
  id, name, shape: { upper: Float64Array.from(upper), lower: Float64Array.from(lower), le, te },
});
export const PRESETS = [
  preset('naca0012', 'NACA 0012', [0.17288, 0.15156, 0.17376, 0.12768, 0.16482, 0.12638, 0.1459, 0.1392],
    [-0.17288, -0.15156, -0.17376, -0.12768, -0.16482, -0.12638, -0.1459, -0.1392], 0, 0.00255),
  preset('naca2412', 'NACA 2412', [0.17693, 0.18319, 0.22626, 0.1896, 0.2013, 0.20031, 0.20134, 0.20853],
    [-0.17007, -0.12076, -0.12045, -0.06585, -0.1285, -0.05225, -0.09087, -0.07038], 0.04894, 0.00255),
  preset('naca4412', 'NACA 4412', [0.18109, 0.21268, 0.28099, 0.24865, 0.24028, 0.27263, 0.25776, 0.27818],
    [-0.16965, -0.09364, -0.06346, -0.0068, -0.09024, 0.02082, -0.03575, -0.00224], 0.10647, 0.00257),
  preset('nlf416', 'NLF(1)-0416', [0.19414, 0.27565, 0.21517, 0.42787, 0.04688, 0.39309, 0.12897, 0.3533],
    [-0.15615, -0.20478, -0.14581, -0.02455, -0.3611, 0.01259, 0.01327, 0.17806], 0.18601, 0),
  preset('e387', 'Eppler E387', [0.06215, 0.02131, 0.36291, 0.10157, 0.32298, 0.09719, 0.21836, 0.13691],
    [-0.16551, -0.24317, 0.17283, -0.20351, 0.13988, -0.07118, 0.04349, 0.04107], 0.64155, 0),
  preset('s1223', 'Selig S1223', [0.24013, 0.08282, 0.69487, 0.07901, 0.35913, 0.54227, 0.0998, 0.86463],
    [-0.21119, -0.12843, 0.04468, 0.30758, -0.13588, 0.55799, 0.0251, 0.70834], 0.71444, 0.00121),
  preset('rae2822', 'RAE 2822', [0.12636, 0.12006, 0.18855, 0.10781, 0.25227, 0.15534, 0.20532, 0.20328],
    [-0.12865, -0.1595, -0.09284, -0.2749, -0.07987, -0.11403, -0.05479, 0.06279], 0.01957, 0.00006),
  preset('dae11', 'DAE-11', [0.17036, 0.15273, 0.51689, 0.09212, 0.66904, 0.14346, 0.2899, 0.16207],
    [-0.16311, -0.14399, 0.08896, -0.07061, 0.09742, 0.01466, 0.07888, 0.08075], 0.50351, 0.00011),
];

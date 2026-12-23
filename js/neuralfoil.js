// NeuralFoil 0.3.3 inference, equal to the Python package's get_aero_from_kulfan_parameters().
// Weights come from pack_weights.py, which documents the file layout.
//
// Every case is evaluated twice, as given and mirrored top to bottom, and the two answers are averaged, so that the
// result has exact up-down symmetry. Rows of the batch therefore come in pairs: 2k is as given, 2k + 1 is mirrored.

const N_IN = 25;
const N_BL = 32; // boundary-layer stations per side
const LN10 = Math.LN10;
const RAD = Math.PI / 180;

export class NeuralFoil {
  constructor(arrayBuffer) {
    const headerBytes = new DataView(arrayBuffer).getUint32(0, true);
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(arrayBuffer, 4, headerBytes)));
    this.size = header.size;
    this.version = header.version;

    let at = 4 + headerBytes;
    const doubles = (n) => {
      const out = new Float64Array(arrayBuffer, at, n);
      at += 8 * n;
      return out;
    };
    this._mean = doubles(N_IN);
    this._invCov = doubles(N_IN * N_IN);
    this.blX = doubles(N_BL);

    const read = (n) => {
      const out = header.dtype === 'f16' ? halfToDouble(new Uint16Array(arrayBuffer, at, n))
        : new Float32Array(arrayBuffer, at, n);
      at += (header.dtype === 'f16' ? 2 : 4) * n;
      return out;
    };
    this._layers = [];
    for (let l = 1; l < header.widths.length; l++) {
      const nIn = header.widths[l - 1];
      const nOut = header.widths[l];
      this._layers.push(packLayer(read(nIn * nOut), read(nOut), nIn, nOut));
    }
    this._maxWidth = Math.max(...this._layers.map((layer) => layer.nPadded));
    this._reserve(2);
  }

  // One operating point, with the boundary layer. Returns fresh arrays, so results can be kept.
  analyze(shape, alphaDeg, Re, opts = {}) {
    this._writeInputs(shape, [alphaDeg], Re, opts);
    const y = this._forward(2, 6 + 6 * N_BL);
    const w = this._layers.at(-1).nPadded;
    const s = new Float64Array(6);
    this._fuseScalars(y, 0, w, s, 1, 0);

    const upper = { theta: new Float64Array(N_BL), H: new Float64Array(N_BL), ue: new Float64Array(N_BL) };
    const lower = { theta: new Float64Array(N_BL), H: new Float64Array(N_BL), ue: new Float64Array(N_BL) };
    for (let side = 0; side < 2; side++) {
      const out = side === 0 ? upper : lower;
      const a = 6 + 3 * N_BL * side; // this side's rows in the evaluation as given
      const b = w + 6 + 3 * N_BL * (1 - side); // the other side's rows in the mirrored one
      for (let i = 0; i < N_BL; i++) {
        const ue = (y[a + 2 * N_BL + i] - y[b + 2 * N_BL + i]) / 2;
        const logRet = (y[a + i] + y[b + i]) / 2;
        out.ue[i] = ue;
        out.theta[i] = (Math.exp(LN10 * logRet) - 0.1) / (Math.abs(ue) * Re);
        out.H[i] = 2.6 * Math.exp((y[a + N_BL + i] + y[b + N_BL + i]) / 2);
      }
    }
    return { confidence: s[0], CL: s[1], CD: s[2], CM: s[3], xtrUpper: s[4], xtrLower: s[5], upper, lower };
  }

  // The six scalars at many angles of attack, as one batch without the boundary-layer outputs.
  polar(shape, alphasDeg, Re, opts = {}) {
    const n = alphasDeg.length;
    this._reserve(2 * n);
    this._writeInputs(shape, alphasDeg, Re, opts);
    const y = this._forward(2 * n, 6);
    const w = this._layers.at(-1).nPadded;
    const all = new Float64Array(6 * n);
    for (let k = 0; k < n; k++) this._fuseScalars(y, 2 * k * w, w, all, n, k);
    const [confidence, CL, CD, CM, xtrUpper, xtrLower] = [0, 1, 2, 3, 4, 5].map((i) => all.subarray(i * n, (i + 1) * n));
    return { alpha: Float64Array.from(alphasDeg), confidence, CL, CD, CM, xtrUpper, xtrLower };
  }

  _reserve(nRows) {
    if (this._x && this._x.length >= nRows * N_IN) return;
    this._x = new Float64Array(nRows * N_IN);
    this._bufferA = new Float64Array(nRows * this._maxWidth);
    this._bufferB = new Float64Array(nRows * this._maxWidth);
    this._distance = new Float64Array(nRows);
  }

  _writeInputs(shape, alphas, Re, { nCrit = 9, xtrUpper = 1, xtrLower = 1 }) {
    const x = this._x;
    for (let k = 0; k < alphas.length; k++) {
      const a = 2 * k * N_IN;
      const b = a + N_IN;
      const cos = Math.cos(alphas[k] * RAD);
      const sin2 = Math.sin(2 * alphas[k] * RAD);
      for (let i = 0; i < 8; i++) {
        x[a + i] = shape.upper[i];
        x[a + 8 + i] = shape.lower[i];
        x[b + i] = -shape.lower[i];
        x[b + 8 + i] = -shape.upper[i];
      }
      x[a + 16] = shape.le;
      x[b + 16] = -shape.le;
      x[a + 18] = sin2;
      x[b + 18] = -sin2;
      x[a + 23] = x[b + 24] = xtrUpper;
      x[a + 24] = x[b + 23] = xtrLower;
      x[a + 17] = x[b + 17] = shape.te * 50;
      x[a + 19] = x[b + 19] = cos;
      x[a + 20] = x[b + 20] = 1 - cos * cos;
      x[a + 21] = x[b + 21] = (Math.log(Re) - 12.5) / 3.5;
      x[a + 22] = x[b + 22] = (nCrit - 9) / 4.5;
      this._distance[2 * k] = squaredMahalanobis(x, a, this._mean, this._invCov);
      this._distance[2 * k + 1] = squaredMahalanobis(x, b, this._mean, this._invCov);
    }
  }

  _forward(nRows, nOutputs) {
    let input = this._x;
    let output = this._bufferA;
    const last = this._layers.length - 1;
    for (let l = 0; l <= last; l++) {
      const layer = this._layers[l];
      multiplyAdd(layer, input, output, nRows, l < last ? layer.nPadded : nOutputs);
      if (l < last) swish(output, nRows * layer.nPadded);
      input = output;
      output = input === this._bufferA ? this._bufferB : this._bufferA;
    }
    return input;
  }

  // Averages the pair of rows at y[a], y[a + w] and scales to physical values: out[i * stride + k], i = 0..5.
  _fuseScalars(y, a, w, out, stride, k) {
    const b = a + w;
    // Far from the training data the confidence must fall to zero; the training baked in this penalty.
    const penalty = (this._distance[2 * k] + this._distance[2 * k + 1]) / (2 * N_IN);
    out[k] = 1 / (1 + Math.exp(-(y[a] + y[b] - penalty) / 2));
    out[stride + k] = (y[a + 1] - y[b + 1]) / 4;
    out[2 * stride + k] = Math.exp(y[a + 2] + y[b + 2] - 4);
    out[3 * stride + k] = (y[a + 3] - y[b + 3]) / 40;
    out[4 * stride + k] = Math.min(1, Math.max(0, (y[a + 4] + y[b + 5]) / 2));
    out[5 * stride + k] = Math.min(1, Math.max(0, (y[a + 5] + y[b + 4]) / 2));
  }
}

export async function loadNeuralFoil(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`NeuralFoil weights: ${response.status} for ${url}`);
  let buffer = await response.arrayBuffer();
  const head = new Uint8Array(buffer, 0, 2);
  // A server that sends Content-Encoding: gzip has already had its reply unpacked by the browser.
  if (head[0] === 0x1f && head[1] === 0x8b) {
    const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
    buffer = await new Response(stream).arrayBuffer();
  }
  return new NeuralFoil(buffer);
}

// Regroups a layer into blocks of 4 output rows with their weights interleaved, so that multiplyAdd reads them in order.
function packLayer(weight, bias, nIn, nOut) {
  const nPadded = Math.ceil(nOut / 4) * 4;
  const packed = new Float64Array(nPadded * nIn);
  const packedBias = new Float64Array(nPadded);
  packedBias.set(bias);
  for (let i = 0; i < nOut; i++) {
    const block = (i >> 2) * 4 * nIn;
    for (let j = 0; j < nIn; j++) packed[block + 4 * j + (i & 3)] = weight[i * nIn + j];
  }
  return { weight: packed, bias: packedBias, nIn, nPadded };
}

// y = W x + b for an even number of batch rows. Eight sums at once (2 batch rows by 4 outputs) keep the adders busy
// and use each loaded weight twice. Batches go in tiles of 16 rows, which with one block of weights fit the L1 cache.
const TILE = 16;
function multiplyAdd(layer, x, y, nRows, nOutputs) {
  for (let r = 0; r < nRows; r += TILE) multiplyAddTile(layer, x, y, r, Math.min(r + TILE, nRows), nOutputs);
}

function multiplyAddTile({ weight, bias, nIn, nPadded }, x, y, rowStart, rowEnd, nOutputs) {
  for (let i = 0; i < nOutputs; i += 4) {
    for (let r = rowStart; r < rowEnd; r += 2) {
      let a0 = bias[i], a1 = bias[i + 1], a2 = bias[i + 2], a3 = bias[i + 3];
      let b0 = a0, b1 = a1, b2 = a2, b3 = a3;
      const start = r * nIn;
      const end = start + nIn;
      let p = i * nIn;
      for (let j = start; j < end; j++, p += 4) {
        const u = x[j], v = x[j + nIn];
        const w0 = weight[p], w1 = weight[p + 1], w2 = weight[p + 2], w3 = weight[p + 3];
        a0 += w0 * u;
        b0 += w0 * v;
        a1 += w1 * u;
        b1 += w1 * v;
        a2 += w2 * u;
        b2 += w2 * v;
        a3 += w3 * u;
        b3 += w3 * v;
      }
      const ya = r * nPadded + i;
      const yb = ya + nPadded;
      y[ya] = a0;
      y[ya + 1] = a1;
      y[ya + 2] = a2;
      y[ya + 3] = a3;
      y[yb] = b0;
      y[yb + 1] = b1;
      y[yb + 2] = b2;
      y[yb + 3] = b3;
    }
  }
}

// y / (1 + exp(-y)). Calls to Math.exp would take a third of a polar's time, so exp(t) is 2^(k / 32), from a table, times a
// short series for the rest: relative error below 2e-12. Beyond |t| = 40 the answer is y or 0 to double precision.
const EXP_TABLE = Float64Array.from({ length: 3841 }, (_, i) => 2 ** ((i - 1920) / 32));
function swish(y, n) {
  for (let i = 0; i < n; i++) {
    const t = y[i] < -40 ? 40 : y[i] > 40 ? -40 : -y[i];
    const k = Math.floor(t * (32 / Math.LN2) + 0.5);
    const r = t - k * (Math.LN2 / 32);
    y[i] /= 1 + EXP_TABLE[k + 1920] * (1 + r * (1 + r * (0.5 + r * (1 / 6 + r / 24))));
  }
}

function squaredMahalanobis(x, at, mean, invCov) {
  let total = 0;
  for (let i = 0; i < N_IN; i++) {
    let row = 0;
    for (let j = 0; j < N_IN; j++) row += invCov[i * N_IN + j] * (x[at + j] - mean[j]);
    total += row * (x[at + i] - mean[i]);
  }
  return total;
}

function halfToDouble(half) {
  const out = new Float64Array(half.length);
  for (let i = 0; i < half.length; i++) {
    const h = half[i];
    const exponent = (h >> 10) & 31;
    const fraction = h & 1023;
    const magnitude = exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15);
    out[i] = h & 0x8000 ? -magnitude : magnitude;
  }
  return out;
}

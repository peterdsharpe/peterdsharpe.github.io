#!/usr/bin/env -S uv run
# /// script
# requires-python = ">=3.11"
# dependencies = ["neuralfoil==0.3.3"]
# ///
"""Packs the released NeuralFoil network that the airfoil section runs: writes data/neuralfoil-large.bin.gz.

File layout, little-endian, before gzip:
    uint32   n, the byte length of the JSON header (padded with spaces, so that 4 + n is a multiple of 8)
    JSON     {version, size, widths: [25, ..., 198], dtype}
    float64  mean[25], inverse covariance[25 x 25], boundary-layer stations x/c[32]
    float32  for each layer: weight[out x in] (row-major), bias[out]
"""
import gzip
import json
from pathlib import Path

import neuralfoil
import numpy as np

SIZE = "large"
PACKAGE = Path(neuralfoil.__file__).parent


def pack(size: str) -> bytes:
    params = np.load(PACKAGE / f"nn_weights_and_biases/nn-{size}.npz")
    dist = np.load(PACKAGE / "nn_weights_and_biases/scaled_input_distribution.npz")
    layers = sorted({int(key.split(".")[1]) for key in params})
    weights = [params[f"net.{i}.weight"] for i in layers]
    header = {
        "version": "0.3.3",
        "size": size,
        "widths": [weights[0].shape[1], *(w.shape[0] for w in weights)],
        "dtype": "f32",
    }
    text = json.dumps(header, separators=(",", ":")).encode()
    text += b" " * (-(4 + len(text)) % 8)
    edges = np.linspace(0, 1, 33)
    out = [
        np.uint32(len(text)).astype("<u4").tobytes(),
        text,
        dist["mean_inputs_scaled"].astype("<f8").tobytes(),
        dist["inv_cov_inputs_scaled"].astype("<f8").tobytes(),
        ((edges[1:] + edges[:-1]) / 2).astype("<f8").tobytes(),
    ]
    for i, w in zip(layers, weights):
        for array in (w, params[f"net.{i}.bias"]):
            out.append(array.astype("<f4").tobytes())
    return b"".join(out)


if __name__ == "__main__":
    path = Path(__file__).resolve().parent.parent / f"data/neuralfoil-{SIZE}.bin.gz"
    path.write_bytes(gzip.compress(pack(SIZE), 9, mtime=0))
    print(f"{path.name}: {path.stat().st_size:,} bytes")

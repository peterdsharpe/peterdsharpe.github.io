#!/usr/bin/env -S uv run
# /// script
# requires-python = ">=3.11"
# dependencies = ["neuralfoil==0.3.3"]
# ///
"""Writes the Python reference values in fixtures/ that the Node tests compare against.

fixtures/xfoil-inviscid.json is not from here: it holds lift coefficients from XFOIL 6.99 runs with viscosity off.
"""
import json
from pathlib import Path

import aerosandbox as asb
import neuralfoil as nf
import numpy as np
from aerosandbox.geometry.airfoil.airfoil_families import get_kulfan_coordinates, get_kulfan_parameters

HERE = Path(__file__).parent
PRESETS = [
    ("naca0012", "NACA 0012"),
    ("naca2412", "NACA 2412"),
    ("naca4412", "NACA 4412"),
    ("nlf416", "NLF(1)-0416"),
    ("e387", "Eppler E387"),
    ("s1223", "Selig S1223"),
    ("rae2822", "RAE 2822"),
    ("dae11", "DAE-11"),
]
N_CASES = 100
BL = ["theta", "H", "ue/vinf"]
SCALARS = ["analysis_confidence", "CL", "CD", "CM", "Top_Xtr", "Bot_Xtr"]


def shape_of(k: dict, digits: int | None = None) -> dict:
    r = (lambda v: float(v)) if digits is None else (lambda v: round(float(v), digits) + 0.0)
    return {
        "upper": [r(v) for v in k["upper_weights"]],
        "lower": [r(v) for v in k["lower_weights"]],
        "le": r(k["leading_edge_weight"]),
        "te": r(k["TE_thickness"]),
    }


rng = np.random.default_rng(0)
airfoils = {name: asb.Airfoil(name) for name, _ in PRESETS}
fits = {name: get_kulfan_parameters(af.coordinates) for name, af in airfoils.items()}

geometry = []
for name, label in PRESETS:
    params = fits[name]
    geometry.append(
        {
            "id": name,
            "name": label,
            "raw": np.asarray(airfoils[name].coordinates).ravel().tolist(),
            "shape": shape_of(params),
            "preset": shape_of(params, 5),
            "coords": get_kulfan_coordinates(**params, n_points_per_side=61).ravel().tolist(),
        }
    )
(HERE / "fixtures/geometry.json").write_text(json.dumps(geometry, separators=(",", ":")))

# Shapes scattered around the presets, over the whole operating range.
base = np.array([[*f["upper_weights"], *f["lower_weights"], f["leading_edge_weight"], f["TE_thickness"]] for f in fits.values()])
cases = base[rng.integers(len(base), size=N_CASES)]
cases[:, :16] += rng.normal(0, 0.05, (N_CASES, 16))
cases[:, 16] += rng.normal(0, 0.1, N_CASES)
cases[:, 17] += rng.uniform(0, 0.005, N_CASES)
free = rng.random((N_CASES, 2)) < 0.5
inputs = np.column_stack(
    [
        cases,
        rng.uniform(-20, 20, N_CASES),
        10 ** rng.uniform(4, 8, N_CASES),
        rng.uniform(1, 14, N_CASES),
        np.where(free, 1.0, rng.uniform(0, 1, (N_CASES, 2))),
    ]
)
inputs.astype("<f8").tofile(HERE / "fixtures/nf-inputs.f64")
for size in ["large"]:
    out = nf.get_aero_from_kulfan_parameters(
        dict(
            upper_weights=inputs[:, :8].T,
            lower_weights=inputs[:, 8:16].T,
            leading_edge_weight=inputs[:, 16],
            TE_thickness=inputs[:, 17],
        ),
        alpha=inputs[:, 18],
        Re=inputs[:, 19],
        n_crit=inputs[:, 20],
        xtr_upper=inputs[:, 21],
        xtr_lower=inputs[:, 22],
        model_size=size,
    )
    keys = SCALARS + [f"{side}_bl_{q}_{i}" for side in ("upper", "lower") for q in BL for i in range(32)]
    np.column_stack([out[k] for k in keys]).astype("<f8").tofile(HERE / f"fixtures/nf-{size}.f64")

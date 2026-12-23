# peterdsharpe.github.io

The source of [my homepage](https://peterdsharpe.github.io/): plain HTML, CSS, and JavaScript modules, with no framework, no dependencies, and no build step. GitHub Pages serves this repository's `master` branch as it is.

## The two live figures

- **The hero** draws a solved flow from [AeroZoo](https://huggingface.co/datasets/nvidia/AeroZoo) with WebGL2 (`js/flow3d.js`). The body is the sample's own surface mesh at full resolution, and the light on each streamline moves at the local flow speed.
- **The airfoil** runs [NeuralFoil](https://github.com/peterdsharpe/NeuralFoil) in the browser. `js/neuralfoil.js` matches the Python package to about 1e-12, `js/panel.js` computes the flow outside the boundary layer, and `js/optimize.js` searches for a shape with less drag.

## Working on it

```bash
python3 -m http.server                  # preview at http://localhost:8000
node --test                             # the airfoil code against the Python package, and the pages' links and figures
python3 scripts/refresh_numbers.py      # update the download and star counts in index.html
python3 scripts/build_publications.py   # rebuild publications/ after editing scripts/publications.bib
node scripts/check_with_xfoil.mjs       # check the drag savings with XFOIL, which must be installed
```

## Licenses

My code is under the [MIT License](LICENSE). The text and photographs are mine. The flow cases in `data/flow/` and the pictures in `img/isla/` and `img/zoo/` come from [AeroZoo](https://huggingface.co/datasets/nvidia/AeroZoo) (NVIDIA, CC BY 4.0). The cars in `img/isla/` and `img/work/mesh.webp` are adapted from [DrivAerML](https://huggingface.co/datasets/neashton/drivaerml) and shared under the same license, CC BY-SA 4.0. The typeface is Hanken Grotesk, under the [SIL Open Font License](fonts/OFL.txt).

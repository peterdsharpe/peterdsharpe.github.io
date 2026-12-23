// Wires up the home page. The text never waits for any of this: the two live figures load after it, the airfoil only when
// it comes near the screen, and each one stops whenever it is out of sight.
import './theme.js';
import { PRESSURE, SPEED, cssRamp } from './gl.js';

const $ = (name, root = document) => root.querySelector(`[data-el="${name}"]`);
const STAGE = '#0c121b';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- color bars ----
$('bar-cp').style.background = cssRamp(PRESSURE);
$('bar-speed').style.background = cssRamp(SPEED);
$('bar-isla').style.background = 'linear-gradient(90deg, #1B2A4A 0%, #4B79A1 20%, #F1F3F5 40%, #E08214 70%, #B2182B 100%)'; // the paper's scale, 1 at 40%

// ---- hero ----
// Solved cases of AeroZoo. `bar` is the range of the pressure colors, white in the middle: in a closed duct, or where two
// streams meet, the pressure on the whole body sits above the reference.
const CASES = [
  { slug: 'jackalope', name: 'Jackalope', text: 'in a sphere of air, at a Reynolds number of 14,000.', yaw: 0.5, pitch: 0.08, bar: [-1.2, 1.2] },
  { slug: 'crescent', name: 'Crescent', text: 'where a slow and a fast stream meet, at a Reynolds number of 17,000.', yaw: 0.45, pitch: 0.12, bar: [0.2, 4.4] },
  { slug: 'duct', name: 'Blob', text: 'in a closed duct, at a Reynolds number of 2,300.', yaw: 0.45, pitch: 0.1, bar: [6.7, 9.1] },
  { slug: 'beads', name: 'Beads', text: 'in an open box, at a Reynolds number of 22 million.', yaw: 0.45, pitch: 0.12, bar: [-1.2, 1.2] },
];
const views = [];
async function hero() {
  const canvas = $('flow'), space = $('space');
  const { FlowView } = await import('./flow3d.js');
  const frame = () => {
    const c = canvas.getBoundingClientRect(), s = space.getBoundingClientRect(), narrow = c.width < 760;
    const x = s.left - c.left, y = s.top - c.top;
    return narrow
      ? { x, y, w: s.width, h: s.height, fill: 0.86, quiet: { axis: 'y', from: y - 30, to: y + 50, level: 0.12 } }
      : { x: x - 0.02 * c.width, y: y + 0.07 * s.height, w: s.width, h: 0.9 * s.height, fill: 0.84, quiet: { axis: 'x', from: x - 110, to: x + 130, level: 0.1 } };
  };
  const view = await FlowView.create(canvas, { background: STAGE, frame, still });
  views.push(view);
  const buttons = CASES.map((c) => Object.assign(document.createElement('button'), { type: 'button', textContent: c.name }));
  const show = async (i) => {
    buttons.forEach((b, j) => b.setAttribute('aria-pressed', j === i));
    $('case-name').textContent = CASES[i].name;
    $('case-text').textContent = CASES[i].text;
    const [lo, hi] = CASES[i].bar, ticks = $('ticks-cp').children;
    [lo, (lo + hi) / 2, hi].forEach((v, k) => { ticks[k].textContent = `${+v.toFixed(1)}`.replace('-', '−'); });
    await view.show(`data/flow/${CASES[i].slug}.bin.gz`, CASES[i]);
  };
  buttons.forEach((b, i) => b.addEventListener('click', () => show(i).catch(() => {})));
  if (CASES.length > 1) $('cases').replaceChildren(...buttons);
  await show(0);
}
hero().catch((e) => { console.info('Flow figure off:', e.message); document.documentElement.classList.add('no-flow'); });

$('pause').addEventListener('click', (e) => {
  const paused = e.target.getAttribute('aria-pressed') !== 'true';
  e.target.setAttribute('aria-pressed', paused);
  e.target.textContent = paused ? 'Play' : 'Pause';
  for (const v of views) v.pause(paused);
});
if (still) $('pause').hidden = true;

// ---- ISLA against the solver: one divider for all panels, moved by pointing at any of them ----
{
  const box = $('compare'), slider = $('divider');
  const set = (v) => { box.style.setProperty('--at', `${v}%`); };
  const follow = (e) => {
    const r = e.target.closest('.compare figure > div')?.getBoundingClientRect();
    if (!r) return;
    slider.value = (100 * (e.clientX - r.left)) / r.width;
    set(slider.value);
  };
  slider.addEventListener('input', () => set(slider.value));
  box.addEventListener('pointermove', follow);
  box.addEventListener('pointerdown', follow);
}

// ---- scaling chart: width 384 of the paper's Figure 2, [volume points in the training set in millions, error ratio] ----
{
  const points = [[12580, 1], [3044.7, 1.004], [744.1, 1.014], [201.1, 0.999], [40.22, 1.017], [20.11, 1.011], [6.284, 1.018], [2.011, 1.023], [0.644, 1.13], [0.201, 1.173]];
  const cases = [[12580, 1], [3062.8, 1.728], [733.7, 3.801], [196.7, 6.24], [34.44, 10.469], [15.4, 10.891], [10.38, 11.468], [3.649, 11.716]];
  const X = (t) => (100 * (Math.log10(t * 1e6) - 5)) / 5.3, Y = (r) => 95 - 26.3 * Math.log2(r);
  for (const [name, data] of [['cases-line', cases], ['points-line', points]]) $(name).setAttribute('d', `M${data.map(([t, r]) => `${X(t).toFixed(2)} ${Y(r).toFixed(2)}`).join('L')}`);
  $('chart-dots').innerHTML = [...cases.slice(1).map((d) => [...d, 'c']), ...points.map((d) => [...d, ''])].map(([t, r, c]) => `<i class="${c}" style="left:${X(t).toFixed(2)}%;top:${Y(r).toFixed(2)}%"></i>`).join('');
}

// ---- airfoil ----
const lab = $('lab');
new IntersectionObserver(async ([e], observer) => {
  if (!e.isIntersecting) return;
  observer.disconnect();
  try {
    const { startAirfoil } = await import('./airfoil-demo.js');
    views.push(await startAirfoil(lab, { still, background: STAGE, weights: 'data/neuralfoil-large.bin.gz' }));
  } catch (err) { console.error(err); lab.classList.add('is-off'); }
}, { rootMargin: '700px' }).observe(lab);

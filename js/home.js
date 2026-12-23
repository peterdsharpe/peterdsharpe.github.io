// Wires up the home page. The text never waits for any of this: the two live figures load after it, the airfoil only when
// it comes near the screen, and each one stops whenever it is out of sight.
import './theme.js';

const $ = (name) => document.querySelector(`[data-el="${name}"]`);
const STAGE = '#0c121b';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- motion: one state and two buttons for both live figures, whenever each one starts ----
const views = {};
const pauses = document.querySelectorAll('[data-el="pause"]');
let paused;
function setPaused(value) {
  paused = value;
  for (const b of pauses) b.textContent = paused ? 'Play' : 'Pause';
  for (const v of Object.values(views)) v.pause(paused);
}
const join = (name, view) => { views[name] = view; view.pause(paused); };
for (const b of pauses) b.addEventListener('click', () => setPaused(!paused));
setPaused(still);

// ---- hero ----
// Solved cases of AeroZoo. `bar` is the range of the pressure colors, white in the middle: inside a duct, or where two
// streams meet, the pressure on the whole body sits above the reference. `ticks` marks the ends that the body's pressure
// passes. The jackalope is mirrored because its face is on the far side.
const CASES = [
  { slug: 'jackalope', name: 'Jackalope', text: 'in a sphere of air, at a Reynolds number of 14,000.', what: 'a jackalope', yaw: 0.45, pitch: 0.1, bar: [-1.2, 1.2], ticks: ['≤ −1.2', '0', '1.2'], mirror: true },
  { slug: 'crescent', name: 'Crescent', text: 'where a slow and a fast stream meet, at a Reynolds number of 17,000. Pressures are relative to the outlet.', what: 'a crescent', yaw: 0.45, pitch: 0.12, bar: [0, 4.6], ticks: ['≤ 0', '2.3', '≥ 4.6'] },
  { slug: 'duct', name: 'Blob', text: 'in a duct that narrows downstream, at a Reynolds number of 2,300. Pressures are relative to the outlet.', what: 'a blob in a duct', yaw: 0.45, pitch: 0.1, bar: [7, 10], ticks: ['7', '8.5', '≥ 10'] },
  { slug: 'beads', name: 'Beads', text: 'in an open box, at a Reynolds number of 22 million.', what: 'a branching string of beads', yaw: 0.45, pitch: 0.12, bar: [-1.2, 1.2], ticks: ['≤ −1.2', '0', '1.2'] },
];
function caption({ name, text, what, ticks }) {
  $('case-name').textContent = name;
  $('case-text').textContent = text;
  $('flow').setAttribute('aria-label', `Streamlines of air flowing around ${what}, whose surface is colored by pressure. Drag or use the arrow keys to rotate.`);
  [...$('ticks-cp').children].forEach((b, i) => { b.textContent = ticks[i]; });
}
const noFlow = (on) => { document.documentElement.classList.toggle('no-flow', on); if (on) caption(CASES[0]); }; // the still shows the first case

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
  // A device may take the graphics away, for example while it sleeps. The still stands in until they are back.
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); noFlow(true); });
  canvas.addEventListener('webglcontextrestored', () => { canvas.replaceWith(canvas.cloneNode()); noFlow(false); start(); });
  const view = await FlowView.create(canvas, { background: STAGE, frame, onslow: () => setPaused(true) });
  join('hero', view);

  const buttons = CASES.map((c) => Object.assign(document.createElement('button'), { type: 'button', textContent: c.name }));
  let shown = 0;
  const press = (i) => buttons.forEach((b, j) => b.setAttribute('aria-pressed', j === i));
  const show = async (i) => {
    press(i);
    try {
      if (await view.show(`data/flow/${CASES[i].slug}.bin.gz`, CASES[i])) { shown = i; caption(CASES[i]); }
    } catch (e) { press(shown); throw e; }
  };
  buttons.forEach((b, i) => b.addEventListener('click', () => show(i).catch((e) => console.info('Case not loaded:', e.message))));
  $('cases').replaceChildren(...buttons);
  await show(0);
}
const start = () => hero().catch((e) => { console.info('Flow figure off:', e.message); noFlow(true); });
start();

// ---- ISLA against the solver: one line through the car and all seven enclosures, moved by pointing at any of them ----
{
  const box = $('compare'), slider = $('divider');
  const put = (percent) => box.style.setProperty('--at', `${percent}%`);
  let sweep = null, from = [0, 0]; // where a finger went down: up or down from there scrolls the page, and only sideways moves the line
  const set = () => { sweep?.cancel(); sweep = null; put(slider.value); };
  const follow = (e) => {
    const r = e.target.closest('.pane')?.getBoundingClientRect();
    if (!r) return;
    slider.value = (100 * (e.clientX - r.left)) / r.width;
    set();
  };
  slider.addEventListener('input', set);
  box.addEventListener('pointerdown', (e) => { from = [e.clientX, e.clientY]; });
  box.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || Math.abs(e.clientX - from[0]) > 4 + Math.abs(e.clientY - from[1])) follow(e); });
  box.addEventListener('click', follow);

  // Once, when the car comes into view, the line sweeps over it, so that nobody has to guess that it moves.
  if (!still && window.CSS?.registerProperty) {
    const ease = 'cubic-bezier(0.5, 0, 0.3, 1)';
    put(94);
    new IntersectionObserver(([e], observer) => {
      if (!e.isIntersecting) return;
      observer.disconnect();
      if (slider.value !== '50') return; // it was moved already
      put(50);
      sweep = box.animate([{ '--at': '94%', easing: ease }, { '--at': '6%', offset: 0.55, easing: ease }, { '--at': '50%' }], { duration: 3200, delay: 200, fill: 'backwards' });
    }, { threshold: 0.7 }).observe($('car'));
  }
}

// ---- airfoil ----
const lab = $('lab');
new IntersectionObserver(async ([e], observer) => {
  if (!e.isIntersecting) return;
  observer.disconnect();
  try {
    const { startAirfoil } = await import('./airfoil-demo.js');
    join('airfoil', await startAirfoil(lab, { still, background: STAGE, weights: 'data/neuralfoil-large.bin.gz' }));
  } catch (err) { console.info('Airfoil figure off:', err.message); lab.classList.add('is-off'); }
}, { rootMargin: '700px' }).observe(lab);

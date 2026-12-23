// The pages hold together: every file and section they link to exists, every element the scripts look up is there, and
// what is drawn into the page by hand still matches its source.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { PRESSURE, SPEED } from '../js/gl.js';

const at = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), 'utf8');
const PAGES = ['index.html', 'publications/index.html', '404.html'];
const has = (html, id) => new RegExp(`\\bid="${id}"`).test(html);

for (const page of PAGES) {
  test(`${page}: local links and files`, () => {
    const html = read(page);
    for (const [, url] of html.matchAll(/\b(?:href|src|srcset)="([^"]+)"/g)) {
      if (/^(https?|mailto):/.test(url)) continue;
      const [path, id] = url.split('#');
      let file = path ? new URL(path, new URL(`/${page}`, 'http://x/')).pathname.slice(1) : page;
      assert.ok(existsSync(at(file)), `${url} does not exist`);
      if (statSync(at(file)).isDirectory()) file = `${file}${file && !file.endsWith('/') ? '/' : ''}index.html`;
      if (id) assert.ok(has(read(file), id), `${url}: no such section`);
    }
    for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([^]*?)<\/script>/g)) JSON.parse(json);
    for (const [, id] of html.matchAll(/<label[^>]* for="([^"]+)"/g)) assert.ok(has(html, id), `a label for ${id}, which is not there`);
  });
}

test('every element the scripts look up is on the page', () => {
  const html = read('index.html');
  for (const script of ['js/home.js', 'js/airfoil-demo.js', 'js/theme.js']) {
    for (const [, name] of read(script).matchAll(/(?:\$\('|data-el=")([\w-]+)['"]/g)) assert.ok(html.includes(`data-el="${name}"`), `${script} looks for ${name}`);
  }
  for (const [, slug] of read('js/home.js').matchAll(/slug: '([^']+)'/g)) assert.ok(existsSync(at(`data/flow/${slug}.bin.gz`)), slug);
});

test('the color bars match the figures', () => {
  for (const [name, stops] of [['pressure', PRESSURE], ['speed', SPEED]]) {
    const gradient = stops.map(([t, color]) => `#${color} ${Math.round(100 * t)}%`).join(', ');
    assert.ok(read('css/site.css').includes(`.${name} { background: linear-gradient(90deg, ${gradient}); }`), name);
  }
});

test('the scaling chart matches the numbers beside it', () => {
  const html = read('index.html');
  for (const [title, line] of [['Fewer simulations', 'cases'], ['Fewer points', 'points']]) {
    const data = html.match(new RegExp(`${title}: ([\\d.:, ]+)\\.\\n`))[1].split(', ').map((pair) => pair.split(': ').map(Number));
    const drawn = html.match(new RegExp(`class="${line}-line" d="M([^"]+)"`))[1].split('L').map((p) => p.split(' ').map(Number));
    assert.equal(drawn.length, data.length);
    data.forEach(([millions, error], i) => {
      assert.ok(Math.abs(drawn[i][0] - (100 * (Math.log10(millions * 1e6) - 5)) / 5.3) < 0.06);
      assert.ok(Math.abs(drawn[i][1] - (95 - 26.3 * Math.log2(error))) < 0.06);
      if (error !== 1 || line === 'points') assert.ok(html.includes(`left:${drawn[i][0].toFixed(1)}%;top:${drawn[i][1].toFixed(1)}%`));
    });
  }
});

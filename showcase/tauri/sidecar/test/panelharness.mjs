// The real panel (panel/index.html + panel.js) in a linkedom DOM inside node:vm, in its browser preview (sample data),
// for tests. Not a test itself. openPanel({ search, state }) → { w, page, $, $$, sent, tick }; `state` patches the
// preview's sample state before it renders; `sent` holds what the page would send to the sidecar.
import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const ROOT = new URL('../../../panel/', import.meta.url);
export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export async function openPanel({ search = '', state = (s) => s, t = null } = {}) {
  const w = parseHTML(fs.readFileSync(new URL('index.html', ROOT), 'utf8').replace(/<script[\s\S]*?<\/script>/g, ''));
  const noop = new Proxy(function () {}, { get: (o, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
  const enT = t ?? ((s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? String(v[k]) : m)) : String(s)));
  const sent = [];
  const capture = (...a) => { const s = a.map(String).join(' '); const m = s.match(/^\[preview\] would send (.*)$/); if (m) sent.push(JSON.parse(m[1])); };
  const page = {
    matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
    Jarvis: new Proxy(noop, { get: (o, k) => (k === 't' ? enT : k === 'lang' ? () => 'en' : noop) }),
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
    location: { search }, navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
    console: { log: capture, info() {}, warn() {}, error() {}, debug() {} },
    fetch: () => Promise.resolve({ json: () => ({ updates: [] }) }), CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
    getComputedStyle: () => ({ rowGap: '0', getPropertyValue: () => '' }),
    document: w.document,
  };
  for (const k of ['Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'Node', 'HTMLElement']) if (k in w.window) page[k] = w.window[k];
  page.window = page; page.self = page;
  page.addEventListener = () => {}; page.removeEventListener = () => {};
  w.window.HTMLCanvasElement.prototype.getContext = () => noop;
  w.window.HTMLElement.prototype.focus = function () {};
  w.window.HTMLElement.prototype.getClientRects = () => [];
  w.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 10, height: 10, right: 10, bottom: 10 });
  w.window.HTMLElement.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
  vm.runInContext(fs.readFileSync(new URL('panel.js', ROOT), 'utf8'), vm.createContext(page));
  const real = page.__panel;
  page.__panel = (m) => real(m.kind === 'state' ? { ...m, state: state(m.state) } : m);
  await tick(20);
  const $ = (q) => w.document.querySelector(q), $$ = (q) => [...w.document.querySelectorAll(q)];
  return { w, page, $, $$, sent, tick, click: (n) => n.dispatchEvent(new page.Event('click')) };
}

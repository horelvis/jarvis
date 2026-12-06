// Mic off on the panel's Listening page: a switch above both tabs that shows the sidecar's state and flips it (the same
// `micoff` action as the tray menu). The real panel/index.html + panel.js run in a linkedom DOM inside node:vm, in its
// browser preview, with the state's voice.micOff set. No browser, no app. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const ROOT = new URL('../../../panel/', import.meta.url);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const html = fs.readFileSync(new URL('index.html', ROOT), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const w = parseHTML(html);
const noop = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
const enT = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? String(v[k]) : m)) : String(s));
const sent = [];
const capture = (...a) => { const s = a.map(String).join(' '); const m = s.match(/^\[preview\] would send (.*)$/); if (m) sent.push(JSON.parse(m[1])); };
const page = {
  matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
  Jarvis: new Proxy(noop, { get: (o, k) => (k === 't' ? enT : noop) }),
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
  location: { search: '?tab=listening' }, navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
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

// The sidecar says the mic is off.
const real = page.__panel;
let micOff = true;
page.__panel = (m) => real(m.kind === 'state' ? { ...m, state: { ...m.state, voice: { ...m.state.voice, micOff } } } : m);
await tick(20);

const row = () => [...w.document.querySelectorAll('.setting')].find((n) => n.textContent.startsWith('Microphone off'));
assert.ok(row(), 'the Listening page has the Microphone off switch');
const sw = row().querySelector('[aria-checked]');
assert.equal(sw.getAttribute('aria-checked'), 'true', 'it shows the mic is off');
assert.match(row().textContent, /wake word.*talk keys.*Live/, 'and what it stops');
// Above the tabs: still there on the Hands-free tab.
const tabs = [...w.document.querySelectorAll('.tab')];
const handsFree = tabs.find((x) => x.textContent.includes('Hands-free'));
assert.ok(handsFree, 'the Hands-free tab');
handsFree.dispatchEvent(new page.Event('click'));
await tick(20);
assert.ok(row(), 'the switch stays above both tabs');
// Flipping it asks the sidecar (the tray menu's same action).
row().querySelector('[aria-checked]').dispatchEvent(new page.Event('click'));
await tick(20);
assert.deepEqual(sent.filter((m) => m.type === 'menu' && m.id === 'micoff'), [{ type: 'menu', id: 'micoff' }], 'it sends the micoff action');
console.log('micoff-panel: the Listening page switch ok');
process.exit(0); // the page's own timers (the Home page's clock) would keep it running

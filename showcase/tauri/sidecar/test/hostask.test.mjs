// The overlay's Allow bubble (showcase/jarvis/host.js) with more than two buttons answers which one was picked: the
// first is yes, the last no, the ones between "choice:N" (handsgate.mjs). Two buttons stay yes/no. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const noop = () => {};
const calls = [];
const el = () => new Proxy({ style: {}, setAttribute: noop, addEventListener: noop, focus: noop, blur: noop }, { get: (t, k) => (k in t ? t[k] : noop) });
const bubbles = [], ticks = [];
const bubble = (kind, opts) => { const h = { kind, opts, text: '', closed: false, busy: false, set(t) { h.text = t; return h; }, processing() { h.busy = true; return h; }, close() { h.closed = true; }, end() { h.closed = true; }, append() {}, focus() {}, get open() { return !h.closed; } }; bubbles.push(h); return h; };
const agent = { visible: true, pos: { x: 0, y: 0, r: 10 }, hide: noop, setAuto: noop, show: () => false, act: noop, working: noop, hush: noop, typing: () => false,
  listen: (o) => bubble('listen', o), prompt: (o) => bubble('prompt', o), say: (_, o) => bubble('say', o), think: () => bubble('think') };
const window = {
  __TAURI__: { core: { invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(true); } } },
  Jarvis: { ptr: () => false, tiles: [{ creature: { agent } }] },
};
const ctx = {
  window, Jarvis: window.Jarvis, navigator: { platform: 'MacIntel' }, performance, Math, JSON, Promise, Set, Map, Array, Object, String, Number, RegExp, Date,
  document: { createElement: el, addEventListener: noop, body: el(), hidden: false },
  addEventListener: noop, setTimeout: noop, clearTimeout: noop, clearInterval: noop, setInterval: (fn) => { ticks.push(fn); return 0; },
  matchMedia: () => ({ matches: false, addEventListener: noop }), requestAnimationFrame: noop, innerWidth: 1512, innerHeight: 982,
};
vm.runInNewContext(fs.readFileSync(new URL('../../../jarvis/host.js', import.meta.url), 'utf8'), ctx);
const host = window.__jarvisHost;
const answers = () => calls.filter(([c, a]) => c === 'sidecar_send' && a.msg.type === 'answer');

const last = () => answers().at(-1)[1].msg;
// Four buttons: each answers what it is.
for (const [i, want] of [[0, 'yes'], [1, 'choice:1'], [2, 'choice:2'], [3, null]]) {
  host({ kind: 'ask', id: `q${i}`, placeholder: 'Let me type and click in Terminal?', choices: ['Allow once', 'This session', 'Always for Terminal', "Don't allow"] });
  bubbles.at(-1).opts.onChoose(i);
  assert.equal(last().id, `q${i}`);
  assert.equal(last().text ?? null, want, `button ${i}`);
}
// Two buttons: Allow is yes, the other no, as before.
for (const [i, want] of [[0, 'yes'], [1, null]]) {
  host({ kind: 'ask', id: `y${i}`, placeholder: 'Run this command?', choices: ['Allow', "Don't allow"] });
  bubbles.at(-1).opts.onChoose(i);
  assert.equal(last().text ?? null, want, `two buttons: ${i}`);
}
console.log('host ask choice tests: passed');

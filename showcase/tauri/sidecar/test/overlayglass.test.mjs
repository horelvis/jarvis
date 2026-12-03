// The overlay's cards and bubbles in Liquid Glass (jarvis/glass.js, painted on the canvas): rounded corners instead of
// pixel steps, a smooth tail toward the speaker, round thought dots, and capsule chips. Path2D and the canvas are
// stand-ins that record what's drawn. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class Path2D { constructor() { this.ops = []; } }
for (const op of ['moveTo', 'lineTo', 'arcTo', 'quadraticCurveTo', 'closePath']) Path2D.prototype[op] = function (...a) { this.ops.push([op, ...a]); };
const grad = () => ({ addColorStop() {} });
const ctx = () => {
  const drawn = [];
  return { drawn, save() {}, restore() {}, translate() {}, fill(p) { drawn.push(['fill', p]); }, stroke(p) { drawn.push(['stroke', p]); }, createLinearGradient: grad, fillText() {}, measureText: () => ({ width: 40 }) };
};
const sandbox = { Path2D, window: { Jarvis: {} }, document: { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 40 }) }) }) }, Math };
sandbox.window.window = sandbox.window;
vm.runInNewContext(`var window = this.window, document = this.document; ${fs.readFileSync(new URL('../../../jarvis/glass.js', import.meta.url), 'utf8')}`, sandbox);
const G = sandbox.window.Jarvis.glass;
const count = (p, op) => p.ops.filter((o) => o[0] === op).length;

// A card: four rounded corners, no staircase of short straight steps.
const card = G.glassPath(10, 20, 200, 60, 16);
assert.equal(count(card, 'arcTo'), 4, 'four rounded corners');
assert.ok(count(card, 'lineTo') <= 4, 'straight sides between them, not steps');
// A bubble's tail on its bottom, toward the speaker below and to the left: a smooth point past the bottom edge.
const bubble = G.glassPath(10, 20, 200, 60, 16, { side: 'bottom', at: 60, to: [40, 120], w: 14 });
const tips = bubble.ops.filter((o) => o[0] === 'quadraticCurveTo').map((o) => [o[3], o[4]]);
assert.equal(tips.length, 2, 'the tail is two smooth curves');
assert.ok(tips[0][1] > 80, 'its tip points below the bubble');
// chrome() (every card, bubble, tag and step list) draws with the rounded path; small thought dots are round.
const c1 = ctx();
G.chrome(c1, 0, 0, 120, 40);
assert.ok(c1.drawn.length && c1.drawn.every(([, p]) => count(p, 'arcTo') === 4), 'chrome fills and strokes the rounded path');
const c2 = ctx();
G.chrome(c2, 0, 0, 14, 14, { corner: 2, glint: false });
const dot = c2.drawn[0][1], arcs = dot.ops.filter((o) => o[0] === 'arcTo');
assert.ok(arcs.every((o) => o[5] === 7), 'a thought dot is a circle (radius half its size)');
// A chip is a capsule: its corners are half its height.
const c3 = ctx();
G.chip(c3, 0, 0, 80, G.CHIP_H, 'OK', { filled: true });
assert.ok(c3.drawn.every(([, p]) => p.ops.filter((o) => o[0] === 'arcTo').every((o) => o[5] === G.CHIP_H / 2)), 'a chip is a capsule');
console.log('overlay glass: rounded cards, smooth tails, round dots, capsule chips ok');

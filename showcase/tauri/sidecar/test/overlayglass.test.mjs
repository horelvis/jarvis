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
// The overlay's HTML pieces (the ask bar, the research card, the agents' home) wear the same glass over their pixel
// frame: rounded, a specular rim, smoked glass; forced colours keep the plain frame.
for (const [f, outer, inner] of [['ask-bar.js', '.ab', '.ab-in'], ['agent-panel.js', '.rp', '.rp-in'], ['agent-home.js', '.ah, .ahs', '.ah-in, .ahs-in']]) {
  const src = fs.readFileSync(new URL(`../../../jarvis/${f}`, import.meta.url), 'utf8');
  const css = src.slice(src.indexOf('const css = `'), src.indexOf('\n`;', src.indexOf('const css = `')));
  const glass = css.slice(css.indexOf('@media not (forced-colors: active)'));
  assert.ok(glass.length > 40, `${f}: a Liquid Glass layer, outside forced colours`);
  const esc = (q) => q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(glass, new RegExp(`${esc(outer)} \\{ clip-path: none;[^}]*border-radius: 20px;[^}]*linear-gradient\\(135deg, rgba\\(255,255,255,\\.55\\)`), `${f}: rounded, with the specular rim`);
  assert.match(glass, new RegExp(`${esc(inner)} \\{ clip-path: none; border-radius: 19px; background: [^}]*rgba\\(18,22,27,\\.86\\)`), `${f}: smoked glass inside`);
  assert.ok(css.indexOf('@media not (forced-colors: active)') > css.indexOf('clip-path: var(--notch)'), `${f}: after the pixel frame, so it wins`);
}
// The listening pill beside the cursor (native Swift, no test target): Apple's Liquid Glass on macOS 26 and later,
// a capsule, rounded bars that grow smoothly; no pixel frame left.
const wave = fs.readFileSync(new URL('../../src-tauri/voice/wave.swift', import.meta.url), 'utf8');
assert.match(wave, /if #available\(macOS 26\.0, \*\) \{\s*let g = NSGlassEffectView\(/, 'wave.swift: Liquid Glass where macOS has it');
assert.match(wave, /g\.style = \.clear[^]{0,120}g\.appearance = NSAppearance\(named: \.darkAqua\)/, 'its clear style, dark look');
assert.match(wave, /panel\.contentView = glass \?\? view/, 'the glass holds the bars, else the painted pill');
assert.match(wave, /CGPath\(roundedRect: r, cornerWidth: r\.height \/ 2/, 'a capsule');
assert.match(wave, /b\.cornerRadius = Self\.barW \/ 2/, 'rounded bars');
assert.ok(!/pixelPill|whole 2-pt steps/.test(wave), 'no pixel frame or stepped heights left');
console.log('overlay glass: rounded cards, smooth tails, round dots, capsule chips ok');

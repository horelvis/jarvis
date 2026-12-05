// The pixel characters at twice the resolution with volume (the user's pick, "2× con volumen"): when the kit offers
// a fine writer (k.fine: a 2x2 sub-grid in each LED cell), people.js doubles the grid it builds (body, face, outline,
// swinging hair) with smooth diagonals, gives it 9 tones lit from the top-left, and writes it fine, at the same size.
// Without k.fine (the notch, the panel's tiles) it draws as before. Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
globalThis.window = { Jarvis: {} };
new Function(src('../../../jarvis/people.js'))();
const P = window.Jarvis.people, th = () => 0.5;
const st = (s = {}) => ({ t: 1, mode: null, voice: null, act: null, actA: 0, open: 1, look: [0.5, -0.3], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 0, sleepy: 0, mouth: null, brow: null, ...s });
const draw = (who, size, s, fine) => {
  const coarse = new Map(), fineCells = new Map();
  const k = { put: (x, y, l) => coarse.set(`${x},${y}`, l), L: 4, th, ...(fine ? { fine: (x, y, l) => fineCells.set(`${x},${y}`, l) } : {}) };
  if (size === 'cursor') P[who].cursor(k, 50, 50, 46, 43, s); else P[who].body(k, 50, 50, size === 'small' ? 6.4 : 12.75, s);
  return { coarse, fine: fineCells };
};
const xy = (key) => key.split(',').map(Number);

for (const who of ['sarah', 'adrian', 'rita', 'ultren', 'glayos']) for (const size of ['default', 'small', 'cursor']) for (const s of [{}, { mode: 'talk', voice: 0.9 }, { happy: 1 }, { open: 0 }, { act: 'hype', actA: 0.2 }]) {
  const one = draw(who, size, st(s), false), two = draw(who, size, st(s), true);
  const tag = `${who} ${size} ${JSON.stringify(s)}`;
  // Fine: everything goes through k.fine, nothing through put.
  assert.equal(two.coarse.size, 0, `${tag}: drawn fine only`);
  for (const [key, l] of two.fine) {
    const [x, y] = xy(key);
    assert.ok(Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(l) && l >= 0 && l <= 8, `${tag}: fine cell ${key}=${l}`);
  }
  // The same place and size: the fine cells cover the 1x cells, doubled.
  const bounds = (cells, k = 1) => { const p = [...cells.keys()].map(xy); return [Math.min(...p.map((q) => q[0])) / k, Math.min(...p.map((q) => q[1])) / k, (Math.max(...p.map((q) => q[0])) + 1) / k, (Math.max(...p.map((q) => q[1])) + 1) / k]; };
  assert.deepEqual(bounds(two.fine, 2), bounds(one.coarse), `${tag}: same place and size`);
  assert.ok(two.fine.size > one.coarse.size * 3, `${tag}: twice the LEDs each way`);
}

// Volume: light from the top-left. On Sarah's face (a flat skin area at 1x), the edge facing up-left is brighter than
// the edge facing down-right; and the tones in between (odd levels) are used.
{
  const { fine } = draw('sarah', 'default', st(), true);
  const levels = new Set(fine.values());
  assert.ok([1, 3, 5, 7].some((l) => levels.has(l)), 'the in-between tones are used');
  const at = (x, y) => fine.get(`${x},${y}`) ?? -1;
  let lit = 0, shade = 0;
  for (const [key, l] of fine) {
    if (l <= 0) continue;
    const [x, y] = xy(key);
    if (at(x - 1, y) <= 0 || at(x, y - 1) <= 0) lit += l; // facing up or left
    else if (at(x + 1, y) <= 0 || at(x, y + 1) <= 0) shade += l; // facing down or right
  }
  assert.ok(lit > 0 && shade > 0, 'both edges exist');
  const litCells = [...fine].filter(([key, l]) => { const [x, y] = xy(key); return l > 0 && (at(x - 1, y) <= 0 || at(x, y - 1) <= 0); }).length;
  const shadeCells = [...fine].filter(([key, l]) => { const [x, y] = xy(key); return l > 0 && !(at(x - 1, y) <= 0 || at(x, y - 1) <= 0) && (at(x + 1, y) <= 0 || at(x, y + 1) <= 0); }).length;
  assert.ok(lit / litCells > shade / shadeCells, 'the top-left edge is brighter than the bottom-right one');
}

// Without k.fine nothing changes: 1x cells with the 5 levels, as before.
{
  const { coarse, fine } = draw('sarah', 'default', st(), false);
  assert.equal(fine.size, 0);
  assert.ok([...coarse.values()].every((l) => l >= 0 && l <= 4));
}

// The kit offers the fine writer to the characters (not to the JARVIS globe), with its own 9-tone palette.
{
  const kit = src('../../../jarvis/10-dither.js');
  assert.match(kit, /const PAL9 = /, 'a 9-tone palette for the fine writer');
  assert.match(kit, /const putFine = \(fx, fy, lvl = 0\) =>/, 'a fine writer');
  assert.match(kit, /if \(look !== 'jarvis'\) \{\s*(?:\/\/[^\n]*\n\s*)*const k = \{ put, fine: o\.fine === false \? null : putFine, L, th \};/, 'given to the characters, unless a host turns it off');
  assert.match(src('../../../panel/panel.js'), /id: 'panel'[^}]*fine: false,/, 'the panel keeps 1x (its tiles are drawn at half scale)');
}
console.log('people 2x: fine, same size, 9 tones lit from the top-left ok');

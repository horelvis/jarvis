import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_VOICE } from '../fish.mjs';

// Every look the app offers has a drawing and its voice; the setup guide offers the same looks.
const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const side = src('../sidekick.mjs'), guide = src('../../../onboarding/onboarding.js');
const looks = [...side.slice(side.indexOf('const LOOKS = ['), side.indexOf('];', side.indexOf('const LOOKS = ['))).matchAll(/\['(\w+)', '([^']+)', (DEFAULT_VOICE|'(\w+)')\]/g)];
const ROBOTS = ['max', 'luna', 'victor', 'elena', 'leo', 'ada', 'marco', 'nova', 'bruno', 'aria'];
assert.deepEqual(looks.map((m) => m[1]), ['jarvis', 'glayos', 'ultren', 'sarah', 'adrian', 'rita', ...ROBOTS], 'JARVIS first (the default), the robots last; the old blob and Anime Girl are gone');
const voices = Object.fromEntries(looks.map((m) => [m[1], m[4] ?? null]));
assert.equal(DEFAULT_VOICE, '2680da81de8348a68e1f4dbaa79272f1');
assert.equal(voices.jarvis, 'e13fa398a7f445a685316a3de6089ce7');
// Regression: the old blob spoke with JARVIS's voice (the default was JARVIS's ID).
assert.equal(new Set([DEFAULT_VOICE, ...Object.values(voices).filter(Boolean)]).size, 7, 'every look has its own voice (the robots borrow the people\'s)');
for (const id of ROBOTS) assert.ok([voices.adrian, voices.sarah, voices.rita].includes(voices[id]), `${id} speaks in one of the people's Fish voices`);
assert.ok(!/config\.fishVoice/.test(side), 'a saved fishVoice (the old JARVIS default) is never used');
assert.equal(voices.sarah, '933563129e564b19a115bedd57b7406a');
assert.equal(voices.adrian, 'bf322df2096a46f18c579d0baa36f41d');
assert.equal(voices.rita, '84aadb575ed74e9aa44ba7ab8619d1a1');
assert.equal(voices.ultren, '06cfdb3653a4496983d6ad77f98cc184');
assert.equal(voices.glayos, 'ee885900b0874d12b1c3439d1e56cc95');
for (const [, id, label] of looks) assert.ok(guide.includes(`['${id}', '${label}']`), `the setup guide offers ${label}`);
// Each look greets you in its voice when picked, with the words Settings and the setup guide show.
{
  const obj = (text, name) => new Function(`return ${text.match(new RegExp(`const ${name} = (\\{[^}]*\\})`))[1]}`)();
  const said = obj(side, 'LOOK_GREETINGS');
  assert.deepEqual(Object.keys(said), looks.map((m) => m[1]), 'a greeting for every look');
  assert.deepEqual(obj(src('../../../panel/panel.js'), 'QUIPS'), said, 'Settings shows the spoken greeting');
  assert.deepEqual(obj(guide, 'LOOK_QUIPS'), said, 'the setup guide shows the spoken greeting');
  const set = side.slice(side.indexOf('function setLook('), side.indexOf('\n}\n', side.indexOf('function setLook(')));
  assert.match(set, /if \(changed && VOICE_ON\(\) && !busy\)/, 'only for a new look, with voice on, and not over a reply');
  assert.match(set, /v\.say\(LOOK_GREETINGS\[l\]\)/);
  // Each talks its own way, in the full prompt and in Lite mode, and the prompt names every look.
  assert.deepEqual(Object.keys(obj(side, 'LOOK_STYLE')), looks.map((m) => m[1]), 'a talking style for every look');
  assert.match(side, /Personality: \$\{LOOK_STYLE\[config\.look\] \?\? LOOK_STYLE\.jarvis\}/);
  assert.match(side, /style: LOOK_STYLE\[config\.look\]/);
  assert.match(side, /your name and your voice: \$\{LOOKS\.slice\(0, -1\)/);
}

// The characters draw at every size without throwing, inside their area, and the sprites are well formed.
const warns = [];
globalThis.window = { Jarvis: {} };
const warn = console.warn; console.warn = (m) => warns.push(m);
new Function(src('../../../jarvis/people.js'))();
console.warn = warn;
assert.deepEqual(warns, [], 'every sprite row is half or whole width');
const P = window.Jarvis.people;
const th = () => 0.5;
// ken: Ken Kai, on the About page (drawn the same way, though not a look you can pick).
for (const who of ['sarah', 'adrian', 'rita', 'ultren', 'glayos', 'ken']) for (const size of ['default', 'small', 'cursor']) for (const state of [{}, { mode: 'talk', voice: 0.9 }, { happy: 1 }, { open: 0 }, { dizzy: 1 }, { sleepy: 1 }, { act: 'hype', actA: 0.2 }, { act: 'upset', actA: 0.1 }]) {
  const cells = [];
  const k = { put: (x, y, l) => { assert.ok(Number.isInteger(x) && Number.isInteger(y) && l >= 0 && l <= 4, `${who} ${size} cell`); cells.push([x, y]); }, L: 4, th };
  const st = { t: 1, mode: null, voice: null, act: null, actA: 0, open: 1, look: [0.5, -0.3], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 0, sleepy: 0, mouth: null, brow: null, ...state };
  if (size === 'cursor') P[who].cursor(k, 50, 50, 46, 43, st); else P[who].body(k, 50, 50, size === 'small' ? 6.4 : 12.75, st);
  assert.ok(cells.length > 40, `${who} ${size} draws`);
  const span = Math.max(...cells.map(([x]) => x)) - Math.min(...cells.map(([x]) => x));
  assert.ok(span < (size === 'default' ? 40 : 24), `${who} ${size} stays its size (${span})`);
}
assert.ok(!looks.some((m) => m[1] === 'ken'), 'Ken is not a pickable look');

// The robots: full-colour pictures (jarvis/robots.js) that join the people, with a picture each, on every page.
{
  const loaded = [];
  globalThis.Image = class { set src(v) { loaded.push(v); this.naturalWidth = 496; this.naturalHeight = 512; queueMicrotask(() => this.onload()); } };
  new Function(src('../../../jarvis/robots.js'))();
  assert.deepEqual(window.Jarvis.robots, ROBOTS);
  assert.equal(P.sarah.image, undefined, 'the people stay pixel art');
  for (const id of ROBOTS) {
    assert.ok(P[id]?.image, `${id} is a picture look`);
    assert.ok(existsSync(fileURLToPath(new URL(`../../../jarvis/looks/${id}.png`, import.meta.url))), `${id} has its picture`);
  }
  const st = (s = {}) => ({ t: 1, mode: null, voice: null, act: null, actA: 0, look: [0, 0], vx: 0, sq: 0, dizzy: 0, sleepy: 0, ...s });
  assert.equal(P.max.place(100, 100, 130, st()), null, 'nothing until the picture loads');
  assert.equal(loaded[0], 'jarvis/looks/max.png', 'from beside the script');
  await new Promise((r) => setTimeout(r, 0));
  const at = P.max.place(100, 100, 130, st());
  assert.equal(at.h, 130); assert.ok(Math.abs(at.w - (130 * 496) / 512) < 1e-9, 'keeps its shape');
  assert.ok(Math.abs(at.x - 100) < 1e-9 && Math.abs(at.y - 100) < 2, 'centred where the kit asks');
  assert.deepEqual(at.src, [0, 0, 496, 512], 'the whole picture when its opaque box can\'t be read');
  // It moves: a lean into the way it goes (eased), a bounce with the voice, a squash on a boop.
  const moving = st({ vx: 400 });
  let rot = 0;
  for (let i = 0; i < 60; i++) rot = P.max.place(100, 100, 130, moving).rot;
  assert.ok(rot > 0.1, `leans into a move right (${rot})`);
  assert.ok(P.max.place(100, 100, 130, st({ mode: 'talk', voice: 1 })).ky > P.max.place(100, 100, 130, st()).ky, 'stretches up with a loud voice');
  const boop = P.max.place(100, 100, 130, st({ sq: 3 }));
  assert.ok(boop.kx > 1 && boop.ky < 1, 'squashes on a boop');
  // Cursor size: the outlined pixel arrow with its tip on the hotspot.
  const cells = new Map();
  P.max.arrow({ put: (x, y, l) => cells.set(`${x},${y}`, l), L: 4 }, 10, 20);
  assert.equal(cells.get('10,20'), 4, 'the tip is lit'); assert.equal(cells.get('9,20'), 0, 'and outlined');
  // The notch lens: head and shoulders filling the square.
  const calls = [];
  assert.ok(P.max.lens({ drawImage: (...a) => calls.push(a.slice(1)) }, 56));
  assert.deepEqual(calls, [[0, 0, 496, 496, 0, 0, 56, 56]]);
  for (const page of ['../../../desktop.html', '../../../panel/index.html', '../../../onboarding/index.html']) {
    const html = src(page);
    assert.ok(html.indexOf('people.js') > 0 && html.indexOf('robots.js') > html.indexOf('people.js'), `${page} loads robots.js after people.js (which sets Jarvis.people)`);
  }
  const notch = src('../../../jarvis/notch.js');
  assert.match(notch, /person\?\.image && person\.lens\(gctx, globe\.width\)/, 'the notch lens shows a robot\'s picture');
  const kit = src('../../../jarvis/10-dither.js');
  assert.match(kit, /if \(J\.image\) \{/, 'the kit places a robot\'s picture instead of drawing it on the grid');
  assert.match(kit, /if \(clear && pd && !imgBox && !performing/, 'and redraws it every frame (it moves all the time)');
  assert.match(kit, /\|\| drawn\(look\)\?\.image\) return;/, 'robots have their own hands: no pixel mitts');
  delete globalThis.Image;
}
// The panel's header shows the picked look's name (Max, Sarah, JARVIS…), from the state the sidecar sends.
{
  const panel = src('../../../panel/panel.js'), head = panel.slice(panel.indexOf('  function head()'), panel.indexOf('\n  }\n', panel.indexOf('  function head()')));
  assert.match(head, /\$\('title'\)\.textContent = state\.name \|\| 'Jarvis';/, 'the header names the look');
  assert.match(side, /looks: LOOKS\.map\(\(\[id, label\]\) => \[id, label\]\), name: lookName\(\)/, 'the panel state carries the look\'s name');
}
console.log('looks tests: passed');

// Regression: a selected stage canvas showed as a grey box around Jarvis (WebKit tints selected canvases).
assert.match(src('../../../desktop.html'), /canvas \{[^}]*-webkit-user-select: none; user-select: none;[^}]*\}/);

// Regression: after a drawing the Sidekick stopped following the cursor and hopped away from it instead.
{
  const agent = src('../../../jarvis/agent.js'), rel = agent.slice(agent.indexOf('async release()'), agent.indexOf('place: (x, y) =>'));
  assert.match(agent, /pen\.follow = !!station\.byCursor/, 'take() remembers whether it was following the cursor');
  assert.match(rel, /if \(pen\.follow && presence\.ptr\) station\.byCursor = presence\.ptr\.slice\(\)/, 'release() goes back to following');
}

// The bubbles, tags and step list draw with glass.js, so the overlay loads it before them.
{
  const page = src('../../../desktop.html'), at = (f) => page.indexOf(`jarvis/${f}`);
  assert.ok(at('glass.js') > 0 && at('glass.js') < at('agent.js') && at('glass.js') < at('agent-cards.js'), 'desktop.html loads glass.js before agent.js and agent-cards.js');
}

// Regression: the hands trailed behind the body when it moved fast (they sprang after screen points, not body ones).
{
  const kit = src('../../../jarvis/10-dither.js');
  assert.match(kit, /spring\(h\.o, tg\[0\] \* R, tg\[1\] \* R/, 'hands spring in the body\'s own space');
  assert.match(kit, /h\.y = m\.y \+ oy \+ h\.o\.y/, 'and ride its hop once');
  assert.match(kit, /lerp\(sx, bx \+ h\.o\.x, arms\)/, 'hands are drawn from where the body is drawn');
}

// Regression: the cheer (hype) stuttered on the characters: the kit's hop plus one of their own at another rate.
for (const who of ['sarah', 'adrian', 'rita', 'ultren', 'glayos']) {
  const tops = new Set();
  for (const actA of [0, 0.1, 0.2, 0.3, 0.45]) {
    let top = Infinity;
    const st = { t: 1, mode: null, voice: null, act: 'hype', actA, open: 1, look: [0, 0], vx: 0, sq: 0, wide: 0, dizzy: 0, happy: 1, sleepy: 0, mouth: null, brow: null };
    P[who].body({ put: (x, y) => { top = Math.min(top, y); }, L: 4, th }, 50, 50, 12.75, st);
    tops.add(top);
  }
  assert.equal(tops.size, 1, `${who} doesn't hop on its own while cheering (the kit moves it)`);
}

// JARVIS is the default look, and a saved look that's gone (the old blob, 'classic', or 'anime') becomes JARVIS.
assert.match(side, /const DEFAULT_LOOK = 'jarvis';/);
assert.match(side, /look: DEFAULT_LOOK, introDone/, 'a fresh install starts as JARVIS');
assert.match(side, /if \(!LOOKS\.some\(\(\[id\]\) => id === config\.look\)\) config\.look = DEFAULT_LOOK;/, 'a gone look falls back to JARVIS');
assert.ok(!/'anime'|Anime Girl/.test(side + guide + src('../../../panel/panel.js') + src('../../../jarvis/host.js') + src('../../../jarvis/people.js')), 'Anime Girl is gone');
assert.equal(window.Jarvis.people.anime, undefined);

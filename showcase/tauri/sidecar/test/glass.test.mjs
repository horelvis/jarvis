// Liquid Glass: the panel and the setup guide have the system's glass material behind them on macOS, and main.rs
// opens them with ?glass=1 so the page lets it show. The panel's material is cut to the same corner as panel.css's
// frame. The real panel/index.html + panel.js run in a linkedom DOM inside node:vm (its browser preview). No browser,
// no app. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const SHOWCASE = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, SHOWCASE), 'utf8');

// The panel page, opened with a query: does it mark <html class="glass">?
function panelGlass(search) {
  const w = parseHTML(read('panel/index.html').replace(/<script[\s\S]*?<\/script>/g, ''));
  const noop = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
  const enT = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? String(v[k]) : m)) : String(s));
  const page = {
    matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
    Jarvis: new Proxy(noop, { get: (o, k) => (k === 't' ? enT : noop) }),
    requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
    location: { search }, navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
    console: { log() {}, info() {}, warn() {}, error() {}, debug() {} },
    fetch: () => Promise.resolve({ json: () => ({ updates: [] }) }), CSS: { escape: (s) => String(s) },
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
  vm.runInContext(read('panel/panel.js'), vm.createContext(page));
  return w.document.documentElement.classList.contains('glass');
}
assert.equal(panelGlass(''), false, 'no native glass: the panel paints smoked glass of its own');
assert.equal(panelGlass('?glass=1'), true, '?glass=1: the panel lets the material show');

// main.rs: both windows get the material where there is one, and are told so in their URL.
const rs = read('tauri/src-tauri/src/main.rs');
assert.match(rs, /const GLASS_QUERY: &str = if cfg!\(target_os = "macos"\) \{ "glass=1" \} else \{ "" \};/, 'glass=1 only on macOS, the one place the material is always there and rounded');
assert.match(rs, /format!\("panel\/index\.html\?\{GLASS_QUERY\}"\)/, 'the panel is opened with it');
assert.match(rs, /\[if chat \{ "mode=chat" \} else \{ "" \}, GLASS_QUERY\]/, 'the guide too, beside mode=chat');
// macOS 26+: Apple's Liquid Glass (NSGlassEffectView, clear style) under the page; the HUD material only without it.
assert.match(rs, /AnyClass::get\(c"NSGlassEffectView"\)\.is_some\(\)/, 'Liquid Glass when the system has it');
assert.match(rs, /let _: \(\) = msg_send!\[glass, setStyle: STYLE_CLEAR\];/, 'its clear style, as in the design');
assert.match(rs, /stringWithUTF8String: c"NSAppearanceNameDarkAqua"[^]{0,300}msg_send!\[glass, setAppearance: dark\]/, 'always its dark look, for the light text');
assert.match(rs, /if liquid_glass_available\(\) \{ b \} else \{ b\.effects\(glass_effects\(PANEL_RADIUS\)\) \}/, 'the panel: Liquid Glass, else the HUD material');
assert.match(rs, /if liquid_glass_available\(\) \{\s*add_liquid_glass\(&w, PANEL_RADIUS\);/, 'the panel gets Liquid Glass cut to its corner');
assert.match(rs, /b = b\.transparent\(true\);\s*if !liquid_glass_available\(\) \{\s*b = b\.effects\(glass_effects\(0\.0\)\);/, 'the guide: the HUD material only without Liquid Glass');
assert.match(rs, /if liquid_glass_available\(\) \{\s*add_liquid_glass\(&w, 0\.0\);/, 'the guide gets Liquid Glass');

// The material's corner is the frame's: a different radius would show a blurred sliver outside the rounded frame.
const radius = Number(/const PANEL_RADIUS: f64 = ([\d.]+);/.exec(rs)?.[1]);
const frameR = Number(/--frame-r:\s*([\d.]+)px/.exec(read('panel/panel.css'))?.[1]);
assert.ok(radius > 0, 'PANEL_RADIUS is set');
assert.equal(frameR, radius, 'panel.css --frame-r matches PANEL_RADIUS');
assert.match(read('panel/panel.css'), /\.frame \{[^}]*border-radius: var\(--frame-r\)/, 'and the frame uses it');

console.log('glass tests: passed');
process.exit(0); // the panel's own timers (the Home page's clock) would keep it running

// The interface language (i18n.mjs, jarvis/i18n.js): the English text is the key, a catalog per language holds the
// translations, 'auto' follows the computer's languages, and JARVIS_UI_LANG overrides it (this runner pins English).
// Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGS, UI_LANGS, dirOf, langMessage, osLanguages, parseAppleLanguages, resolveLang, translator } from '../i18n.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (p) => fs.readFileSync(path.join(here, p), 'utf8');

// t(): the translation, else the English itself; {name} placeholders filled, unknown ones left as written.
{
  const es = translator('es', { es: { 'Open Panel…': 'Abrir panel…', 'Ask {name}': 'Preguntar a {name}' } });
  assert.equal(es('Open Panel…'), 'Abrir panel…');
  assert.equal(es('Ask {name}', { name: 'Max' }), 'Preguntar a Max');
  assert.equal(es('Not translated yet'), 'Not translated yet', 'untranslated stays English');
  assert.equal(es('Hi {who}', {}), 'Hi {who}', 'a missing value leaves the placeholder');
  const en = translator('en', {});
  assert.equal(en('Ask {name}', { name: 'Luna' }), 'Ask Luna', 'English fills placeholders too');
  assert.equal(translator('xx', {})('Hello'), 'Hello', 'a language with no catalog is English');
}

// The language in use: a fixed choice wins; 'auto' takes the first of the computer's languages that has a
// catalog (or is English); nothing usable is English; JARVIS_UI_LANG overrides everything.
{
  const cat = { es: {} };
  assert.equal(resolveLang('es', ['en-US'], {}, cat), 'es');
  assert.equal(resolveLang('en', ['es-ES'], {}, cat), 'en');
  assert.equal(resolveLang('auto', ['es-ES', 'en-US'], {}, cat), 'es', 'auto follows the first language');
  assert.equal(resolveLang('auto', ['fr-FR', 'es_MX', 'en'], {}, cat), 'es', 'skips one with no catalog');
  assert.equal(resolveLang('auto', ['fr-FR', 'de-DE'], {}, cat), 'en', 'none usable: English');
  assert.equal(resolveLang('auto', ['en-GB', 'es-ES'], {}, cat), 'en', 'English first stays English');
  assert.equal(resolveLang(undefined, [], {}, cat), 'en');
  assert.equal(resolveLang('fr', ['es-ES'], {}, cat), 'es', 'an unknown saved choice acts as auto');
  assert.equal(resolveLang('es', ['es-ES'], { JARVIS_UI_LANG: 'en' }, cat), 'en', 'the env override wins');
  assert.equal(resolveLang('auto', ['en-US'], { JARVIS_UI_LANG: 'es' }, cat), 'es');
  assert.equal(resolveLang('auto', ['es-ES'], { JARVIS_UI_LANG: 'zz' }, cat), 'es', 'an unusable override is ignored');
}

// macOS's preferred languages, as `defaults read -g AppleLanguages` prints them.
assert.deepEqual(parseAppleLanguages('(\n    "es-ES",\n    "en-ES"\n)\n'), ['es-ES', 'en-ES']);
assert.deepEqual(parseAppleLanguages('(\n    en,\n    "zh-Hans-CN"\n)'), ['en', 'zh-Hans-CN']);
assert.deepEqual(parseAppleLanguages(''), []);

// What the pages get: the language, its direction and its catalog.
assert.equal(dirOf('ar'), 'rtl'); assert.equal(dirOf('he'), 'rtl'); assert.equal(dirOf('es'), 'ltr');
assert.deepEqual(langMessage('es', { es: { A: 'B' } }), { kind: 'lang', lang: 'es', dir: 'ltr', strings: { A: 'B' } });
assert.deepEqual(langMessage('en', { es: { A: 'B' } }), { kind: 'lang', lang: 'en', dir: 'ltr', strings: {} });

// The choices the panel offers: Automatic, English and every language with a catalog, each in its own language.
assert.deepEqual(UI_LANGS.map(([id]) => id), ['auto', 'en', ...Object.keys(CATALOGS)]);
assert.ok(UI_LANGS.some(([id, label]) => id === 'es' && label === 'Español'));

// Every key of every catalog is a t(...) string in the source, with the same placeholders, so a catalog never holds a
// string nobody shows, and a translation never drops or invents a {value}.
{
  const files = [
    ...fs.readdirSync(path.join(here, '..')).filter((f) => f.endsWith('.mjs')).map((f) => path.join('..', f)),
    '../../../jarvis/host.js', '../../../jarvis/i18n.js', '../../../panel/panel.js', '../../../onboarding/onboarding.js',
  ];
  const used = new Set();
  const lit = /\bt\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g;
  for (const f of files) for (const m of src(f).matchAll(lit)) used.add(m[2].replace(/\\(['"`\\])/g, '$1'));
  // Static HTML marked data-t (Jarvis.translateDom): its text and its data-t-* attributes are keys too.
  for (const page of ['../../../panel/index.html', '../../../onboarding/index.html']) {
    const html = src(page);
    for (const m of html.matchAll(/<(\w+)[^>]*\bdata-t(?:=""|\b)(?![-\w])[^>]*>([^<]+)</g)) used.add(m[2].trim().replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"'));
    for (const m of html.matchAll(/\b(?:placeholder|aria-label|title)="([^"]+)"[^>]*\bdata-t-(?:placeholder|aria-label|title)\b|\bdata-t-(?:placeholder|aria-label|title)\b[^>]*\b(?:placeholder|aria-label|title)="([^"]+)"/g)) used.add((m[1] ?? m[2]).replace(/&amp;/g, '&'));
  }
  // The side menu's page names live in the panel's HTML; relabelNav translates them from there.
  for (const m of src('../../../panel/index.html').matchAll(/class="px navi"[^>]*>([^<]+)</g)) used.add(m[1].replace(/&#39;|&apos;/g, "'"));
  const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const [lang, cat] of Object.entries(CATALOGS)) for (const [key, value] of Object.entries(cat)) {
    assert.ok(used.has(key), `${lang}.json: "${key}" isn't a t(...) string anywhere`);
    assert.equal(holes(value), holes(key), `${lang}.json: "${key}" keeps its placeholders`);
    assert.ok(String(value).trim(), `${lang}.json: "${key}" has a translation`);
  }
}

// The page helper: Jarvis.t with the catalog the sidecar sent, and <html lang dir> set from it.
{
  const html = { lang: 'en', dir: '' };
  const seen = [];
  globalThis.window = { Jarvis: {} };
  globalThis.document = { documentElement: html };
  new Function(src('../../../jarvis/i18n.js'))();
  const J = window.Jarvis;
  assert.equal(J.t('Listening…'), 'Listening…', 'English before anything arrives');
  J.onLang((l) => seen.push(l));
  J.setLang({ kind: 'lang', lang: 'es', dir: 'ltr', strings: { 'Listening…': 'Escuchando…', 'Ask {name}': 'Preguntar a {name}' } });
  assert.equal(J.t('Listening…'), 'Escuchando…');
  assert.equal(J.t('Ask {name}', { name: 'Ada' }), 'Preguntar a Ada');
  assert.equal(J.lang(), 'es');
  assert.deepEqual(html, { lang: 'es', dir: 'ltr' });
  assert.deepEqual(seen, ['es'], 'pages hear the change, to redraw');
  J.setLang({ kind: 'lang', lang: 'en', dir: 'ltr', strings: {} });
  assert.equal(J.t('Listening…'), 'Listening…', 'back to English');
  delete globalThis.window; delete globalThis.document;
}

// Every page loads the helper before the scripts that use it; this runner keeps tests in English.
for (const [page, before] of [['../../../desktop.html', 'jarvis/host.js'], ['../../../panel/index.html', 'panel.js'], ['../../../onboarding/index.html', 'onboarding.js']]) {
  const html = src(page), at = html.indexOf('i18n.js');
  assert.ok(at > 0 && at < html.indexOf(before), `${page} loads i18n.js before ${before}`);
}
assert.match(src('run.mjs'), /JARVIS_UI_LANG: 'en'/, 'tests run in English whatever the machine\'s language');

// The sidecar: the setting, its default, and the language sent to every page (and again when it changes).
{
  const side = src('../sidekick.mjs');
  assert.match(side, /uiLang: 'auto'/, 'Automatic by default');
  assert.match(side, /ui\(langMessage\(uiLang\(\)\)\)/, 'the overlay gets it');
  assert.match(side, /ob\(langMessage\(uiLang\(\)\)\)/, 'the setup guide gets it');
  assert.match(side, /send\(\{ type: 'panel', msg: langMessage\(uiLang\(\)\) \}\)/, 'the panel gets it');
  assert.match(side, /\/\^uilang:\(\\w\+\)\$\//, 'the panel can change it');
}
// The first slice in Spanish: the tray menu, the panel's page names and General page (with the new picker), and the
// overlay's "Listening…". Every one has a translation, and the code passes it through t().
{
  const SLICE = {
    menu: ['Not signed in', '{name} is working…', 'Signing in to {provider}…', 'Open Panel…', 'Show {name}', 'Ask {name}…', 'Ask About an Area…', 'Stop', 'Save Diagnostics…', 'Quit Jarvis'],
    nav: ['Home', 'Memory', 'Abilities', 'Model', 'Appearance', 'Speaking', 'Listening', 'Shortcuts', 'General', 'Second brain', "What's new"],
    general: ['General', 'What I may do, and when I start.', 'Sound effects', 'Where I appear', 'Beside your cursor, or from the top of the screen.', 'Beside the cursor', 'Capsule', 'Notch',
      'Everything beside your cursor, as usual.', 'Everything in the notch, widening sideways.', 'Everything in a capsule that drops from the notch.', 'Everything in a capsule at the top of the screen.',
      'Game mode', 'In a fullscreen game, I move to a panel at the edge of the screen.', 'Allow file edits and commands', 'Change files and run commands', 'Skip Allow prompts',
      'Go ahead without asking first. Blocked steps stay blocked.', 'Learn skills', 'After a long task that worked, I keep the how-to for next time.', 'Open at login', 'Sync memory',
      'Share reminders and memory with your other computer', 'Not syncing: {error}', 'Via {folder}', 'Sync anyway', 'Sync anyway, removing those items on every computer', 'Stop syncing memory',
      'Set up', 'Set up memory sync', 'Help', 'Setup guide', 'Show logs', 'Save diagnostics', 'Save a diagnostics file to send when something goes wrong', 'Copy last error',
      'Interface language', 'Menus, this panel and the setup guide. What I say aloud follows the language you speak.', 'Automatic', 'Automatic follows your computer: now {lang}.'],
    overlay: ['Listening…', 'Listening… tap again to send'],
  };
  const es = translator('es');
  const SAME = new Set(['General']); // written the same in Spanish
  for (const [part, keys] of Object.entries(SLICE)) for (const k of keys) {
    if (SAME.has(k)) assert.ok(Object.hasOwn(CATALOGS.es, k), `${part}: "${k}" is in the Spanish catalog`);
    else assert.notEqual(es(k), k, `${part}: "${k}" has a Spanish translation`);
  }
  assert.equal(es('Show {name}', { name: 'Max' }), 'Mostrar a Max');
  assert.equal(es('Open Panel…'), 'Abrir panel…');
  assert.equal(es('Listening…'), 'Escuchando…');
  // The code says them through t().
  const side = src('../sidekick.mjs'), menu = side.slice(side.indexOf('function menu() {'), side.indexOf('\n}\n', side.indexOf('function menu() {')));
  for (const k of ['Open Panel…', 'Ask About an Area…', 'Save Diagnostics…', 'Quit Jarvis', 'Not signed in']) assert.ok(menu.includes(`t('${k}')`), `the menu says "${k}" through t()`);
  assert.match(menu, /t\('Show \{name\}', \{ name: lookName\(\) \}\)/);
  const panel = src('../../../panel/panel.js'), general = panel.slice(panel.indexOf('  function generalPage() {'), panel.indexOf('  // ---------------------------------------------------------------- Second brain'));
  for (const k of SLICE.general) assert.ok(general.includes(`t('${k.replace(/'/g, "\\'")}'`) || general.includes(`t("${k}"`), `the General page says "${k}" through t()`);
  assert.match(general, /picks\(t\('Interface language'\), state\.uiLangs\.map/, 'the Interface language picker');
  assert.match(general, /act\(`uilang:\$\{x\}`\)/);
  assert.match(panel, /b\.dataset\.en/, 'page names keep their English key and redraw in the language');
  const host = src('../../../jarvis/host.js');
  assert.match(host, /Jarvis\.t\('Listening… tap again to send'\) : Jarvis\.t\('Listening…'\)/);
}
// Review follow-ups.
// The computer's languages: macOS asks for its list; when that fails or says nothing, the environment's locale; other
// systems read the environment (C and POSIX mean "no language"); it never throws.
{
  const env = { LANG: 'es_ES.UTF-8', LC_ALL: 'C' };
  const ok = (out) => (cmd, args, opts, cb) => { assert.equal(cmd, '/usr/bin/defaults'); assert.deepEqual(args, ['read', '-g', 'AppleLanguages']); cb(null, out); };
  assert.deepEqual(await osLanguages({ platform: 'darwin', env, run: ok('(\n    "fr-FR",\n    "en-US"\n)\n') }), ['fr-FR', 'en-US']);
  const fromEnv = await osLanguages({ platform: 'darwin', env, run: (c, a, o, cb) => cb(new Error('no defaults')) });
  assert.equal(fromEnv[0], 'es_ES.UTF-8', 'macOS failing: the environment');
  assert.ok(!fromEnv.includes('C'), 'C is no language');
  assert.equal((await osLanguages({ platform: 'darwin', env, run: ok('') }))[0], 'es_ES.UTF-8', 'macOS saying nothing: the environment');
  assert.equal((await osLanguages({ platform: 'linux', env: { LANG: 'POSIX', LC_MESSAGES: 'de_DE.UTF-8' } }))[0], 'de_DE.UTF-8');
  const thrown = await osLanguages({ platform: 'darwin', env, run: () => { throw new Error('spawn EACCES'); } });
  assert.equal(thrown[0], 'es_ES.UTF-8', 'never throws');
}
// Only a catalog's own entries count: a name like "constructor" is no language and no translation.
{
  assert.equal(resolveLang('auto', ['es-ES'], { JARVIS_UI_LANG: 'constructor' }), 'es', 'not a language');
  assert.equal(resolveLang('toString', ['en-US'], {}), 'en');
  assert.equal(resolveLang('auto', ['constructor', 'es'], {}), 'es');
  assert.equal(translator('es')('constructor'), 'constructor', 'not a translation');
  assert.equal(translator('constructor')('Open Panel…'), 'Open Panel…');
  assert.deepEqual(langMessage('constructor').strings, {});
}
// A failure reading the languages is logged, not swallowed.
assert.match(src('../sidekick.mjs'), /osLanguages\(\)\.then\([^\n]*\.catch\(\(e\) => logLine\('ui_lang_error', \{ error: String\(e\?\.message \?\? e\) \}\)\)/);
// Second round of review follow-ups.
{
  // An empty catalog value falls back to the English instead of showing "null".
  assert.equal(translator('es', { es: { A: null, B: undefined } })('A'), 'A');
  assert.equal(translator('es', { es: { 'A {x}': null } })('A {x}', { x: 1 }), 'A 1', 'an empty value with placeholders: the English, filled');
  // Linux's LANGUAGE list (most wanted first, colon-separated) comes before LANG.
  assert.deepEqual((await osLanguages({ platform: 'linux', env: { LANGUAGE: 'es:en', LANG: 'de_DE.UTF-8' } })).slice(0, 3), ['es', 'en', 'de_DE.UTF-8']);
  // Catalogs per surface (panel, setup guide), merged into one per language.
  assert.ok(src('../i18n.mjs').includes("./locales/es.panel.json") && src('../i18n.mjs').includes("./locales/es.guide.json"));
  // Automatic's hint names what Automatic would pick (the computer's language), whatever is chosen now.
  const side = src('../sidekick.mjs');
  assert.match(side, /uiLangAuto: resolveLang\('auto', osLangs\)/, 'Automatic as it would resolve here (JARVIS_UI_LANG included, so tests are the same on every machine)');
  const panel = src('../../../panel/panel.js');
  assert.match(panel, /t\('Automatic follows your computer: now \{lang\}\.', \{ lang: langName\(state\.uiLangAuto\) \}\)/);
  // The picker promises only what's translated.
  assert.ok(panel.includes("t('Menus, this panel and the setup guide. What I say aloud follows the language you speak.')"));
}
// The page helper: inherited names are no translation, an empty value is English, and static HTML marked data-t is
// translated (text and data-t-* attributes), keeping its English to translate again on the next change.
{
  const mk = (text, attrs = {}) => {
    const el = { textContent: text, dataset: {}, attrs: { ...attrs }, getAttribute(n) { return this.attrs[n] ?? null; }, setAttribute(n, v) { this.attrs[n] = String(v); }, hasAttribute(n) { return n in this.attrs; } };
    return el;
  };
  const a = mk('Let’s go', { 'data-t': '' }), b = mk('', { 'data-t-placeholder': '', placeholder: 'Your name', 'data-t-aria-label': '', 'aria-label': 'Name' });
  const root = { querySelectorAll: (sel) => (sel.includes('[data-t]') || sel.includes('data-t-') ? [a, b] : []) };
  globalThis.window = { Jarvis: {} };
  globalThis.document = { documentElement: {}, querySelectorAll: root.querySelectorAll };
  new Function(src('../../../jarvis/i18n.js'))();
  const J = window.Jarvis;
  J.setLang({ kind: 'lang', lang: 'es', dir: 'ltr', strings: { 'Let’s go': '¡Vamos!', 'Your name': 'Tu nombre', Name: 'Nombre', Empty: null } });
  assert.equal(J.t('constructor'), 'constructor', 'inherited names are no translation');
  assert.equal(J.t('toString'), 'toString');
  assert.equal(J.t('Empty'), 'Empty', 'an empty value is English');
  J.translateDom(root);
  assert.equal(a.textContent, '¡Vamos!');
  assert.equal(b.attrs.placeholder, 'Tu nombre'); assert.equal(b.attrs['aria-label'], 'Nombre');
  J.setLang({ kind: 'lang', lang: 'en', dir: 'ltr', strings: {} });
  J.translateDom(root);
  assert.equal(a.textContent, 'Let’s go', 'back to English from the kept key');
  assert.equal(b.attrs.placeholder, 'Your name');
  delete globalThis.window; delete globalThis.document;
}
// LANGUAGE is GNU's: ignored when the locale is C or POSIX, and its entries are trimmed.
assert.equal((await osLanguages({ platform: 'linux', env: { LANGUAGE: 'es:en', LC_ALL: 'C', LANG: 'en_US.UTF-8' } }))[0], 'en_US.UTF-8', 'LANGUAGE ignored under C');
assert.deepEqual((await osLanguages({ platform: 'linux', env: { LANGUAGE: ' es : fr ', LANG: 'de_DE' } })).slice(0, 2), ['es', 'fr']);
// Coverage: every t('…') the panel, the setup guide, the overlay and the sidecar say has a Spanish translation (a new
// string with none would stay English in a Spanish interface without anyone noticing).
{
  const lit = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
  for (const f of ['../../../panel/panel.js', '../../../onboarding/onboarding.js', '../../../jarvis/host.js', '../sidekick.mjs']) {
    const missing = [...new Set([...src(f).matchAll(lit)].map((m) => m[2].replace(/\\(['"`\\])/g, '$1')))].filter((k) => !Object.hasOwn(CATALOGS.es, k));
    assert.deepEqual(missing, [], `${f}: t() strings with no Spanish translation`);
  }
  // And the static text the pages' HTML marks data-t (and its data-t-* attributes).
  for (const f of ['../../../panel/index.html', '../../../onboarding/index.html']) {
    const html = src(f), keys = new Set();
    const unescape = (x) => x.trim().replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
    for (const m of html.matchAll(/<(\w+)[^>]*\bdata-t(?:=""|\b)(?![-\w])[^>]*>([^<]+)</g)) keys.add(unescape(m[2]));
    for (const m of html.matchAll(/\b(?:placeholder|aria-label|title)="([^"]+)"[^>]*\bdata-t-(?:placeholder|aria-label|title)\b|\bdata-t-(?:placeholder|aria-label|title)\b[^>]*\b(?:placeholder|aria-label|title)="([^"]+)"/g)) keys.add(unescape(m[1] ?? m[2]));
    const missing = [...keys].filter((k) => !Object.hasOwn(CATALOGS.es, k));
    assert.deepEqual(missing, [], `${f}: data-t text with no Spanish translation`);
  }
}
console.log('i18n tests: passed');

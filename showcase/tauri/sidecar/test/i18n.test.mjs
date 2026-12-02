// The interface language (i18n.mjs, jarvis/i18n.js): the English text is the key, a catalog per language holds the
// translations, 'auto' follows the computer's languages, and JARVIS_UI_LANG overrides it (this runner pins English).
// Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGS, UI_LANGS, dirOf, langMessage, parseAppleLanguages, resolveLang, translator } from '../i18n.mjs';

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
console.log('i18n tests: passed');

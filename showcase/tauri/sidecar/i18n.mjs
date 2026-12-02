// The interface language: menus, the panel, the setup guide, the overlay and Jarvis's fixed lines. The English text is
// the key: t('Open Panel…') is the active language's translation of it, or the English itself while there's none, so
// strings are wrapped one by one and nothing breaks in between. {name} placeholders are filled from t's second
// argument. One catalog per language in locales/<lang>.json (English has none). What Jarvis says in its own words
// follows the language you talk in (speechLang), not this.
import { execFile } from 'node:child_process';
import es from './locales/es.json' with { type: 'json' };
// One file per surface, merged per language (so the panel's and the setup guide's translations can be edited apart).
import esPanel from './locales/es.panel.json' with { type: 'json' };
import esGuide from './locales/es.guide.json' with { type: 'json' };

export const CATALOGS = { es: { ...es, ...esPanel, ...esGuide } };
// The choices in Settings, each named in its own language.
const NAMES = { en: 'English', es: 'Español' };
export const UI_LANGS = [['auto', 'Automatic'], ['en', NAMES.en], ...Object.keys(CATALOGS).map((id) => [id, NAMES[id] ?? id])];
const RTL = new Set(['ar', 'he', 'fa', 'ur']);
export const dirOf = (lang) => (RTL.has(lang) ? 'rtl' : 'ltr');

const base = (tag) => String(tag ?? '').toLowerCase().split(/[-_.@]/)[0];
// Only a catalog's own entries count: a name like "constructor" is no language and no translation.
const own = (obj, key) => !!obj && Object.hasOwn(obj, key);
const usable = (lang, catalogs) => lang === 'en' || own(catalogs, lang);

/** The language in use: JARVIS_UI_LANG if it's usable, else the saved choice, else (for 'auto' or an unknown choice)
 * the first of the computer's languages that has a catalog or is English, else English. */
export function resolveLang(setting, osLangs = [], env = process.env, catalogs = CATALOGS) {
  const forced = base(env?.JARVIS_UI_LANG);
  if (forced && usable(forced, catalogs)) return forced;
  if (setting && setting !== 'auto' && usable(setting, catalogs)) return setting;
  for (const tag of osLangs) { const b = base(tag); if (usable(b, catalogs)) return b; }
  return 'en';
}

const fill = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : String(s));
/** t for a language: (text, vars) → the translation (or text), placeholders filled. */
export const translator = (lang, catalogs = CATALOGS) => {
  const cat = own(catalogs, lang) ? catalogs[lang] : null;
  return (text, vars) => fill(cat && own(cat, text) && cat[text] != null ? cat[text] : text, vars); // an empty value is English
};

/** What a page needs to show itself in the language: sent as { type: 'ui' | 'panel' | 'onboard', msg }. */
export const langMessage = (lang, catalogs = CATALOGS) => ({ kind: 'lang', lang, dir: dirOf(lang), strings: own(catalogs, lang) ? catalogs[lang] : {} });

/** macOS's `defaults read -g AppleLanguages`: a plist array, one language per line. */
export const parseAppleLanguages = (out) => [...String(out ?? '').matchAll(/^\s*"?([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)"?,?\s*$/gm)].map((m) => m[1]);

/** The computer's preferred languages, most wanted first. Never throws; [] when it can't tell. */
export function osLanguages({ platform = process.platform, env = process.env, run = execFile } = {}) {
  // LANGUAGE (GNU): a colon-separated list, most wanted first, then the locale variables. Like gettext, LANGUAGE is
  // ignored when the locale itself is C or POSIX.
  const plain = (x) => x === 'C' || x === 'POSIX';
  const fromEnv = () => {
    const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG;
    const list = plain(locale) ? [] : String(env.LANGUAGE ?? '').split(':').map((x) => x.trim());
    return [...list, env.LC_ALL, env.LC_MESSAGES, env.LANG, Intl.DateTimeFormat().resolvedOptions().locale].filter((x) => x && !plain(x));
  };
  if (platform !== 'darwin') return Promise.resolve(fromEnv());
  // The app ships no localizations, so the system's own locale APIs answer English here: ask for the list itself.
  return new Promise((resolve) => {
    try {
      run('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { timeout: 3000 }, (err, out) => {
        const list = err ? [] : parseAppleLanguages(out);
        resolve(list.length ? list : fromEnv());
      });
    } catch { resolve(fromEnv()); } // couldn't even start it
  });
}

// The interface language on a page (the sidecar's i18n.mjs decides it and sends { kind: 'lang', lang, dir, strings }).
// Jarvis.t('Listening…') is the translation, or the English itself; {name} placeholders are filled from its second
// argument. Jarvis.setLang also sets <html lang dir>, and pages listen with Jarvis.onLang to redraw.
(() => {
  const J = (window.Jarvis = window.Jarvis || {});
  let strings = {}, lang = 'en';
  const listeners = [];
  const fill = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : String(s));
  J.t = (text, vars) => fill(strings[text] ?? text, vars);
  J.lang = () => lang;
  J.onLang = (fn) => { listeners.push(fn); };
  J.setLang = (m) => {
    strings = (m && m.strings) || {};
    lang = (m && m.lang) || 'en';
    const html = document.documentElement;
    html.lang = lang;
    html.dir = (m && m.dir) || 'ltr';
    for (const fn of listeners) { try { fn(lang); } catch (e) { console.error('lang', e); } }
  };
})();

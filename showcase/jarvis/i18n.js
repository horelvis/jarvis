// The interface language on a page (the sidecar's i18n.mjs decides it and sends { kind: 'lang', lang, dir, strings }).
// Jarvis.t('Listening…') is the translation, or the English itself; {name} placeholders are filled from its second
// argument. Jarvis.setLang also sets <html lang dir>, and pages listen with Jarvis.onLang to redraw.
(() => {
  const J = (window.Jarvis = window.Jarvis || {});
  let strings = {}, lang = 'en';
  const listeners = [];
  const fill = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)) : String(s));
  // Only the catalog's own entries count ("constructor" is no translation), and an empty one is English.
  J.t = (text, vars) => fill(Object.hasOwn(strings, text) && strings[text] != null ? strings[text] : text, vars);
  J.lang = () => lang;
  J.onLang = (fn) => { listeners.push(fn); };
  // Static text in a page's HTML: an element marked data-t has its text translated, and data-t-placeholder,
  // data-t-aria-label or data-t-title its attribute. Each keeps its English (data-en*) to translate again later.
  const ATTRS = ['placeholder', 'aria-label', 'title'];
  J.translateDom = (root = document) => {
    for (const el of root.querySelectorAll('[data-t], [data-t-placeholder], [data-t-aria-label], [data-t-title]')) {
      if (el.hasAttribute('data-t')) {
        if (el.dataset.en == null) el.dataset.en = el.textContent.trim();
        el.textContent = J.t(el.dataset.en);
      }
      for (const a of ATTRS) {
        if (!el.hasAttribute(`data-t-${a}`)) continue;
        const key = `en${a[0].toUpperCase()}${a.slice(1).replace(/-(\w)/g, (m, c) => c.toUpperCase())}`;
        if (el.dataset[key] == null) el.dataset[key] = el.getAttribute(a) ?? '';
        el.setAttribute(a, J.t(el.dataset[key]));
      }
    }
  };
  J.setLang = (m) => {
    strings = (m && m.strings) || {};
    lang = (m && m.lang) || 'en';
    const html = document.documentElement;
    html.lang = lang;
    html.dir = (m && m.dir) || 'ltr';
    for (const fn of listeners) { try { fn(lang); } catch (e) { console.error('lang', e); } }
  };
})();

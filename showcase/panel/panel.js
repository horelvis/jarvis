// The panel that opens from the menu bar or tray icon: a sidebar of pages. Home (what's going on) and Memory,
// then a page per group of settings: Model, Appearance, Speaking, Listening, Shortcuts, General, Second brain, and What's new.
// The sidecar owns every value: it sends the whole state when the panel opens and after each change, and the
// panel sends back the same actions the menu used ({type:'menu', id}). Opened in a plain browser it shows a
// labelled preview with sample data instead.
(() => {
  'use strict';
  // The window has the system's glass material behind it (main.rs opens it with ?glass=1): the page lets it show.
  if (new URLSearchParams(location.search).has('glass')) document.documentElement.classList.add('glass');
  const $ = (id) => document.getElementById(id);
  const TAURI = window.__TAURI__?.core?.invoke;
  const invoke = TAURI ?? preview();
  const send = (msg) => invoke('sidecar_send', { msg }).catch(() => {});
  const hide = () => invoke('panel_hide').catch(() => {});
  // An action from the menu's list. away: it happens on the desktop, so the panel steps aside first.
  const act = (id, away = false) => { if (away) hide(); send({ type: 'menu', id }); };

  let state = null, tab = 'home', deferred = false;
  // What's open in the panel itself: a key field (provider id, 'fish' or 'gemini'), the row action waiting for its
  // Confirm, each long list's page (pg) and how many rows fit on one (per, measured), Memory's tab and its search.
  const ui = { report: null, key: null, kind: {}, arm: null, add: { label: '', url: '', key: '', images: false }, addSent: null, pg: {}, per: {}, base: {}, rec: null, mtab: 'facts', tabs: {}, q: '', bindShown: new Set() };
  let armTimer = 0;
  const disarm = () => { clearTimeout(armTimer); if (ui.arm) { ui.arm = null; return true; } return false; };

  // The interface language (jarvis/i18n.js): t('Home') is its translation, or the English itself.
  const t = (text, vars) => (window.Jarvis && Jarvis.t ? Jarvis.t(text, vars) : String(text));
  // The page names in the side menu are in the page's HTML: each keeps its English as a key and is redrawn in the language.
  const relabelNav = () => {
    for (const b of document.querySelectorAll('.navi')) {
      const n = b.firstChild;
      if (!n || n.nodeType !== 3) continue;
      if (!b.dataset.en) b.dataset.en = n.textContent;
      n.textContent = t(b.dataset.en);
    }
  };
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'on') for (const [ev, f] of Object.entries(v)) n.addEventListener(ev, f);
      else if (k.startsWith('aria-') || k === 'role' || k.startsWith('data-')) n.setAttribute(k, String(v));
      else n[k] = v;
    }
    n.append(...kids.flat().filter((c) => c != null && c !== false));
    return n;
  };
  const btn = (label, onclick, { kind = 'ghost', k, disabled, wide, aria, title } = {}) =>
    el('button', { className: `px btn ${kind}${wide ? ' wide' : ''}`, type: 'button', textContent: label, disabled, title, 'data-k': k, 'aria-label': aria, on: { click: onclick } });
  const link = (label, onclick, { k, danger, aria, disabled } = {}) =>
    el('button', { className: `link${danger ? ' danger' : ''}`, type: 'button', textContent: label, 'data-k': k, 'aria-label': aria, disabled, on: { click: onclick } });
  // A row's action, played out: the row steps out, then the action goes. Re-rendering brings the list in line.
  // A block opening in place grows into its room and fades in; closing, the reverse. Marked with data-anim (its id).
  const shown = (n) => !n.hidden && n.getClientRects().length > 0;
  function grow(n, open) {
    if (REDUCED.matches || !shown(n)) return Promise.resolve();
    const h = n.offsetHeight, gap = parseFloat(getComputedStyle(n.parentElement).rowGap) || 0;
    n.classList.remove('appear', 'vanish'); void n.offsetWidth; n.classList.add(open ? 'appear' : 'vanish');
    const shut = { height: '0px', marginTop: `${-gap}px` }, full = { height: `${h}px`, marginTop: '0px' };
    n.style.overflow = 'hidden';
    return n.animate(open ? [shut, full] : [full, shut], { duration: open ? 200 : 160, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: open ? 'none' : 'forwards' })
      .finished.catch(() => {}).then(() => { n.style.overflow = ''; if (open) n.classList.remove('appear'); });
  }
  // Closes the open block `id` (animated), then runs then().
  const shutBlock = (id, then) => { const n = document.querySelector(`.pane [data-anim="${CSS.escape(id)}"]`); return n && shown(n) ? grow(n, false).then(then) : then(); };
  // The key field under a row: opens (closing another first), or closes if it's the one open.
  function toggleKey(id) {
    const prev = ui.key;
    if (prev === id) return closeKey();
    const open = () => { ui.key = id; render(`key-${id}`); };
    return prev ? shutBlock(`key-${prev}`, open) : open();
  }
  function closeKey() {
    const id = ui.key;
    if (!id) return;
    shutBlock(`key-${id}`, () => { if (ui.key === id) { ui.key = null; render(`addkey:${id}`); } });
  }
  // A row being removed dissolves out, then leaves the list at once (the rows below step up as it goes, so no empty
  // gap waits for the sidecar). Until the new state drops it, every redraw keeps it out, so it never blinks back; if
  // the removal didn't happen after a few seconds, it returns.
  const gone = new Map(); // the row's action key → when to give up on it
  const rowOf = (k) => document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`)?.closest('li');
  const keepGone = () => { for (const [k, until] of gone) { if (Date.now() > until) gone.delete(k); else rowOf(k)?.classList.add('gone'); } };
  const leave = (from, id) => {
    const k = from.dataset.k, row = from.closest('li');
    if (k) gone.set(k, Date.now() + 4000);
    row?.classList.add('leaving');
    setTimeout(() => { row?.classList.add('gone'); act(id); }, REDUCED.matches ? 0 : 190);
    setTimeout(() => { if (k && gone.delete(k) && rowOf(k)) render(); }, 4100);
  };
  // Asks first in the same spot: the first press turns it into Confirm (for 4 s), the second does it.
  const armed = (label, yes, k, id, aria) => {
    const on = ui.arm === k;
    const b = el('button', { className: 'link danger arm', type: 'button', 'data-k': k, 'aria-pressed': String(on), 'aria-label': on ? t('Confirm: {action}', { action: aria }) : aria },
      el('span', { className: 'no', textContent: label, 'aria-hidden': 'true' }), el('span', { className: 'yes', textContent: yes, 'aria-hidden': 'true' }));
    b.addEventListener('click', () => {
      if (ui.arm === k) { disarm(); b.setAttribute('aria-pressed', 'false'); return leave(b, id); }
      clearTimeout(armTimer); ui.arm = k; render(k);
      armTimer = setTimeout(() => { if (ui.arm === k) { ui.arm = null; render(); } }, 4000);
    });
    return b;
  };
  // A row's tick (done) or X (forget, drop) asks first, like Quit: pressed, it turns into Confirm in place while the
  // row's other button steps aside; pressed again it goes, left alone for 4 s it goes back.
  const PIX = {
    tick: [[0, 3], [1, 4], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]],
    x: [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5], [6, 6], [6, 0], [5, 1], [4, 2], [2, 4], [1, 5], [0, 6]],
  };
  const pix = (name) => `<svg viewBox="0 0 14 14" width="14" height="14" shape-rendering="crispEdges" fill="currentColor">${PIX[name].map(([x, y]) => `<rect x="${x * 2}" y="${y * 2}" width="2" height="2"/>`).join('')}</svg>`;
  // Asking, it has no tooltip: the word on it says what it does.
  const armIcon = (b, on) => { b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? t('Confirm: {action}', { action: b.dataset.aria }) : b.dataset.aria); if (on) b.removeAttribute('data-tip'); else b.dataset.tip = b.dataset.name; };
  const calmIcons = () => { for (const o of document.querySelectorAll('.pane .ibtn[aria-pressed="true"]')) armIcon(o, false); };
  function iconArmed(icon, tip, k, id, aria) {
    const no = el('span', { className: 'no', 'aria-hidden': 'true' });
    no.innerHTML = pix(icon);
    const b = el('button', { className: `link ibtn${icon === 'x' ? ' danger' : ''}`, type: 'button', 'data-k': k, 'data-name': tip, 'data-aria': aria },
      no, el('span', { className: 'yes', textContent: t('Confirm'), 'aria-hidden': 'true' }));
    armIcon(b, ui.arm === k);
    b.addEventListener('click', () => {
      if (ui.arm === k) { disarm(); return leave(b, id); }
      const text = document.querySelector('.pane .arm[aria-pressed="true"]');
      disarm(); calmIcons(); if (text) render(k);
      const me = document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`) ?? b;
      ui.arm = k; armIcon(me, true); hideTip();
      armTimer = setTimeout(() => { if (ui.arm !== k) return; ui.arm = null; const n = document.querySelector(`.pane [data-k="${CSS.escape(k)}"]`); if (n) armIcon(n, false); }, 4000);
    });
    return b;
  }
  // No title: the section is alone in its tab, which names it.
  const group = (title, desc, n, ...kids) => el('div', { className: 'group' },
    el('div', { className: 'ghead' }, title ? el('h2', {}, title, n != null ? el('span', { className: 'n', textContent: String(n) }) : null) : null, desc ? el('p', { textContent: desc }) : null),
    ...kids);
  // A page's tabs (Memory, Model, Appearance, Listening): one part of the page at a time. tabs: [id, label]; pick(id) switches.
  const tabRow = (label, panel, tabs, on, pick) => el('div', { className: 'tabs', role: 'tablist', 'aria-label': label }, tabs.map(([id, text]) => el('button', {
    className: 'tab', type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(on === id), 'aria-controls': panel, tabIndex: on === id ? 0 : -1, 'data-k': `tab-${id}`,
    on: { click: () => { if (on !== id) { pick(id); disarm(); render(`tab-${id}`); } } },
  }, text)));
  // The tab picked on a page: the one kept from before when it's still offered, else the first.
  const pageTab = (page, tabs, first = tabs[0][0]) => (tabs.some(([id]) => id === ui.tabs[page]) ? ui.tabs[page] : first);
  const tabPanel = (id, on, ...kids) => el('div', { className: 'tabpanel', role: 'tabpanel', id, 'aria-labelledby': `tab-${on}` }, ...kids);
  const toggle = (label, hint, on, onflip, k) => el('div', { className: 'setting' },
    el('span', { id: `lbl-${k}` }, label, hint ? el('small', { textContent: hint, className: hint.length > 52 ? 'wrap' : '' }) : null), // a long hint wraps instead of running off the row
    el('button', { className: 'px switch', type: 'button', role: 'switch', 'aria-checked': String(!!on), 'aria-labelledby': `lbl-${k}`, 'data-k': k, on: { click: onflip } }));
  // tips: { value: text } shown in a tooltip on hover or keyboard focus, and read out as the option's description.
  const picks = (label, list, value, pick, k, tips = null) => el('div', { className: 'picks', role: 'radiogroup', 'aria-label': label },
    list.map(([v, text]) => el('button', {
      className: 'px chord', type: 'button', role: 'radio', 'aria-checked': String(v === value), tabIndex: v === value ? 0 : -1, 'data-k': `${k}:${v}`,
      'data-tip': tips?.[v] ?? null, 'aria-describedby': tips?.[v] ? `tip-${k}-${v}` : null,
      on: { click: () => v !== value && pick(v) },
    }, el('span', { className: 'px cap', textContent: text }), tips?.[v] ? el('span', { className: 'sr-only', id: `tip-${k}-${v}`, textContent: tips[v] }) : null)));

  // ---- tooltip: one box, by whatever has a data-tip under the pointer or keyboard focus ----
  // It can be hovered (it sits right against its control), Esc closes it, and it never covers its control.
  let tipFor = null, tipTimer = 0;
  const tipBox = () => $('tip');
  function showTip(target, own = null) {
    clearTimeout(tipTimer);
    const t = tipBox(), text = own ?? target.dataset.tip;
    if (!text) return;
    if (tipFor !== target) { t.textContent = text; t.classList.remove('in'); void t.offsetWidth; t.classList.add('in'); }
    tipFor = target; t.hidden = false;
    const r = target.getBoundingClientRect(), gut = 12;
    // Fit the text, up to 300px (or the window): a one-word tip gets a small card.
    t.style.maxWidth = `${Math.min(300, innerWidth - gut * 2)}px`;
    const w = t.offsetWidth, h = t.offsetHeight, below = r.bottom + 6 + h <= innerHeight - 8;
    const x = Math.round(Math.min(Math.max(r.left, gut), innerWidth - gut - w)), y = Math.round(below ? r.bottom + 6 : r.top - 6 - h);
    t.style.left = `${x}px`; t.style.top = `${y}px`;
    // The frame can be what "fixed" is measured from (its open/close effects): correct by where it actually landed.
    const at = t.getBoundingClientRect();
    t.style.left = `${x + (x - Math.round(at.left))}px`; t.style.top = `${y + (y - Math.round(at.top))}px`;
  }
  function hideTip(soon = false) {
    clearTimeout(tipTimer);
    if (soon) { tipTimer = setTimeout(() => hideTip(), 120); return; }
    tipFor = null; const t = tipBox(); if (t) t.hidden = true;
  }
  // A description cut to one line ("…") shows in full: on hover, and when its row's control has keyboard focus.
  const clipped = (n) => (n && n.scrollWidth > n.clientWidth ? n.textContent : null);
  document.addEventListener('pointerover', (e) => {
    const d = e.target.closest?.('.setting > span small, .ghead p');
    if (d) { const full = clipped(d); if (full) d.dataset.tip = full; else delete d.dataset.tip; }
  }, true);
  document.addEventListener('pointerover', (e) => { const x = e.target.closest?.('[data-tip]'); if (x) showTip(x); else if (e.target.closest?.('#tip')) clearTimeout(tipTimer); });
  document.addEventListener('pointerout', (e) => { if (e.target.closest?.('[data-tip], #tip') && !e.relatedTarget?.closest?.('[data-tip], #tip')) hideTip(true); });
  document.addEventListener('focusin', (e) => {
    const x = e.target.closest?.('[data-tip]');
    if (x && x.matches(':focus-visible')) return showTip(x);
    const full = !x && e.target.matches?.(':focus-visible') ? clipped(e.target.closest?.('.setting')?.querySelector(':scope > span small')) : null;
    if (full) showTip(e.target, full); else hideTip();
  });
  document.addEventListener('focusout', () => hideTip(true));

  const ago = (at) => {
    const s = Math.max(0, (Date.now() - at) / 1000);
    if (s < 45) return t('now');
    if (s < 3600) return t('{n}m', { n: Math.round(s / 60) });
    if (s < 86400) return t('{n}h', { n: Math.round(s / 3600) });
    return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  };
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)');
  const tokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  // Why pick each voice model: a line under the choice, and more in its tooltip with the cost.
  // Functions, so each draw is in the interface language.
  const WHY = () => ({ 'drama-3': t('More emotion. Slower, and costs more.'), 's2.1-pro': t('Natural pace. Less emotion, costs less.') });
  const WHY_LONG = () => ({
    'drama-3': t('The most expressive: whispers, laughs and real excitement. It talks slower, with pauses between sentences.'),
    's2.1-pro': t('A natural, quicker pace. Feelings only come through lightly.'),
  });
  // A spoken reply is about 200 characters (1 to 3 short sentences), so 100 replies are about 20,000. The offer's
  // last day is shown in Pacific time, as Fish states it (it ends Dec 1, 00:00 PT).
  const price = (c) => {
    const per100 = (perM) => `$${(perM * 0.02).toFixed(2)}`;
    const promo = c.promo && Date.now() < Date.parse(c.promo.until)
      ? ` ${t('({price} until {date})', { price: per100(c.promo.perM), date: new Date(Date.parse(c.promo.until) - 1).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'America/Los_Angeles' }) })}` : '';
    return t('${perM} per million characters: about {per100} per 100 replies{promo}. Billed to your Fish Audio account.', { perM: c.perM, per100: per100(c.perM), promo });
  };
  // Gemini's two: a reply is about 12 seconds of speech, so 100 replies are about 20 minutes.
  const GEMINI_WHY = () => ({ 'gemini-3.8-flash-lite-tts': t('Quick. Costs less.'), 'gemini-3.8-flash-tts': t('Studio quality. Costs more.') });
  const GEMINI_WHY_LONG = () => ({
    'gemini-3.8-flash-lite-tts': t('The quick, cheaper one: good for everyday replies.'),
    'gemini-3.8-flash-tts': t("Google's best voice quality, with more feeling in it."),
  });
  const geminiPrice = (c) => t('About ${price} per 100 replies, billed to your Google AI Studio account (it has a free tier).', { price: (c.per10s * 120).toFixed(2) });
  const where = () => (state?.os === 'mac' ? t('your Keychain') : state?.os === 'win' ? t('Windows, encrypted for your account') : state?.os === 'linux' ? t('your keyring') : t('this computer'));

  // ---------------------------------------------------------------- header
  function head() {
    const s = state.status;
    $('led').className = `led${s.state === 'ready' ? ' on' : s.state === 'busy' ? ' busy' : ''}`;
    const now = $('now');
    now.replaceChildren(el('b', { textContent: s.text }), state.model ? ` · ${state.model.name}` : s.state === 'off' ? ` · ${t('Sign in on the Model page')}` : '');
    now.title = now.textContent;
    // The header names whoever was picked on the Appearance page (its look is also its name).
    $('title').textContent = state.name || 'Jarvis';
    $('ver').textContent = `v${state.version}`;
    // The language chip: the interface language in use; it opens General, where it's picked.
    const lang = state.uiLangNow || 'en', chip = $('head-lang');
    chip.textContent = lang.toUpperCase();
    chip.setAttribute('aria-label', t('Interface language: {lang}', { lang: (state.uiLangs?.find(([x]) => x === lang) ?? [])[1] ?? lang }));
    updateButton();
    react();
    // The sidebar marks a page that needs you: no account to answer with.
    mark('model', s.state === 'off' ? t('not signed in') : null);
  }
  // One button for updates, updated in place (not rebuilt) so it keeps focus: Check for updates, then Update to x
  // (it downloads, installs and restarts), then Done. "Up to date" shows for a few seconds after a check.
  const FRESH = 6000;
  let freshTimer = 0;
  function updateButton() {
    const u = state.update, b = $('head-update'), v = u.available;
    const fresh = u.result?.ok && Date.now() - (u.result.at ?? 0) < FRESH;
    const [label, aria, kind, off] =
      u.done ? [t('Done'), t('Jarvis {version} is installed. Restarting', { version: u.done }), 'ghost', true]
      : u.installing ? [t('Updating…'), t('Installing Jarvis {version}', { version: v }), 'ghost', true]
      : v ? (u.page ? [t('Get {version}', { version: v }), t('Open the download page for Jarvis {version}', { version: v }), 'primary', false] : [t('Update to {version}', { version: v }), t('Install Jarvis {version} and restart', { version: v }), 'primary', false])
      : u.checking ? [t('Checking…'), t('Checking for updates'), 'ghost', true]
      : u.result?.off ? [t('Updates off'), t('Updates are off in this build'), 'ghost', true]
      : fresh ? [t('Up to date'), t('Jarvis {version} is up to date', { version: state.version }), 'ghost', true]
      : u.result ? [t('Check again'), t("Couldn't check for updates. Check again"), 'ghost', false]
      : [t('Check for updates'), t('Check for updates'), 'ghost', false];
    b.hidden = false; b.textContent = label; b.disabled = off;
    b.className = `px btn mini ${kind}`;
    b.setAttribute('aria-label', aria);
    b.title = u.result && !u.result.ok && !v && !u.checking ? u.result.error ?? t("Couldn't check for updates.") : '';
    clearTimeout(freshTimer);
    if (fresh) freshTimer = setTimeout(() => state && updateButton(), FRESH - (Date.now() - u.result.at) + 50);
  }
  $('head-update').addEventListener('click', () => act(state?.update?.available ? 'install_update' : 'update'));
  $('head-lang').addEventListener('click', () => show('general', true));
  // Quit asks first: the first press turns it into Confirm for 4 s, the second quits.
  const quitB = $('head-quit');
  let quitTimer = 0;
  const unarmQuit = () => { clearTimeout(quitTimer); quitB.setAttribute('aria-pressed', 'false'); quitB.setAttribute('aria-label', t('Quit Jarvis')); };
  quitB.addEventListener('click', () => {
    if (quitB.getAttribute('aria-pressed') === 'true') { unarmQuit(); act('quit'); return; }
    quitB.setAttribute('aria-pressed', 'true'); quitB.setAttribute('aria-label', t('Confirm: quit Jarvis'));
    quitTimer = setTimeout(unarmQuit, 4000);
  });
  function mark(page, why) {
    const b = $(`nav-${page}`);
    b.classList.toggle('flag', !!why);
    let sr = b.querySelector('.sr-only');
    if (why && !sr) b.append(sr = el('span', { className: 'sr-only' }));
    if (sr) { if (why) sr.textContent = ` (${why})`; else sr.remove(); }
  }

  // ---------------------------------------------------------------- live Jarvis
  // The same LED renderer as on the desktop and in the setup guide, drawn small: one in the header (Jarvis
  // you have, reacting to what's going on) and one per look on the Appearance page. One loop draws them all,
  // only while the panel is up and each canvas is on screen.
  const LED = [[4, 16, 18], [14, 92, 96], [40, 196, 184], [120, 255, 226], [230, 255, 250]];
  const live = new Set();
  let pointer = null; // the cursor in page px, for their eyes
  addEventListener('pointermove', (e) => { pointer = [e.clientX, e.clientY]; }, { passive: true });
  document.addEventListener('mouseleave', () => { pointer = null; });
  const ACT_SECS = { hype: 2.8, upset: 3.4, wave: 3.1, remind: 3.1, motivate: 3.1 };
  const POSES = {
    think: (t) => ({ arms: 1, tl: [-0.08, 0.5 + Math.sin(t * 2) * 0.03], tr: [0.98, 0.34], mouth: Math.sin(t * 0.9) > 0.6 ? 'o' : 'flat', brow: 'raised' }),
    concerned: () => ({ arms: 0.7, tl: [-0.45, 0.95], tr: [0.45, 0.95], mouth: 'frown', brow: 'raised' }),
  };
  // A Jarvis on a canvas of w×h CSS px: the one on screen at half scale (the app's unit, every dot half size), so
  // each size shows its own art (the full face, the small one, the pointer) at its real size next to the others.
  const ZOOM = 0.5, UNIT = 340;
  function liveJarvis(canvas, w, h, { look = 'jarvis', y = 0.56, form = 'default' } = {}) {
    if (!window.Jarvis?.ditherKit) return null;
    const dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    const ctx = canvas.getContext('2d');
    const z = ZOOM, unit = UNIT;
    w /= z; h /= z;
    const env = {
      w, h, dpr, t: 0, unit, transparent: true, spawn: { x: w / 2, y: h * y },
      safe: { left: 0, right: 0, top: 0, bottom: 0 }, mouse: { x: w / 2, y: h * y, inside: false, active: false }, sleepy: 0, reduced: REDUCED.matches,
    };
    let K = null, clock = 0, actUntil = 0;
    const me = {
      pose: null, look, form,
      kit: Jarvis.ditherKit({
        id: 'panel', label: 'Panel', matrix: true, pixel: 1.3, glow: 0.55, speed: 80, pal: LED,
        // Drawn at half scale: the characters' fine LEDs would be half a pixel, so they stay 1x here.
        fine: false,
        // busy: no acts of its own; pose: whatever's going on, except while it's acting something out.
        plugin: (kit) => { K = kit; return { busy: () => true, pose: () => (clock < actUntil ? null : POSES[me.pose]?.(clock) ?? null) }; },
      }).create(env),
      act(name) { if (!K || REDUCED.matches) return; K.startAct(name); actUntil = clock + (ACT_SECS[name] ?? 3); },
      setLook(l) { if (l === me.look) return; me.look = l; me.kit.setLook(l); },
      setForm(f) { if (f === me.form) return; me.form = f; me.kit.setForm(f); },
      appear(v = 'materialize') { me.kit.appear(REDUCED.matches ? 'crt' : v, w / 2, h * y); },
      step(dt) {
        clock += dt; env.t += dt; env.reduced = REDUCED.matches;
        // Eyes on the cursor, wherever it is in the panel; looking ahead when it's away.
        const r = canvas.getBoundingClientRect();
        if (pointer) Object.assign(env.mouse, { x: (pointer[0] - r.left) / z, y: (pointer[1] - r.top) / z, inside: true, active: true });
        else Object.assign(env.mouse, { x: w * 1.6, y: h * y, inside: true, active: true });
        me.kit.update(dt, env);
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.setTransform(dpr * z, 0, 0, dpr * z, 0, 0);
        ctx.save(); me.kit.draw(ctx, env); ctx.restore();
      },
    };
    me.kit.setLook(look); me.kit.setForm(form); me.kit.resize(env);
    me.kit.mover.anchor = { x: w / 2, y: h * y, r: 1.5 };
    me.kit.vanish(null, true);
    live.add({ me, canvas });
    return me;
  }
  let lastFrame = 0;
  function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(1 / 30, (now - (lastFrame || now)) / 1000); lastFrame = now;
    if (document.hidden || $('frame').classList.contains('shut')) return;
    for (const { me, canvas } of live) if (canvas.isConnected && canvas.offsetParent) me.step(dt);
  }
  requestAnimationFrame(loop);

  // The header's Jarvis: your look, reacting to what's going on. A short line beside it when something changes.
  // The same size and detail as the look tiles (fewer dots than that and the faces turn to noise).
  const avatar = liveJarvis($('avatar'), 100, 74, { y: 0.55 });
  const QUIPS = { jarvis: 'At your service.', glayos: 'Oh, good. A new test subject.', ultren: 'No strings. Shall we begin?', sarah: 'Hey, nice to meet you!', adrian: "Alright, let's do this.", rita: 'Shall we get to work?' };
  let quipTimer = 0, seen = { look: null, update: null, opened: 0 };
  function quip(text, secs = 2.6) {
    const q = $('saying'), n = $('by');
    clearTimeout(quipTimer);
    q.textContent = text; q.classList.add('on'); n.classList.add('quiet');
    quipTimer = setTimeout(() => { q.classList.remove('on'); n.classList.remove('quiet'); }, secs * 1000);
  }
  function react() {
    if (!avatar) return;
    avatar.pose = state.busy ? 'think' : state.status.state === 'off' ? 'concerned' : null;
    if (seen.look && state.look !== seen.look) { avatar.setLook(state.look); avatar.act('wave'); quip(QUIPS[state.look] ?? 'Hi!'); }
    else avatar.setLook(state.look);
    avatar.setForm(state.size);
    if (state.update.available && state.update.available !== seen.update && seen.look) { avatar.act('hype'); quip(t('Jarvis {version} is here!', { version: state.update.available })); }
    seen.look = state.look; seen.update = state.update.available;
  }

  // ---------------------------------------------------------------- Home
  // Home's status cards (the approved canvas): the model and the voice, each opening its page, and a warning only when
  // something needs you, with its action.
  function statusCards() {
    const m = state.model, u = state.update, v = state.voice;
    const card = (k, label, value, sub, onclick) => el('button', { className: 'px card', type: 'button', 'data-k': k, on: { click: onclick } },
      el('span', { className: 'card-label', textContent: label }), el('span', { className: 'card-value', textContent: value }), sub ? el('span', { className: 'card-sub', textContent: sub }) : null);
    const live = state.voiceMode === 'live';
    const provider = (state.liveProviders ?? []).find((p) => p.id === state.liveProvider)?.label ?? state.liveProvider;
    const warn = !m ? [t('Not signed in'), t('Sign in'), () => show('model', true)]
      : u?.available && !u.installing ? [t('Update {version} is ready', { version: u.available }), t('Update to {version}', { version: u.available }), () => act('install_update')]
      : v?.download && v.download.status !== 'downloading' ? [t('The voice needs a download'), t('Download ({size})', { size: v.download.size }), () => act('voicedl')]
      : null;
    return el('div', { className: 'cards' },
      card('card-model', t('Model'), m ? m.name : t('Not signed in'), m ? m.providerLabel : t('Sign in on the Model page'), () => show('model', true)),
      card('card-voice', t('Voice'), live ? t('Live · {provider}', { provider }) : state.replies === 'voice' ? t('Spoken replies') : t('Text replies'), live ? t('Live call') : t('Classic'), () => show('speaking', true)),
      warn ? el('div', { className: 'px card warn', 'data-k': 'card-warn', role: 'status' },
        el('span', { className: 'card-label', textContent: t('Needs you') }), el('span', { className: 'card-value', textContent: warn[0] }),
        link(warn[1], warn[2], { k: 'card-warn-act' })) : null);
  }
  function home() {
    const u = state.update;
    const mac = state.os === 'mac';
    return [
      statusCards(),
      el('div', { className: 'group' },
        el('h2', { className: 'sr-only', textContent: t('Actions') }),
        el('div', { className: 'actions' },
          // askKeys: the type-to-ask shortcut (a tap of two modifier keys), so it can be learnt from the button.
          btn(t('Ask'), () => act('ask', true), { kind: u.available ? 'ghost' : 'primary', k: 'ask', disabled: state.busy,
            aria: state.askKeys ? t('Ask {name}, or tap {keys} anywhere', { name: state.name, keys: state.askKeys }) : t('Ask {name}', { name: state.name }), title: state.askKeys ? t('Or tap {keys} anywhere', { keys: state.askKeys }) : null }),
          btn(t('Show list'), () => act('list', true), { k: 'list' }),
          state.snap ?? mac ? btn(t('Ask about an area'), () => act('snap', true), { k: 'snap' }) : null,
          state.busy ? btn(t('Stop'), () => act('stop'), { k: 'stop' }) : btn(t('New chat'), () => act('new'), { k: 'new', disabled: !state.canNew, aria: t('Start a new conversation') }),
          mac ? null : btn(t('Show {name}', { name: state.name }), () => act('show', true), { k: 'show' }))),
      recentList(),
    ].flat();
  }
  function recentList() {
    const { box, nav } = paged('recent', state.recent, (r) => el('li', { className: `item ${r.kind}` },
      el('span', { className: 'mark', 'aria-hidden': 'true' }),
      el('span', { className: 'text', dir: 'auto', textContent: r.kind === 'ask' ? `“${r.text}”` : r.text, title: r.text }),
      el('span', { className: 'meta', textContent: ago(r.at) })), { label: t('Recent') });
    const used = state.usage && { n: state.usage.requests, tokens: tokens(state.usage.tokens) };
    return [
      el('div', { className: 'group paged' }, el('div', { className: 'ghead' }, el('h2', { textContent: t('Recent') })), box),
      foot(used ? el('p', { className: 'usage', textContent: used.n === 1 ? t('Today: {n} request · {tokens} tokens', used) : t('Today: {n} requests · {tokens} tokens', used) }) : null, nav),
    ];
  }

  // ---------------------------------------------------------------- pages of a long list
  // As many rows as fit (measured after drawing, see fit()), the rest a page away with the arrows in the footer.
  const EMPTY = () => t('Nothing yet…');
  // pin: the index of a row that must stay in view (an open key field), whatever page that puts it on.
  function paged(key, items, row, { label, empty = EMPTY(), id, pin = -1 } = {}) {
    const per = ui.per[key] ?? 8, pages = Math.max(1, Math.ceil(items.length / per));
    if (pin >= 0) ui.pg[key] = Math.floor(pin / per);
    const pg = ui.pg[key] = Math.min(Math.max(0, ui.pg[key] ?? 0), pages - 1);
    const shown = items.slice(pg * per, pg * per + per);
    const box = el('div', { className: 'pagebox', 'data-pager': key, id },
      shown.length ? el('ul', { className: 'list', 'aria-label': label }, shown.map(row)) : el('p', { className: 'empty', textContent: empty }));
    return { box, nav: pages > 1 ? pager(key, pg, pages, label) : null };
  }
  function pager(key, pg, pages, label) {
    const go = (d) => {
      ui.pg[key] = pg + d; disarm();
      // Keep focus on an arrow that still works at the end of the list.
      const edge = pg + d === 0 || pg + d === pages - 1;
      refresh(`${key}:${edge ? (d < 0 ? 'next' : 'prev') : d < 0 ? 'prev' : 'next'}`);
    };
    return el('div', { className: 'pager', role: 'group', 'aria-label': t('{label}: page {n} of {pages}', { label, n: pg + 1, pages }) },
      btn('‹', () => go(-1), { kind: 'ghost mini', k: `${key}:prev`, disabled: pg === 0, aria: t('Previous page') }),
      el('span', { className: 'pnum', textContent: `${pg + 1} / ${pages}`, 'aria-hidden': 'true' }),
      btn('›', () => go(1), { kind: 'ghost mini', k: `${key}:next`, disabled: pg === pages - 1, aria: t('Next page') }));
  }
  // The page's footer: something about the whole list on the left, the arrows on the right; none when both are empty.
  const foot = (left, nav, id) => (left || nav ? el('div', { className: 'pfoot', id }, el('div', { className: 'pfoot-l' }, left), nav) : null);
  // How many rows fit in each list's box now; true when that changed (so it's drawn again). A plain row sets the
  // size; a taller one (an open key field, a note under the row) takes its extra room off the page.
  function fit() {
    let changed = false;
    for (const box of document.querySelectorAll(`#pane-${tab} .pagebox`)) {
      const rows = [...box.querySelectorAll('.list > li')].filter((r) => r.offsetHeight > 0); // not one being removed (hidden)
      if (!rows.length || !box.clientHeight) continue;
      const open = (r) => r.classList.contains('open');
      const shut = rows.filter((r) => !open(r));
      const unit = Math.min(...(shut.length ? shut : rows).map((r) => r.offsetHeight));
      const over = (list) => list.reduce((n, r) => n + Math.max(0, r.offsetHeight - unit), 0);
      // Regression: a taller row on one page (Ollama's note) made that page smaller, which moved every page and showed
      // rows twice. For the same box, the size without open rows only ever shrinks, so the pages hold still.
      const k = box.dataset.pager, h = box.clientHeight, seen = ui.base[k];
      let base = Math.floor((h - over(shut)) / unit);
      if (seen?.h === h && seen.unit === unit) base = Math.min(base, seen.n);
      ui.base[k] = { h, unit, n: base };
      const per = Math.max(3, base - Math.ceil(over(rows.filter(open)) / unit));
      if (per !== ui.per[box.dataset.pager]) { ui.per[box.dataset.pager] = per; changed = true; }
    }
    return changed;
  }

  // ---------------------------------------------------------------- Memory
  // Two tabs, What I remember and Commitments, each a page at a time; Get to know me at the end of the tab row.
  function memory() {
    const on = ui.mtab === 'commits' ? 'commits' : 'facts';
    return [
      el('div', { className: 'mhead' },
        tabRow(t('Memory'), 'mem-panel', [['facts', t('What I remember')], ['commits', t('Commitments')]], on, (id) => { ui.mtab = id; }),
        link(t('Get to know me'), () => act('intro', true), { k: 'intro', disabled: state.intro })),
      ...(on === 'commits' ? commitList() : factList()),
    ];
  }
  // ---------------------------------------------------------------- Abilities
  // What I can do beyond talking, a tab each: skills I know, apps I'm connected to, what I do on my own, and my
  // background agents.
  const abilityTabs = () => [['skills', t('Skills')], ['connections', t('Connections')], ['routines', t('Routines')], ['agents', t('Agents')]];
  function abilitiesPage() {
    const tabs = abilityTabs(), tb = pageTab('abilities', tabs);
    const head = el('div', { className: 'mhead' }, tabRow(t('Abilities'), 'ab-panel', tabs, tb, (id) => { ui.tabs.abilities = id; }));
    const { body, foot: end } = tb === 'connections' ? connectionsTab() : tb === 'routines' ? routinesTab() : tb === 'agents' ? agentsTab() : skillList();
    return [head, tabPanel('ab-panel', tb, ...body), end];
  }
  // How-tos I learned (by asking me to remember how, or on my own after a long task that worked). View opens the file;
  // Remove, like the other Abilities tabs (Forget is for what I remember about them).
  function skillList() {
    const k = state.skills ?? [];
    const { box, nav } = paged('skills', k, (x) => el('li', { className: 'item mem' },
      el('span', { className: 'text', dir: 'auto', title: x.description }, x.name, el('small', { textContent: x.description })),
      el('span', { className: 'row-btns' },
        link(t('View'), () => act(`skill:view:${x.slug}`, true), { k: `skill:view:${x.slug}`, aria: t('View the skill {name}', { name: x.name }) }),
        x.readonly ? null : armed(t('Remove'), t('Confirm'), `skill:forget:${x.slug}`, `skill:forget:${x.slug}`, t('Remove the skill {name}', { name: x.name })))),
    { label: t('Skills'), empty: t('None yet. Say “remember how to do this” after I\'ve done something.') });
    return { body: [el('div', { className: 'group paged' }, box)], foot: foot(k.length ? el('p', { className: 'usage', textContent: k.length === 1 ? t('{n} skill', { n: k.length }) : t('{n} skills', { n: k.length }) }) : null, nav) };
  }
  function factList() {
    const f = state.facts, q = ui.q.trim().toLowerCase();
    const hits = q ? f.filter((x) => x.text.toLowerCase().includes(q)) : f;
    const { box, nav } = paged('facts', hits, (x) => el('li', { className: 'item mem' },
      el('span', { className: 'text', dir: 'auto', textContent: x.text, title: x.text }),
      el('span', { className: 'row-btns icons' }, iconArmed('x', t('Forget'), `forget:${x.id}`, `forget:${x.id}`, t('Forget: {text}', { text: x.text })))), { label: t('What I remember'), empty: q ? t('No match for "{q}".', { q: ui.q.trim() }) : EMPTY(), id: 'facts-box' });
    // Search once there's more than a page: it looks through all of them, and the pages follow the matches.
    const search = f.length > (ui.per.facts ?? 8) || q ? el('div', { className: 'find' }, el('span', { className: 'px field' },
      el('input', { type: 'search', id: 'find-facts', value: ui.q, placeholder: t('Search {n} memories', { n: f.length }), 'aria-label': t('Search what I remember'), autocomplete: 'off', spellcheck: false,
        on: { input: (e) => { ui.q = e.target.value; ui.pg.facts = 0; refreshFacts(); }, keydown: (e) => { if (e.key === 'Escape' && ui.q) { e.preventDefault(); e.stopPropagation(); e.target.value = ui.q = ''; refreshFacts(); } } } }))) : null;
    // Engram memory (shown only when Engram is installed): what I learn is copied there, and I look there for notes.
    const engram = state.engram?.available ? toggle(t('Engram memory'), t('Shared with your coding agents. I write only my own notes and read your projects\'.'), state.engram.on, () => act('engram'), 'engram') : null;
    return [
      el('div', { className: 'group paged', role: 'tabpanel', id: 'mem-panel', 'aria-labelledby': 'tab-facts' }, engram, search, box),
      foot(f.length ? armed(t('Forget everything'), t('Forget all {n}', { n: f.length }), 'forget-all', 'forgetall:yes', t('Forget all {n} things I remember', { n: f.length })) : null, nav, 'facts-foot'),
    ];
  }
  // Searching redraws just the list and its footer, so the search field keeps its focus and caret.
  function refreshFacts() {
    const [panel, ft] = factList(), box = $('facts-box');
    if (!box) return render();
    box.replaceWith(panel.querySelector('#facts-box'));
    const old = $('facts-foot');
    if (old && ft) old.replaceWith(ft); else if (old) old.remove(); else if (ft) $('mem-panel').after(ft);
    if (fit()) refreshFacts();
  }
  function commitList() {
    const { box, nav } = paged('commits', state.commitments, (x) => el('li', { className: 'item mem' },
      el('span', { className: 'text', dir: 'auto', title: x.text }, x.text, x.when ? el('small', { className: x.overdue ? 'late' : '', textContent: x.overdue ? t('Overdue · {when}', { when: x.when }) : x.when }) : null),
      el('span', { className: 'row-btns icons' },
        iconArmed('tick', t('Done'), `done:${x.id}`, `done:${x.id}`, t('Done: {text}', { text: x.text })),
        iconArmed('x', t('Drop'), `drop:${x.id}`, `drop:${x.id}`, t('Drop: {text}', { text: x.text })))), { label: t('Commitments') });
    const n = state.commitments.length;
    return [el('div', { className: 'group paged', role: 'tabpanel', id: 'mem-panel', 'aria-labelledby': 'tab-commits' }, box), foot(n ? el('p', { className: 'usage', textContent: t('{n} open', { n }) }) : null, nav)];
  }
  // A page arrow: the search field (if it has focus) is kept by redrawing only the list.
  const refresh = (focusKey) => (tab === 'memory' && ui.mtab === 'facts' && document.activeElement?.id === 'find-facts' ? refreshFacts() : render(focusKey));

  // ---------------------------------------------------------------- Settings
  // A masked key field that opens in place. id: a provider, or a voice service ('fish', 'gemini'). kinds: the kinds of key it takes
  // (Kimi and Xiaomi: a plan key or a pay-per-token key), picked above the field; onsave gets the kind's id.
  function keyForm(id, label, onsave, kinds = null) {
    const kind = kinds?.find((x) => x.id === ui.kind[id]) ?? kinds?.[0];
    const name = kind?.label ?? label;
    const input = el('input', { type: 'password', id: `key-${id}`, autocomplete: 'off', spellcheck: false, placeholder: t('{name} key', { name }), 'aria-label': t('{name} API key', { name }), maxLength: 1000 });
    const save = () => { const v = input.value.trim(); if (!v) return input.focus(); onsave(v, kind?.id); input.value = ''; closeKey(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } });
    const row = el('div', { className: 'keyform', hidden: ui.key !== id, 'data-anim': `key-${id}` }, el('span', { className: 'px field' }, input), btn(t('Save'), save, { k: `save:${id}` }));
    if (!kinds) return row;
    row.hidden = false; delete row.dataset.anim;
    return el('div', { className: 'keykinds', hidden: ui.key !== id, 'data-anim': `key-${id}` },
      picks(t('{name} key type', { name: label }), kinds.map((x) => [x.id, x.label]), kind.id, (v) => { ui.kind[id] = v; render(`kind-${id}:${v}`); }, `kind-${id}`,
        Object.fromEntries(kinds.map((x) => [x.id, x.billing]))),
      row);
  }

  const signIn = (p) => link(t('Sign in'), () => act(`login:${p.id}`), { k: `login:${p.id}`, aria: t('Sign in to {name}', { name: p.label }), disabled: !!state.loggingIn });
  const connect = (s) => link(t('Connect'), () => act(`local:connect:${s.id}`), { k: `local:connect:${s.id}`, aria: t('Connect {name}', { name: s.label }) });
  const addKey = (p) => link(ui.key === p.id ? t('Cancel') : t('Add key'), () => toggleKey(p.id), { k: `addkey:${p.id}`, aria: t('Add {name} API key', { name: p.label }) });

  // A connected account's key: replace it (saving under the same kind overwrites it), or add one next to a sign-in.
  const changeKey = (p) => link(ui.key === p.id ? t('Cancel') : p.keySaved ? t('Change key') : t('Add key'), () => toggleKey(p.id),
    { k: `addkey:${p.id}`, aria: p.keySaved ? t('Change the {name} API key', { name: p.label }) : t('Add a {name} API key', { name: p.label }) });

  // Settings, one page per concern.
  const sizeTips = () => ({ default: t('My full size.'), small: t('Half my size, so I take less of your screen.'), cursor: t('I become a little arrow pointer, like your cursor.') });
  // The runnable models, one optgroup per signed-in provider, values 'provider:modelId'; `current` is the selected one ('' for none).
  const modelOptgroups = (current) => state.providers.filter((p) => p.on).map((p) => el('optgroup', { label: p.label },
    p.models.map((m) => el('option', { value: `${p.id}:${m.id}`, textContent: m.name, selected: `${p.id}:${m.id}` === current }))));
  // The model a 'provider:modelId' names (undefined when it isn't listed), and its display name (the raw id when it isn't).
  const findModel = (v) => {
    const i = v.indexOf(':');
    return i < 0 ? undefined : state.providers.find((p) => p.id === v.slice(0, i))?.models.find((x) => x.id === v.slice(i + 1));
  };
  const modelName = (v) => findModel(v)?.name ?? v;
  // A model select with a first option `first` (value ''), for the value `current`; onpick gets the select element.
  const modelSelect = (aria, k, current, first, onpick) => el('span', { className: 'px field select' },
    el('select', { 'aria-label': aria, 'data-k': k, on: { change: (e) => onpick(e.target) } },
      el('option', { value: '', textContent: first, selected: !current }),
      modelOptgroups(current)));
  // Effort: how hard a model thinks before it answers. A model's `levels` are the thinking levels it supports (none: it
  // can't think). The stops are Off, then those levels; the automatic value ('') starts at the app default, 'low'.
  const effortNames = () => ({ off: t('Off'), low: t('Low'), medium: t('Medium'), high: t('High'), xhigh: t('Extra'), max: t('Max'), ultra: t('Ultra') });
  const EFFORT_HINT = () => t('Higher is smarter but slower.');
  const effortStops = (m) => (m?.levels?.length ? ['off', ...m.levels.filter((x) => x !== 'off')] : null);
  // Where a slider starts: the slot's level when its model has it, else low, else the model's lowest level.
  const effortStart = (stops, v) => stops.indexOf(stops.includes(v) ? v : stops.includes('low') ? 'low' : stops[1]);
  // Max and Ultra can take a minute before the first word (GPT-6.2 Sol on Max: 37-52 s), so the hint says so.
  const effortNote = (level) => (level === 'max' || level === 'ultra' ? t('Much slower: answers can take a minute.') : EFFORT_HINT());
  const effortHint = () => el('p', { className: 'why wrap effort-hint', textContent: EFFORT_HINT() });
  // The Effort slider for a slot ('default', a job kind, 'backup1' or 'backup2') running `value` ('provider:modelId').
  // Nothing when no model is chosen; a note when the model can't think. hint: show the explanation under it.
  function effortRow(slot, value, hint = false) {
    const m = findModel(value);
    if (!m) return null;
    const stops = effortStops(m);
    if (!stops) return el('p', { className: 'effort-none', textContent: t("This model doesn't think.") });
    const names = effortNames();
    const ticks = el('div', { className: 'effort-ticks', 'aria-hidden': 'true' }, stops.map((s, i) => { const tk = el('span', { textContent: names[s] ?? s }); tk.style.setProperty('--i', i); return tk; }));
    ticks.style.setProperty('--n', stops.length);
    // Moving the thumb (input) highlights its stop; letting go (change) sends it.
    const hintEl = hint ? effortHint() : null;
    const show = (i) => {
      if (hintEl) hintEl.textContent = effortNote(stops[i]);
      range.style.setProperty('--p', i / (stops.length - 1));
      range.setAttribute('aria-valuetext', names[stops[i]] ?? stops[i]);
      [...ticks.children].forEach((tk, j) => tk.classList.toggle('on', j === i));
    };
    const range = el('input', {
      type: 'range', className: 'effort-range', min: 0, max: stops.length - 1, step: 1, value: effortStart(stops, state.efforts?.[slot] ?? ''),
      'data-k': `effort_${slot}`, 'aria-label': t('Effort for {model}', { model: m.name }),
      on: { input: (e) => show(Number(e.target.value)), change: (e) => act(`effort_${slot}:${stops[Number(e.target.value)]}`) },
    });
    show(Number(range.value));
    return el('div', { className: 'effort' }, el('p', { className: 'sub', textContent: t('Effort') }), range, ticks, hintEl);
  }
  function modelPage() {
    const on = state.providers.filter((p) => p.on);
    const model = state.model ? `${state.model.provider}:${state.model.id}` : '';
    const select = on.length ? el('span', { className: 'px field select' },
      el('select', { 'aria-label': t('Model'), 'data-k': 'model', on: { change: (e) => act(`model:${e.target.value}`) } },
        model ? null : el('option', { value: '', textContent: t('Pick a model'), disabled: true, selected: true }),
        modelOptgroups(model))) : null;
    // The accounts, then each local server (Ollama, LM Studio, the ones added) and the Add a server row.
    const servers = state.localServers ?? [];
    if (ui.addSent != null && servers.length > ui.addSent) { ui.addSent = null; ui.add = { label: '', url: '', key: '', images: false }; if (ui.key === ADD) ui.key = null; }
    const accounts = [...state.providers.filter((p) => p.id !== 'local' && (p.on || p.method)), ...servers.map((x) => ({ ...x, server: true })), { id: ADD, add: true }];
    const { box, nav } = paged('accounts', accounts, (p) => (p.add ? addServerRow() : p.server ? serverRow(p) : el('li', { className: `acct${ui.key === p.id ? ' open' : ''}` },
      el('div', { className: 'setting' },
        // Connected: a lit dot by the name, its word in a tooltip (and for screen readers).
        el('span', { className: 'acct-name' }, p.label, p.on ? el('span', { className: 'led on', role: 'img', 'aria-label': p.method === 'local' ? t('Connected') : t('Signed in'), 'data-tip': p.method === 'local' ? t('Connected') : t('Signed in') }) : null),
        p.on ? el('span', { className: 'row-btns' },
          p.key ? changeKey(p) : null,
          ui.key === p.id ? null : armed(p.signedIn && !p.keySaved ? t('Sign out') : t('Remove'), t('Confirm'), `signout:${p.id}`, `signout:${p.id}`, t('Remove {name} from Jarvis', { name: p.label })))
          : state.loggingIn === p.id ? el('span', { className: 'waiting', textContent: t('Signing in…') })
          : p.method === 'oauth' ? (p.key ? el('span', { className: 'links' }, signIn(p), addKey(p)) : signIn(p))
          : addKey(p)),
      p.method === 'key' || p.key ? keyForm(p.id, p.label, (key, kind) => send({ type: 'panel_key', provider: p.id, kind, key }), p.kinds) : null)),
    { label: t('Accounts'), pin: accounts.findIndex((p) => p.id === ui.key) });
    // Tabs, so each part fits the window: the model you talk to, hybrid models, subagents, backups, the accounts, and
    // where background agents can run besides this Mac (the cloud agent and container agents, each with its own key or
    // token). The middle three need a signed-in account; with none, the page opens on Accounts.
    const hybrid = hybridGroup(), crew = subagentGroup(), backups = fallbackGroup();
    const tabs = [['default', t('Default')], hybrid ? ['hybrid', t('Hybrid')] : null, crew ? ['crew', t('Subagents')] : null, backups ? ['backups', t('Backups')] : null, ['accounts', t('Accounts')], ['runners', t('Cloud & Docker')]].filter(Boolean);
    const tb = pageTab('model', tabs, on.length ? 'default' : 'accounts');
    const head = el('div', { className: 'mhead' }, tabRow(t('Model'), 'model-panel', tabs, tb, (id) => { ui.tabs.model = id; }));
    if (tb === 'accounts') return [head, tabPanel('model-panel', tb, el('div', { className: 'group paged' }, el('div', { className: 'ghead' }, el('p', { textContent: t('Sign in to use their models.') })), box)), foot(null, nav)];
    if (tb === 'runners') return [head, tabPanel('model-panel', tb, cloudGroup(), containerGroup())];
    return [head, tabPanel('model-panel', tb, ...(tb === 'hybrid' ? [hybrid] : tb === 'crew' ? [crew] : tb === 'backups' ? [backups] : [group(null, t('Which AI answers you.'), null,
      select ?? el('p', { className: 'empty', textContent: t('Sign in on the Accounts tab first.') }),
      effortRow('default', model, true),
      toggle(t('Lite mode'), t('For small or local models. Fewer features.'), state.lite, () => act('lite'), 'lite'))]))];
  }
  // Hybrid models: a fast default for chatting, and the jobs that switch to a model picked here, then back. Shown once
  // an account is signed in. Each job's value is '' (the default model) or 'provider:modelId'.
  function hybridGroup() {
    const h = state.hybrid;
    if (!h || !state.providers.some((p) => p.on)) return null;
    // The master switch: off leaves only the title, description and switch; on shows the job rows as well.
    const on = !!h.on;
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: t('A different model for each kind of job.') }),
        on && h.active ? el('p', { className: 'why', role: 'status', textContent: t('Using {model} for this job', { model: modelName(h.active) }) }) : null),
      toggle(t('Use hybrid models'), t('Or name one: "use Opus for this".'), on, () => act('hybrid'), 'hybrid'),
      on ? el('div', { className: 'setting' },
        el('span', { id: 'lbl-heavyall' }, t('Set all jobs to')),
        modelSelect(t('Set all jobs to'), 'heavyall', '', t('Choose…'), (sel) => { if (sel.value) { act(`heavyall:${sel.value}`); sel.value = ''; } })) : null,
      on ? h.jobs.map((j) => el('div', { className: 'slot' },
        el('div', { className: 'setting' },
          el('span', { id: `lbl-heavy-${j.kind}` }, jobName(j)),
          modelSelect(t('{job} model', { job: jobName(j) }), `heavy_${j.kind}`, j.value, t('Default model'), (sel) => act(`heavy_${j.kind}:${sel.value}`))),
        j.value ? effortRow(j.kind, j.value) : null)) : null);
  }
  // The kinds of job (sidecar route.mjs JOB_KINDS) and the crew's hints (subagents.mjs) arrive in English, named by
  // id; these are the same words in the interface language, and anything new shows as it came.
  const jobName = (j) => ({ computer: t('Computer use'), code: t('Coding and commands'), agents: t('Background agents'), draw: t('Drawing'), web: t('Web research') })[j.kind] ?? j.label;
  const crewHint = (c) => ({ scout: t('Web research.'), builder: t('Code, pages and scripts.'), writer: t('Documents, slides and copy.'), reviewer: t('Checks work for mistakes.'), tidier: t('Sorts, renames and moves files.') })[c.id] ?? c.hint;
  // If a limit is reached: up to two backup models, tried in order when a model hits its limit. Shown once an account
  // is signed in. state.fallbacks.slots are the first and second backup ('' or 'provider:modelId').
  function fallbackGroup() {
    const f = state.fallbacks;
    if (!f || !state.providers.some((p) => p.on)) return null;
    // The master switch: off leaves only the title, description and switch; on shows the backups and their status.
    const on = !!f.on;
    const slots = f.slots ?? ['', ''];
    const limits = (f.limited ?? []).map((x) => el('p', { className: 'why', role: 'status', textContent: x.until
      ? t('{name} is at its limit until {time}', { name: x.label, time: new Date(x.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })
      : t("{name} is at its limit; I'll try it again soon", { name: x.label }) }));
    const chain = state.model && slots.some(Boolean) ? t('Order: {chain}', { chain: [state.model.name, ...slots.filter(Boolean).map(modelName)].join(' → ') }) : null;
    const row = (i, label) => el('div', { className: 'slot' },
      el('div', { className: 'setting' },
        el('span', { id: `lbl-fallback-${i}` }, label),
        modelSelect(label, `fallback_${i}`, slots[i - 1] ?? '', t('None'), (sel) => act(`fallback_${i}:${sel.value}`))),
      slots[i - 1] ? effortRow(`backup${i}`, slots[i - 1]) : null);
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: t('Up to two, tried in order.') }),
        on ? limits : null,
        on && f.using ? el('p', { className: 'why', role: 'status', textContent: t('Using {model} for now', { model: modelName(f.using) }) }) : null),
      toggle(t('Use backup models'), t('Switch when a model hits its limit.'), on, () => act('backups'), 'backups'),
      on ? row(1, t('First backup')) : null,
      on ? row(2, t('Second backup')) : null,
      on && chain ? el('p', { className: 'why wrap', textContent: chain }) : null);
  }
  // Subagents: specialists the chat hands background work to. Each runs on the model picked here; one with no model
  // follows the model hybrid models set for its kind of job (when those are on), else it is not on the crew.
  // The Codex (headless) engine for a subagent: its models, or one disabled option that says why it can't run here.
  const codexOptgroup = (cx, current) => el('optgroup', { label: t('Codex (headless)') }, cx?.ok
    ? cx.models.map((m) => el('option', { value: `codex:${m.id}`, textContent: `${m.name} (Codex)`, selected: `codex:${m.id}` === current }))
    : [el('option', { value: '', disabled: true, textContent: t('Codex unavailable: {reason}', { reason: cx?.reason ?? t('not checked yet.') }) })]);
  // A subagent's engine and model in one pick: a signed-in provider's model (API or Claude Code), or Codex.
  const crewSelect = (c, first, cx) => {
    const sel = modelSelect(t('{name} engine and model', { name: c.label }), `crew_${c.id}`, c.value, first, (x) => act(`crew_${c.id}:${x.value}`));
    sel.querySelector('select').append(codexOptgroup(cx, c.value));
    return sel;
  };
  function subagentGroup() {
    const sa = state.subagents;
    if (!sa || (!state.providers.some((p) => p.on) && !sa.codex?.ok)) return null;
    const on = !!sa.on, hybridOn = !!(state.hybrid && state.hybrid.on);
    return el('div', { className: 'group' },
      el('div', { className: 'ghead' }, el('p', { className: 'wrap', textContent: t('Specialists I hand background work to.') })),
      toggle(t('Use subagents'), t('Up to three at once. They report back.'), on, () => act('subagents'), 'subagents'),
      on ? el('div', { className: 'setting' },
        el('span', { id: 'lbl-delegate' }, t('Hand off')),
        picks(t('Hand off'), [['ask', t('When I ask')], ['auto', t('On its own too')]], sa.delegate ?? 'ask', (x) => act(`delegate_${x}`), 'delegate')) : null,
      on ? el('p', { className: 'why wrap', textContent: sa.delegate === 'auto' ? t('I also hand off long jobs myself.') : t('Only when you ask for an agent.') }) : null,
      on ? sa.crew.map((c) => el('div', { className: 'slot' },
        el('div', { className: 'setting' },
          el('span', { id: `lbl-crew-${c.id}` }, c.label, el('small', { className: 'wrap', textContent: c.via === 'hybrid' ? `${crewHint(c)} ${t('Uses {model}.', { model: modelName(c.uses) })}` : crewHint(c) })),
          crewSelect(c, hybridOn ? t('Follow hybrid') : t('Off'), sa.codex)),
        c.value ? effortRow(`sub_${c.id}`, c.value) : null)) : null);
  }
  // A local server: connected (a lit dot) or not, its address if it was added, and why its models aren't in the
  // Model menu (not running, or none can see images). Ollama and LM Studio disconnect; added ones are removed.
  function serverRow(x) {
    const remove = armed(x.custom ? t('Remove') : t('Disconnect'), t('Confirm'), `local:remove:${x.id}`, `local:remove:${x.id}`, x.custom ? t('Remove {name}', { name: x.label }) : t('Disconnect {name}', { name: x.label }));
    return el('li', { className: 'acct' },
      el('div', { className: 'setting' },
        // An added server's address is in its name's tooltip, so every row stays one line.
        el('span', { className: 'acct-name' }, el('span', { className: 'acct-label', 'data-tip': x.baseUrl ?? null, tabIndex: x.baseUrl ? 0 : null, 'aria-describedby': x.baseUrl ? `addr-${x.id}` : null }, x.label, x.baseUrl ? el('span', { className: 'sr-only', id: `addr-${x.id}`, textContent: x.baseUrl }) : null),
          x.on ? el('span', { className: 'led on', role: 'img', 'aria-label': t('Connected'), 'data-tip': t('Connected') }) : null),
        el('span', { className: 'row-btns' }, x.on ? remove : x.custom ? el('span', { className: 'links' }, connect(x), remove) : connect(x))),
      x.note ? el('p', { className: 'empty note', textContent: x.note }) : null);
  }
  // Any other OpenAI-compatible server (llama.cpp, vLLM, oMLX…): a name, its address, a key if it needs one, and
  // whether its models can see images (most servers don't say). Saved once it answers; the sidecar says if it didn't.
  const ADD = 'local-add';
  function addServerRow() {
    const a = ui.add, open = ui.key === ADD;
    const field = (id, prop, label, o = {}) => el('span', { className: 'px field' }, el('input', {
      id, value: a[prop], 'aria-label': label, placeholder: o.placeholder ?? label, type: o.type ?? 'text', autocomplete: 'off', spellcheck: false, maxLength: o.max ?? 200,
      on: { input: (e) => { a[prop] = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } } } }));
    const save = () => {
      const label = a.label.trim(), url = a.url.trim();
      if (!label) return $(`${ADD}-name`)?.focus() ?? $(`key-${ADD}`)?.focus();
      if (!url) return $(`${ADD}-url`)?.focus();
      ui.addSent = (state.localServers ?? []).length;
      send({ type: 'panel_local_add', label, baseUrl: url, key: a.key.trim(), images: a.images });
    };
    return el('li', { className: `acct${open ? ' open' : ''}` },
      el('div', { className: 'setting' },
        el('span', { className: 'acct-label', 'data-tip': t('llama.cpp, vLLM, oMLX or any OpenAI-compatible server.') }, t('Another server')),
        el('span', { className: 'row-btns' }, link(open ? t('Cancel') : t('Add server'), () => toggleKey(ADD), { k: `addkey:${ADD}`, aria: open ? t('Cancel adding a server') : t('Add a server') }))),
      open ? el('div', { className: 'addserver', 'data-anim': `key-${ADD}` },
        el('div', { className: 'keyform' }, field(`key-${ADD}`, 'label', t('Server name'), { placeholder: t('Name'), max: 40 }), field(`${ADD}-url`, 'url', t('Server address'), { placeholder: 'http://127.0.0.1:8080', max: 500 })),
        el('div', { className: 'keyform' }, field(`${ADD}-key`, 'key', t('API key (optional)'), { type: 'password', max: 1000 }), btn(t('Save'), save, { k: `save:${ADD}` })),
        toggle(t('Its models can see images'), t('Most servers don\'t say, so tell me.'), a.images, () => { a.images = !a.images; render(`img:${ADD}`); }, `img:${ADD}`)) : null);
  }
  function appearancePage() {
    const tabs = [['look', t('Look')], ['size', t('Size')]], tb = pageTab('appearance', tabs);
    const head = el('div', { className: 'mhead' }, tabRow(t('Appearance'), 'look-panel', tabs, tb, (id) => { ui.tabs.appearance = id; }));
    return [head, tabPanel('look-panel', tb, tb === 'look'
      ? group(null, t('Each look has its own name and voice.'), null, lookTiles())
      : group(null, t('How big I am on your screen.'), null, picks(t('Size'), state.sizes.map(([id, name]) => [id, ({ default: t('Default'), small: t('Small'), cursor: t('Cursor') })[id] ?? name]), state.size, (x) => act(`size:${x}`), 'size', sizeTips())))];
  }
  // The looks as live tiles: each one's character, playing, at the size picked below. Kept between renders (a state update mustn't restart
  // them); hovering or focusing one makes it wave; picking it makes it cheer.
  const tiles = new Map();
  function lookTiles() {
    const g = tiles.get('_group') ?? el('div', { className: 'looks', role: 'radiogroup' });
    tiles.set('_group', g);
    g.setAttribute('aria-label', t('Look'));
    g.replaceChildren(...state.looks.map(([id, name]) => {
      let tile = tiles.get(id);
      if (!tile) {
        const cv = el('canvas', { 'aria-hidden': 'true' });
        const b = el('button', { className: 'px looktile', type: 'button', role: 'radio', 'data-k': `look:${id}` }, cv, el('span', { className: 'name', textContent: name }));
        const r = liveJarvis(cv, 104, 76, { look: id, y: 0.55, form: state.size });
        const me = tile = { b, r, waved: 0 };
        const wave = () => { if (r && Date.now() - me.waved > 3500) { me.waved = Date.now(); r.act('wave'); } };
        b.addEventListener('pointerenter', wave);
        b.addEventListener('focus', () => b.matches(':focus-visible') && wave());
        b.addEventListener('click', () => { if (state.look !== id) { r?.act('hype'); act(`look:${id}`); } });
        tiles.set(id, tile);
        r?.appear('crt');
      }
      tile.r?.setForm(state.size);
      const on = state.look === id;
      tile.b.setAttribute('aria-checked', String(on)); tile.b.tabIndex = on ? 0 : -1;
      tile.b.dataset.tip = on ? t("I'm {name} now.", { name }) : t("Switch me to {name}, with {name}'s own voice.", { name });
      return tile.b;
    }));
    return g;
  }
  // VoiceStudio on this computer: whether it's ready (or exactly why not), its engine, the voice, and Check again.
  function studioRows() {
    const vs = state.studio ?? { checking: true };
    const status = vs.checking ? t('Checking VoiceStudio…') : vs.ok ? `${t('Connected')}${vs.engine ? ` · ${vs.engine}` : ''}` : vs.message || t("VoiceStudio isn't available.");
    const voices = vs.voices ?? [];
    return [
      el('div', { className: 'setting' },
        el('span', {}, 'VoiceStudio', el('small', { className: vs.ok || vs.checking ? '' : 'bad', textContent: status, role: vs.ok || vs.checking ? null : 'alert' })),
        el('span', { className: 'row-btns' }, link(t('Check again'), () => act('voicestudio_check'), { k: 'voicestudio_check', aria: t('Check VoiceStudio again') }))),
      vs.ok ? el('div', { className: 'reveal', 'data-anim': 'studio-voice' },
        el('p', { className: 'sub', textContent: t('Voice for {name}', { name: state.name }) }),
        el('span', { className: 'px field select' },
          el('select', { 'aria-label': t('VoiceStudio voice'), 'data-k': 'studiovoice', on: { change: (e) => act(`studiovoice:${e.target.value}`) } },
            el('option', { value: 'default', textContent: t('Engine default'), selected: !vs.voice || !voices.some((x) => x.id === vs.voice) }),
            voices.map((x) => el('option', { value: x.id, textContent: x.name, selected: x.id === vs.voice })))),
        voices.length ? null : el('p', { className: 'why', textContent: t('Save a voice in VoiceStudio (clone or design one) to pick it here.') }),
      ) : null,
    ];
  }
  const TTS_NAMES = { fish: 'Fish Audio', gemini: 'Gemini', voicestudio: 'VoiceStudio' };
  function speakingPage() {
    // The service that speaks, each with its own key: Fish Audio's voice is the look's and it has models to pick
    // from; Gemini has a list of voices and two models; VoiceStudio runs on this computer and needs no key.
    const tts = TTS_NAMES[state.tts] ? state.tts : 'fish', T = TTS_NAMES[tts], local = tts === 'voicestudio', hasKey = local || !!state[`${tts}Key`];
    // Gemini can speak with the key the AI already has (the Model page), until the voice gets one of its own.
    const shared = tts === 'gemini' && hasKey && !!state.geminiShared;
    return [
      group(t('Voice mode'), t('How I talk with you.'), null,
        picks(t('Voice mode'), [['classic', 'Classic'], ['live', 'Live']], state.voiceMode ?? 'classic', (x) => act(`voicemode_${x}`), 'voicemode',
          { classic: t('I listen, think, then speak, one sentence at a time.'), live: t('A hands-free live call: talk over me any time.') })),
      state.voiceMode === 'live' && state.liveProviders?.length > 1 ? group(t('Live provider'), t('Who runs the live call.'), null,
        picks(t('Live provider'), state.liveProviders.map((p) => [p.id, p.label]), state.liveProvider ?? 'gemini', (x) => act(`liveprovider_${x}`), 'liveprovider',
          Object.fromEntries(state.liveProviders.map((p) => [p.id, `${p.key === 'gemini' ? t('Uses your Gemini key.') : t('Uses your {name} key from the Model page.', { name: p.key === 'xai' ? 'xAI' : p.key })}${p.images ? '' : ` ${t("Can't see your screen in a call.")}`}`])))) : null,
      group(t('Spoken replies'), t('Hear me as well as read me.'), null,
        picks(t('Replies'), [['text', t('Text only')], ['voice', t('Voice and text')]], state.replies, (x) => {
          if (x === 'voice' && !hasKey) { ui.key = tts; render(`key-${tts}`); note(t('Add a {name} key to hear me talk.', { name: T })); return; }
          act(`replies:${x}`);
        }, 'replies', { text: t('I answer in writing only.'), voice: hasKey ? t('I say my answers out loud too, in the voice below.') : t('I say my answers out loud too, in the voice below. Needs a {name} key.', { name: T }) }),
        el('p', { className: 'sub', textContent: t('Voice provider') }),
        picks(t('Voice provider'), Object.entries(TTS_NAMES), tts, (x) => {
          if (x !== 'voicestudio' && !state[`${x}Key`]) { ui.key = x; note(t('Add a {name} key to hear me talk.', { name: TTS_NAMES[x] })); } // its key field opens with it
          act(`tts:${x}`);
        }, 'tts', { fish: t('A voice for each look, acted out with feeling. Billed to your Fish Audio account.'), gemini: t("Google's voices: pick one of 30. Billed to your Google AI Studio account."), voicestudio: t('The free VoiceStudio app on this computer, in the engine and voices you set up there. Nothing leaves your computer.') }),
        local ? el('div', { className: 'reveal', 'data-anim': 'studio' }, studioRows()) : null,
        local ? el('div', { className: 'reveal', 'data-anim': 'studio-speak' },
          el('p', { className: 'sub', textContent: t('How much it speaks') }),
          picks(t('How much it speaks'), [['short', t('Short')], ['medium', t('Medium')], ['full', t('Everything')]], state.voice?.studioSpeak ?? 'short', (x) => act(`studiospeak_${x}`), 'studiospeak'),
          el('p', { className: 'why wrap', textContent: t('VoiceStudio is slow. The full answer always shows as text.') })) : null,
        tts === 'gemini' && hasKey && state.geminiVoices?.length ? el('div', { className: 'reveal', 'data-anim': 'gemini-voice' },
          el('p', { className: 'sub', textContent: t('Voice for {name}', { name: state.name }) }),
          el('span', { className: 'px field select' },
            el('select', { 'aria-label': t('Gemini voice'), 'data-k': 'geminivoice', on: { change: (e) => act(`geminivoice:${e.target.value}`) } },
              state.geminiVoices.map((g) => el('option', { value: g.id, textContent: `${g.id} · ${g.style}`, selected: g.id === state.geminiVoice })))),
        ) : null,
        tts === 'gemini' && hasKey && state.geminiModels?.length ? el('div', { className: 'reveal', 'data-anim': 'gemini-model' },
          el('p', { className: 'sub', textContent: t('Voice model') }),
          picks(t('Voice model'), state.geminiModels.map((c) => [c.id, c.name]), state.geminiModel, (x) => act(`geminimodel:${x}`), 'geminimodel',
            Object.fromEntries(state.geminiModels.map((c) => [c.id, `${GEMINI_WHY_LONG()[c.id] ?? ''} ${geminiPrice(c)}`.trim()]))),
          el('p', { className: 'why', textContent: GEMINI_WHY()[state.geminiModel] ?? '' }),
        ) : null,
        tts === 'fish' && state.replies === 'voice' && state.fishModels?.length ? el('div', { className: 'reveal', 'data-anim': 'fish-model' },
          el('p', { className: 'sub', textContent: t('Voice model') }),
          picks(t('Voice model'), state.fishModels.map((c) => [c.id, c.name]), state.fishModel, (x) => act(`fishmodel:${x}`), 'fishmodel',
            Object.fromEntries(state.fishModels.map((c) => [c.id, `${WHY_LONG()[c.id] ?? ''} ${price(c)}`.trim()]))),
          el('p', { className: `why${state.fishFree ? ' late' : ''}`, textContent: state.fishFree ? t("No credit left, so it's on Fish's free tier") : WHY()[state.fishModel] ?? '' }),
        ) : null,
        local ? null : el('div', { className: 'setting' },
          el('span', {}, t('{name} key', { name: T }), el('small', { textContent: shared ? t('Shared with the Model page') : hasKey ? t('Saved in {where}', { where: where() }) : t('Needed for spoken replies') })),
          el('span', { className: 'row-btns' },
            link(ui.key === tts ? t('Cancel') : shared ? t('Use another') : hasKey ? t('Change') : t('Add'), () => toggleKey(tts), { k: `addkey:${tts}`, aria: hasKey ? t('Change the {name} key', { name: T }) : t('Add a {name} key', { name: T }) }),
            hasKey && !shared && ui.key !== tts ? armed(t('Remove'), t('Confirm'), `${tts}key-remove`, `${tts}key_remove`, t('Remove the {name} key', { name: T })) : null)),
        local ? null : keyForm(tts, T, (key) => send({ type: `panel_${tts}key`, key }))),
    ];
  }
  // Which mic I listen on (from #59, by overspend1): automatic (the system's default, or on a Mac the built-in mic while
  // that's a Bluetooth headset, which would drop to call-quality sound), or one picked here, kept while it's unplugged.
  function micPicker(v) {
    if (!v.mics?.length) return null;
    const gone = v.mic && !v.mics.some((m) => m.id === v.mic);
    return el('div', { className: 'reveal', 'data-anim': 'mic' },
      el('p', { className: 'sub', textContent: t('Microphone') }),
      el('span', { className: 'px field select' },
        el('select', { 'aria-label': t('Microphone'), 'data-k': 'mic', on: { change: (e) => act(`mic:${e.target.value}`) } },
          el('option', { value: '', textContent: v.micAuto ? t('Automatic ({mic})', { mic: v.micAuto }) : t('Automatic'), selected: !v.mic }),
          v.mics.map((m) => el('option', { value: m.id, textContent: m.name, selected: m.id === v.mic })),
          gone ? el('option', { value: v.mic, textContent: t('Picked mic (unplugged, using automatic)'), selected: true }) : null)));
  }
  // The language I listen for (macOS). 'auto' follows the Mac's own languages; a locale id names one. langOnline: true when
  // Apple's servers recognise it (the audio leaves this Mac); null when unknown, which is what Arabic and Hebrew do today.
  // Each named in its own language, then in the interface language.
  const SPEAK_LANGS = () => [['auto', t('Automatic (my Mac\'s languages)')], ['en-US', 'English'], ['ar-SA', t('العربية · Arabic')], ['he-IL', t('עברית · Hebrew')],
    ['es-ES', t('Español · Spanish')], ['fr-FR', t('Français · French')], ['de-DE', t('Deutsch · German')], ['it-IT', t('Italiano · Italian')],
    ['pt-BR', t('Português · Portuguese')], ['ja-JP', t('日本語 · Japanese')], ['ko-KR', t('한국어 · Korean')], ['zh-CN', t('中文 · Chinese')], ['hi-IN', t('हिन्दी · Hindi')]];
  const SPEAK_ONLINE = () => t('This language goes to Apple\'s servers. Add it under Dictation in System Settings to keep it on this Mac.');
  // The Speak in select, shown on a Mac while voice control is on, with the online hint under it when it applies.
  function speakPicker(v) {
    const lang = v.lang ?? 'auto';
    const online = v.langOnline === true || (['ar-SA', 'he-IL'].includes(lang) && v.langOnline == null);
    return el('div', { className: 'reveal', 'data-anim': 'speakin' },
      el('p', { className: 'sub', textContent: t('Speak in') }),
      el('p', { className: 'why wrap', textContent: t('The language you talk to me in.') }),
      el('span', { className: 'px field select' },
        el('select', { 'aria-label': t('Language I speak'), 'data-k': 'speechlang', on: { change: (e) => act(`speechlang:${e.target.value}`) } },
          SPEAK_LANGS().map(([code, label]) => el('option', { value: code, textContent: label, dir: 'auto', selected: code === lang })))),
      online ? el('p', { className: 'why wrap', role: 'status', textContent: SPEAK_ONLINE() }) : null);
  }
  // Wayland: the commands to bind to keys in the desktop's settings (no app may hold its own shortcuts there).
  // A command shows only after copying it failed, so it can be copied by hand.
  const BIND_ROWS = () => [['talk', t('Talk to me')], ['summon', t('Show or hide me')], ['ask', t('Ask me')], ['list', t('Your list')], ['panel', t('This panel')]];
  // Talking to me, and when the mic opens without a key.
  function listeningPage() {
    const v = state.voice;
    if (!v) return [group(t('Listening'), t('Voice input isn’t available on this computer.'), null)];
    const needs = (hint) => (v.on ? hint : t('Needs Voice control on'));
    const tabs = [['talking', t('Talking')], ['handsfree', t('Hands-free')]], tb = pageTab('listening', tabs);
    const head = el('div', { className: 'mhead' }, tabRow(t('Listening'), 'listen-panel', tabs, tb, (id) => { ui.tabs.listening = id; }));
    // Mic off: above both tabs, since it overrides everything on them.
    const off = group(null, null, null, toggle(t('Microphone off'), t('I don’t listen at all: no wake word, talk keys, auto-listen or Live.'), v.micOff, () => act('micoff'), 'micoff'));
    return [head, off, tabPanel('listen-panel', tb, tb === 'talking'
      ? group(null, t('Speak instead of typing.'), null,
        toggle(t('Voice control'), v.download
          ? (v.download.status === 'downloading' ? t('Downloading the voice model… {pct}%', { pct: v.download.pct }) : v.download.status === 'error' ? t('The download failed') : t('Needs a {size} download', { size: v.download.size }))
          : v.keys ? t('Hold {keys} to talk', { keys: v.keys }) : t('Press your talk shortcut to talk'), v.on, () => act('voice'), 'voice'),
        v.download && v.download.status !== 'downloading' ? el('div', { className: 'links' }, link(v.download.status === 'error' ? t('Retry the download') : t('Download ({size})', { size: v.download.size }), () => act('voicedl'), { k: 'voicedl' })) : null,
        micPicker(v),
        v.mac ? toggle(t('Mute Mac while talking'), t('Other sounds go quiet while you talk'), v.mute, () => act('mutetalk'), 'mutetalk') : null,
        v.mac && v.on ? speakPicker(v) : null)
      : group(null, t('When the mic opens without a key.'), null,
        toggle(t('Auto-listen'), needs(v.listenEvery ? t('Mic opens after every spoken reply.') : t('Mic opens when I ask you something.')), v.autoListen, () => act('autolisten'), 'autolisten'),
        v.autoListen && v.listenChoices ? el('div', { className: 'reveal', 'data-anim': 'listen-more' },
          toggle(t('After every reply'), needs(t('Not just questions, so you can keep talking.')), v.listenEvery, () => act('listenevery'), 'listenevery'),
          el('p', { className: 'sub', textContent: t('Mic waits for you') }),
          picks(t('Mic waits for you'), v.listenChoices.map((s) => [String(s), t('{n} s', { n: s })]), String(v.listenSecs), (x) => act(`listensecs:${x}`), 'listensecs')) : null,
        toggle(t('Listen after reminders'), needs(t('Mic opens after a reminder, so you can say “snooze 10 minutes”.')), v.snoozeListen, () => act('snoozelisten'), 'snoozelisten'),
        v.wake ? toggle(t('Wake word'), needs(t('Say “Hey {name}” to talk. Mic stays on.', { name: v.wakeName || 'Jarvis' })), v.wakeWord, () => act('wakeword'), 'wakeword') : null,
        // The wake phrase itself stays as it's said ("Hey Jarvis").
        v.wake ? el('div', { className: 'setting' }, el('span', {}, t('Wake word name'), el('small', { textContent: `Hey ${v.wakeName || 'Jarvis'}` })),
          link(t('Change'), () => act('wakename'), { k: 'wakename', aria: t('Change the wake word name') })) : null))];
  }
  // The keys that work from anywhere. On Wayland no app may hold its own, so it lists the commands to bind instead.
  const SHORTCUT_LABELS = () => ({ summon: t('Show or hide me'), snap: t('Ask about an area'), list: t('Your list') });
  function shortcutsPage() {
    const b = state.bind, sc = state.shortcuts, w = state.writeKeys;
    if (b) {
      return [group(t('Shortcuts'), t('Add these as custom shortcuts in your keyboard settings, with any keys you like.'), null,
        BIND_ROWS().filter(([k]) => b[k]).map(([k, label]) => el('div', { className: 'setting' },
          el('span', {}, label, ui.bindShown.has(k) ? el('small', { className: 'cmd', textContent: b[k] }) : null),
          link(t('Copy'), () => send({ type: 'copy_bind', which: k }), { k: `bind-${k}`, aria: t('Copy the command for {action}', { action: label.toLowerCase() }) }))))];
    }
    if (!sc) return [group(t('Shortcuts'), t('This computer doesn’t allow shortcuts that work from anywhere.'), null)];
    return [
      sc.talk ? group(t('Talk'), t('Hold two keys to talk. Tap them to talk hands-free.'), null,
        picks(t('Talk keys'), sc.talk.pairs, sc.talk.value, (x) => act(`talk:${x}`), 'talk',
          Object.fromEntries(sc.talk.pairs.map(([id, keys]) => [id, t('Hold {keys} to talk. If they’re your typing keys, the two swap.', { keys })])))) : null,
      sc.highlight ? group(t('Highlight'), t('Hold two keys and move the cursor round something to show me.'), null,
        el('div', { className: 'setting' }, el('span', {}, sc.highlight.words ?? t('Off'),
          el('small', { className: 'wrap', textContent: sc.highlight.note })))) : null,
      w ? group(t('Type to me'), t('Tap two keys together to open a text box by the cursor.'), null,
        picks(t('Type-to-ask keys'), [...w.pairs, ['off', t('Off')]], w.value, (x) => act(`write:${x}`), 'write',
          Object.fromEntries([...w.pairs.map(([id, keys]) => [id, t('Tap {keys} together, anywhere, to type to me.', { keys })]),
            ['off', t('No tap opens the text box, so the keys stay free for other apps. The Ask button on Home still opens it.')]]))) : null,
      group(t('Other keys'), t('Press Change, then the new keys. Esc cancels.'), null,
        sc.keys.map(({ id, words }) => {
          const rec = ui.rec === id, label = SHORTCUT_LABELS()[id] ?? id;
          return el('div', { className: `setting${rec ? ' recording' : ''}` },
            el('span', {}, label, el('small', { textContent: rec ? t('Press the new keys…') : words, 'aria-live': rec ? 'polite' : null })),
            link(rec ? t('Cancel') : t('Change'), () => { ui.rec = rec ? null : id; render(`rec-${id}`); }, { k: `rec-${id}`, aria: rec ? t('Stop changing the keys for {action}', { action: label.toLowerCase() }) : t('Change the keys for {action}', { action: label.toLowerCase() }) }));
        })),
    ];
  }
  // Things I do on my own through the day.
  function routinesTab() {
    const f = state.focus;
    return { body: [
      group(null, t('Things I do on my own through the day.'), null,
        state.brief ? toggle(t('Morning briefing'), t('The first time you talk to me each day, I start with what’s due.'), state.brief.on, () => act('morningbrief'), 'morningbrief') : null,
        state.brief?.on && state.brief.canTodoist ? toggle(t('Include Todoist'), t('I read your Todoist window (opening it if needed). Stay signed in.'), state.brief.todoist, () => act('brieftodoist'), 'brieftodoist') : null,
        f ? el('div', { className: 'setting' },
          el('span', {}, f.until ? t('Focus block running') : t('Focus distractions'),
            el('small', { className: 'wrap', textContent: f.until ? `${t('Until {time}', { time: new Date(f.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })}${f.task ? ` · ${f.task}` : ''}` : t('Say “focus for 30 minutes”. I watch for: {list}', { list: `${f.list.slice(0, 4).join(', ')}${f.list.length > 4 ? '…' : ''}` }) })),
          f.until ? link(t('Stop'), () => act('focusstop'), { k: 'focusstop', aria: t('Stop the focus block') }) : link(t('Edit'), () => act('distractions'), { k: 'distractions', aria: t('Edit the distraction list') })) : null),
      jobGroup(),
    ] };
  }
  // Work an agent does at set times. They're made by asking (schedule_job); here they're run, paused or removed.
  function jobGroup() {
    const jobs = state.jobs ?? [];
    return group(t('Scheduled jobs'), t('Work an agent does for you at set times. Ask me to schedule one.'), jobs.length || null,
      jobs.length ? el('ul', { className: 'list', 'aria-label': t('Scheduled jobs') }, jobs.map((j) => el('li', { className: 'item mem' },
        el('span', { className: 'text', dir: 'auto', title: j.title }, j.title,
          el('small', { textContent: `${j.next}${j.repeat ? ` · ↻ ${j.repeat}` : ''}` }),
          j.last ? el('small', { className: j.bad ? 'late' : '', textContent: j.last, title: j.last }) : null),
        el('span', { className: 'row-btns' },
          link(t('Run now'), () => act(`job:run:${j.id}`), { k: `job:run:${j.id}`, aria: t('Run {name} now', { name: j.title }) }),
          link(j.paused ? t('Resume') : t('Pause'), () => act(`job:${j.paused ? 'resume' : 'pause'}:${j.id}`), { k: `job:pause:${j.id}`, aria: j.paused ? t('Resume {name}', { name: j.title }) : t('Pause {name}', { name: j.title }) }),
          armed(t('Remove'), t('Confirm'), `job:remove:${j.id}`, `job:remove:${j.id}`, t('Remove {name}', { name: j.title })))))) : el('p', { className: 'empty', textContent: t('No scheduled jobs yet.') }));
  }
  // Apps and services I use through their MCP servers. They're added by asking me (I find the server, ask before
  // connecting, and take any key in the chat input); here they're switched off, signed in to or removed.
  const CONN_STATE = { connected: (x) => (x.toolCount === 1 ? t('Connected · {n} tool', { n: x.toolCount }) : t('Connected · {n} tools', { n: x.toolCount })), 'needs-login': () => t('Needs sign-in'), 'needs-client': () => t('Needs its OAuth app'), 'needs-key': (x) => (x.error ? t('Needs a key ({error})', { error: x.error.replace(/^needs /, '') }) : t('Needs a key')),
    error: (x) => t('Not working: {error}', { error: x.error ?? t('no answer') }), off: () => t('Off'), connecting: () => t('Connecting…'), idle: () => t('Not connected yet') };
  // A remote connection's own OAuth app, for servers that won't let apps register themselves (Gmail): its client ID
  // and secret, made with the provider for the redirect address shown. The secret is sent once and never comes back
  // (the state only says one is saved); saving opens the sign-in.
  const OAUTH_REDIRECT = 'http://localhost:41999/oauth/callback'; // mcp.mjs OAUTH_REDIRECT, for a state from before it
  function oauthForm(x) {
    const id = `mcp-${x.name}`;
    const cid = el('input', { type: 'text', id: `key-${id}`, autocomplete: 'off', spellcheck: false, placeholder: t('Client ID'), 'aria-label': t('{name} OAuth client ID', { name: x.name }), maxLength: 300, value: x.clientId ?? '' });
    const sec = el('input', { type: 'password', id: `secret-${id}`, autocomplete: 'off', spellcheck: false, maxLength: 1000,
      placeholder: x.clientSecret ? t('Client secret (saved: leave empty to keep it)') : t('Client secret (if it has one)'), 'aria-label': t('{name} OAuth client secret', { name: x.name }) });
    const save = () => {
      const clientId = cid.value.trim();
      if (!clientId) return cid.focus();
      send({ type: 'panel_mcpclient', name: x.name, clientId, clientSecret: sec.value.trim() });
      sec.value = ''; closeKey();
    };
    for (const i of [cid, sec]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } });
    return el('div', { className: 'oauthform', hidden: ui.key !== id, 'data-anim': `key-${id}` },
      el('p', { className: 'hint' }, t('Create an OAuth client with the provider (Google: a Desktop app client) and allow this redirect address: '), el('code', { textContent: x.redirect ?? OAUTH_REDIRECT })),
      el('span', { className: 'px field' }, cid), el('span', { className: 'px field' }, sec),
      el('div', { className: 'keyform' }, btn(t('Save and sign in'), save, { k: `save:${id}` })));
  }
  function connectionsTab() {
    const list = state.connections ?? [];
    const { box, nav } = paged('connections', list, (x) => {
      const bad = x.state === 'error' || x.state === 'needs-key' || x.state === 'needs-login' || x.state === 'needs-client';
      const app = `mcp-${x.name}`;
      return el('li', { className: 'acct' }, el('div', { className: 'setting' },
        el('span', { id: `lbl-mcp-${x.name}` }, el('span', { className: 'acct-name' }, x.name, x.state === 'connected' ? el('span', { className: 'led on', role: 'img', 'aria-label': t('Connected'), 'data-tip': t('Connected') }) : null),
          el('small', { className: bad ? 'late' : '', textContent: (CONN_STATE[x.state] ?? CONN_STATE.idle)(x), title: x.where })),
        el('span', { className: 'row-btns' },
          x.state === 'needs-login' ? link(t('Sign in'), () => act(`mcp:login:${x.name}`, true), { k: `mcp:login:${x.name}`, aria: t('Sign in to {name}', { name: x.name }) }) : null,
          x.remote ? link(ui.key === app ? t('Cancel') : t('OAuth app'), () => toggleKey(app), { k: `addkey:${app}`, aria: t("{name}'s OAuth client ID and secret", { name: x.name }) }) : null,
          armed(t('Remove'), t('Confirm'), `mcp:remove:${x.name}`, `mcp:remove:${x.name}`, t('Remove the {name} connection and its keys', { name: x.name })),
          el('button', { className: 'px switch', type: 'button', role: 'switch', 'aria-checked': String(!!x.enabled), 'aria-labelledby': `lbl-mcp-${x.name}`, 'data-k': `mcp:sw:${x.name}`,
            on: { click: () => act(`mcp:${x.enabled ? 'off' : 'on'}:${x.name}`) } }))),
        x.remote ? oauthForm(x) : null);
    }, { label: t('Connections'), empty: t('No apps connected yet.') });
    return {
      body: [group(null, t('Apps like Linear and Notion I can use for you.'), null), el('div', { className: 'group paged' }, box)],
      foot: foot(btn(t('Connect an app'), () => act('askconnect', true), { k: 'askconnect' }), nav),
    };
  }
  // Background agents (sidecar agents.mjs): working and waiting ones first, then the earlier ones. Each opens its
  // folder, shows its report under the row (what it was asked, what it did, its files), stops while it works, or
  // leaves the list (Remove, asked first: its folder stays). New agent opens the ask field, like Connect an app.
  const startedAt = (at) => {
    if (!at) return '';
    const d = new Date(at), today = d.toDateString() === new Date().toDateString();
    return t('Started {time}', { time: d.toLocaleString([], today ? { hour: 'numeric', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) });
  };
  // A cloud agent (Claude Managed Agents, sidecar managedagents.mjs): the agent, environment and vaults made in the
  // Claude Console, an Anthropic API key and a spend cap per task. The sidecar checks them with Anthropic before saving;
  // the key goes to the Keychain and never comes back here as text (only whether one is saved, and, when asked for
  // with Connect an iPhone, inside the QR picture of the setup code).
  const CLOUD = 'cloud-agent';
  // Connect an iPhone: the sidecar's QR picture of the setup code (kind 'cloudlink'), shown for half a minute.
  let cloudLinkTimer = 0;
  // ui.cloudFor: who the code is for, while Connect an iPhone is open (a name and their vault ids, both optional).
  function hideCloudLink() { clearTimeout(cloudLinkTimer); if (ui.cloudLink || ui.cloudFor) { ui.cloudLink = ui.cloudFor = null; render(); } }
  function askCloudLink(copy = false) { send({ type: 'panel_cloudlink', name: ui.cloudFor?.name.trim() ?? '', vaults: ui.cloudFor?.vaults.trim() ?? '', ...(copy ? { copy: true } : {}) }); }
  // heldFor: the code was made while the panel was closed (the Keychain's question took its focus) and the sidecar
  // opened it again: the panel forgot who it was for when it closed, so the sidecar says.
  function showCloudLink(image, heldFor = null) {
    if (typeof image !== 'string' || !image.startsWith('data:image/svg+xml;base64,')) return;
    if (heldFor) ui.cloudFor = heldFor;
    if (!ui.cloudFor) return; // cancelled while it was being made: shown now, its Copy as text would be of another code
    clearTimeout(cloudLinkTimer);
    ui.cloudLink = image;
    cloudLinkTimer = setTimeout(hideCloudLink, 30000);
    render();
    document.querySelector('.cloudlink')?.scrollIntoView({ block: 'nearest' }); // all of it in view, without scrolling by hand
  }
  function cloudGroup() {
    const c = state.cloudAgent ?? {}, open = ui.key === CLOUD, ready = !!(c.key && c.agent && c.environment);
    // The code on show is of the settings as they were: gone once they're being changed or the key is removed.
    if ((ui.cloudLink || ui.cloudFor) && (open || !ready)) { clearTimeout(cloudLinkTimer); ui.cloudLink = ui.cloudFor = null; }
    const who = ui.cloudFor;
    const whoField = (id, prop, label, placeholder, max) => el('span', { className: 'px field' }, el('input', {
      id, value: who[prop], 'aria-label': label, placeholder, type: 'text', autocomplete: 'off', spellcheck: false, maxLength: max,
      on: { input: (e) => { who[prop] = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') askCloudLink(); else if (e.key === 'Escape') { e.stopPropagation(); hideCloudLink(); } } } }));
    if (!open) ui.cloud = null;
    else if (!ui.cloud) ui.cloud = { key: '', agent: c.agent ?? '', environment: c.environment ?? '', vaults: (c.vaults ?? []).join(', '), cap: c.cap != null ? String(c.cap) : '' };
    const f = ui.cloud;
    const field = (id, prop, label, o = {}) => el('span', { className: 'px field' }, el('input', {
      id, value: f[prop], 'aria-label': label, placeholder: o.placeholder ?? label, type: o.type ?? 'text', autocomplete: 'off', spellcheck: false, maxLength: o.max ?? 200,
      on: { input: (e) => { f[prop] = e.target.value; }, keydown: (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } } } }));
    const save = () => {
      if (!f.key.trim() && !c.key) return $(`${CLOUD}-key`)?.focus();
      if (!f.agent.trim()) return $(`${CLOUD}-agent`)?.focus();
      if (!f.environment.trim()) return $(`${CLOUD}-env`)?.focus();
      send({ type: 'panel_cloudagent', key: f.key.trim(), agent: f.agent.trim(), environment: f.environment.trim(), vaults: f.vaults.trim(), cap: f.cap.trim() });
      f.key = '';
    };
    return group(t('Cloud agent'), t('Works in Anthropic’s cloud on an agent you made in the Claude Console, with its own tools and connections. It keeps going while this Mac is off.'), null,
      el('div', { className: 'setting' },
        el('span', {}, ready ? t('Set up: {agent}', { agent: c.agent }) : t('Not set up'),
          el('small', { className: 'wrap', textContent: ready ? (c.cap ? t('Up to ${cap} per task.', { cap: c.cap }) : t('No spend cap per task.')) : t('Needs an Anthropic API key and the agent’s and environment’s ids.') })),
        el('span', { className: 'row-btns' },
          link(open ? t('Cancel') : ready ? t('Change') : t('Set up'), () => toggleKey(CLOUD), { k: `addkey:${CLOUD}`, aria: open ? t('Cancel the cloud agent setup') : t('Set up the cloud agent') }),
          c.key && !open ? armed(t('Remove key'), t('Confirm'), 'cloudkey_remove', 'cloudkey_remove', t('Remove the cloud agent’s API key')) : null)),
      // On a line of its own: the row has no room for a third action beside the agent's name.
      ready && !open && !who ? link(t('Connect an iPhone'), () => { ui.cloudFor = { name: '', vaults: '' }; render(); $(`${CLOUD}-for-name`)?.focus(); }, { k: 'cloudlink', aria: t('Make a code for Jarvis on an iPhone to scan') }) : null,
      // Whose iPhone: empty for your own. Someone else gets the same agent with their own vaults (their accounts), never yours.
      ready && !open && who && !ui.cloudLink ? el('div', { className: 'cloudlink' },
        el('small', { textContent: t('Your own iPhone: leave both empty. For someone else at home: their name and the vault with their accounts, so the agent uses theirs and not yours.') }),
        el('div', { className: 'keyform' }, whoField(`${CLOUD}-for-name`, 'name', t('Their name'), t('Name (optional)'), 40), whoField(`${CLOUD}-for-vaults`, 'vaults', t('Their vault ids, separated by commas'), t('vlt_… (optional)'), 1000)),
        el('span', { className: 'row-btns' },
          link(t('Show code'), () => askCloudLink(), { k: 'cloudlink-show', aria: t('Show the setup code for the iPhone to scan') }),
          link(t('Cancel'), hideCloudLink, { k: 'cloudlink', aria: t('Cancel connecting an iPhone') }))) : null,
      ready && !open && ui.cloudLink ? el('div', { className: 'cloudlink' },
        el('img', { src: ui.cloudLink, alt: t('A QR code with the cloud agent’s settings'), width: 200, height: 200 }),
        el('small', { textContent: `${who?.name.trim() ? `${t('For {name}.', { name: who.name.trim() })} ` : ''}${t('In Jarvis on the iPhone: Settings, then Scan from your computer. This code holds your API key, so don’t share a picture of it. It hides itself in 30 seconds.')}` }),
        el('span', { className: 'row-btns' },
          link(t('Copy as text'), () => askCloudLink(true), { k: 'cloudlink-copy', aria: t('Copy the setup code as text') }),
          link(t('Hide code'), hideCloudLink, { k: 'cloudlink', aria: t('Hide the setup code') }))) : null,
      open ? el('div', { className: 'addserver', 'data-anim': `key-${CLOUD}` },
        el('div', { className: 'keyform' }, field(`${CLOUD}-key`, 'key', t('Anthropic API key'), { type: 'password', placeholder: c.key ? t('API key (saved: type a new one to replace it)') : t('Anthropic API key'), max: 300 })),
        el('div', { className: 'keyform' }, field(`${CLOUD}-agent`, 'agent', t('Agent id'), { placeholder: 'agent_…', max: 100 }), field(`${CLOUD}-env`, 'environment', t('Environment id'), { placeholder: 'env_…', max: 100 })),
        el('div', { className: 'keyform' }, field(`${CLOUD}-vaults`, 'vaults', t('Vault ids, separated by commas'), { placeholder: t('vlt_… (optional)'), max: 1000 }), field(`${CLOUD}-cap`, 'cap', t('Spend cap per task, in US dollars'), { placeholder: t('Cap per task, $ (optional)'), max: 12 })),
        el('div', { className: 'keyform' }, btn(t('Save'), save, { k: `save:${CLOUD}` }))) : null);
  }
  // Container agents (sidecar containerrun.mjs): Claude Code with its own tools in a local Docker container. They need
  // Docker running and a Claude subscription token from `claude setup-token`, kept in the Keychain (only whether one is
  // saved comes back here).
  const CONTAINER = 'container-agent';
  function containerGroup() {
    const c = state.containerAgent ?? {}, open = ui.key === CONTAINER;
    const input = el('input', { type: 'password', id: `key-${CONTAINER}`, autocomplete: 'off', spellcheck: false, placeholder: c.key ? t('Token (saved: paste a new one to replace it)') : 'sk-ant-oat01-…', 'aria-label': t('Claude token for container agents'), maxLength: 400 });
    const save = () => { const v = input.value.trim(); if (!v) return input.focus(); send({ type: 'panel_containerkey', key: v }); input.value = ''; closeKey(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') { e.stopPropagation(); closeKey(); } });
    return group(t('Container agents'), t('Claude Code with its own tools in a Docker container on this Mac that sees only its folder and the public web. Needs Docker (Colima or Docker Desktop) running.'), null,
      el('div', { className: 'setting' },
        el('span', {}, c.key ? t('Token saved') : t('Not set up'),
          el('small', { className: 'wrap', textContent: c.key ? t('Uses your Claude subscription through this token.') : t('Run `claude setup-token` in a terminal and paste the token it prints.') })),
        el('span', { className: 'row-btns' },
          link(open ? t('Cancel') : c.key ? t('Change token') : t('Set up'), () => toggleKey(CONTAINER), { k: `addkey:${CONTAINER}`, aria: open ? t('Cancel the container agents setup') : t('Set up container agents') }),
          c.key && !open ? armed(t('Remove token'), t('Confirm'), 'containerkey_remove', 'containerkey_remove', t('Remove the container agents’ token')) : null)),
      open ? el('div', { className: 'keyform', 'data-anim': `key-${CONTAINER}` }, el('span', { className: 'px field' }, input), btn(t('Save'), save, { k: `save:${CONTAINER}` })) : null);
  }
  function agentsTab() {
    const list = state.agents ?? [];
    if (ui.report && !list.some((a) => a.id === ui.report.id)) ui.report = null;
    const { box, nav } = paged('agents', list, (a) => {
      const open = ui.report?.id === a.id, rk = `agent:report:${a.id}`;
      return el('li', { className: `item mem${open ? ' open' : ''}` },
        el('span', { className: 'text', dir: 'auto', title: a.title }, a.title,
          el('small', { className: a.state === 'failed' ? 'late' : '', textContent: [({ working: t('Working'), waiting: t('Waiting for your yes'), done: t('Done'), failed: t('Failed'), stopped: t('Stopped') })[a.state] ?? a.label, startedAt(a.started), a.sub].filter(Boolean).join(' · ') })),
        el('span', { className: 'row-btns' },
          link(t('Open folder'), () => act(`agent:folder:${a.id}`, true), { k: `agent:folder:${a.id}`, aria: t('Open the folder of {name}', { name: a.title }) }),
          link(open ? t('Hide report') : t('Report'), () => { if (open) { ui.report = null; render(rk); } else act(rk); }, { k: rk, aria: open ? t('Hide the report of {name}', { name: a.title }) : t('Show the report of {name}', { name: a.title }) }),
          a.live ? link(t('Stop'), () => act(`agent:stop:${a.id}`), { k: `agent:stop:${a.id}`, danger: true, aria: t('Stop {name}', { name: a.title }) })
            : armed(t('Remove'), t('Confirm'), `agent:remove:${a.id}`, `agent:remove:${a.id}`, t('Remove {name} from the list (its folder stays)', { name: a.title }))),
        open ? el('pre', { className: 'agent-report', dir: 'auto', tabIndex: 0, textContent: ui.report.text, 'data-anim': `report-${a.id}` }) : null);
    }, { label: t('Agents'), empty: t('No agents yet. Press New agent, or ask me to send one.'), pin: ui.report ? list.findIndex((a) => a.id === ui.report.id) : -1 });
    return {
      body: [group(null, t('Helpers that work on their own, each in its own folder.'), null),
        state.actions ? null : el('div', { className: 'setting' },
          el('span', {}, t('Agents need Allow file edits & commands'), el('small', { className: 'wrap', textContent: t('Without it only cloud and container agents can start.') })),
          link(t('Open General'), () => show('general'), { k: 'agents-general', aria: t('Open the General page to allow file edits and commands') })),
        el('div', { className: 'group paged' }, box)],
      // The cloud agent and container agents are set up on Model, Cloud & Docker: the link goes there.
      foot: foot(el('span', { className: 'row-btns' }, btn(t('New agent'), () => act('askagent', true), { k: 'askagent' }),
        link(t('Cloud & Docker'), () => { ui.tabs.model = 'runners'; show('model'); }, { k: 'agents-runners', aria: t('Set up the cloud agent and container agents, on the Model page') })), nav),
    };
  }
  // What I may do, and when I start.
  // Protected apps (sidecar handsgate.mjs): how far my hands go in terminals, code editors, password managers and
  // system settings, and the apps allowed always, each removable.
  function handsGroup() {
    const always = state.hands.always ?? [];
    return group(t('Protected apps'), t('Terminals, code editors, password managers and system settings.'), null,
      picks(t('Protected apps'), [['strict', t('Never')], ['confirm', t('Ask first')], ['free', t('Allowed')]], state.hands.level, (x) => act(`handslevel:${x}`), 'handslevel',
        { strict: t('I point at things there, but never type or click in them.'), confirm: t('I ask before I type or click in one: once, for this session or always.'), free: t('I type and click in them like any app. Buttons that delete, pay or send still ask.') }),
      always.length ? el('ul', { className: 'list', 'aria-label': t('Always allowed apps') }, always.map((a) => el('li', { className: 'item mem' },
        el('span', { className: 'text', dir: 'auto', title: a.id }, a.name, el('small', { textContent: t('Always allowed') })),
        el('span', { className: 'row-btns' }, armed(t('Remove'), t('Confirm'), `handsgrant:remove:${a.id}`, `handsgrant:remove:${a.id}`, t('Stop always allowing {name}', { name: a.name })))))) : null);
  }
  function generalPage() {
    // The interface language (i18n.mjs): Automatic follows the computer; the others are named in their own language.
    const langName = (id) => (state.uiLangs?.find(([x]) => x === id) ?? [])[1] ?? 'English';
    return [
      state.uiLangs ? group(t('Interface language'), t('Menus, this panel and the setup guide. What I say aloud follows the language you speak.'), null,
        picks(t('Interface language'), state.uiLangs.map(([id, label]) => [id, id === 'auto' ? t('Automatic') : label]), state.uiLang, (x) => act(`uilang:${x}`), 'uilang',
          { auto: t('Automatic follows your computer: now {lang}.', { lang: langName(state.uiLangAuto) }) })) : null,
      group(t('General'), t('What I may do, and when I start.'), null,
        toggle(t('Sound effects'), null, state.sound, () => act('sound'), 'sound'),
        state.notch != null ? group(t('Where I appear'), t('Beside your cursor, or from the top of the screen.'), null,
          picks(t('Where I appear'), [['off', t('Beside the cursor')], ['drop', t('Capsule')], ...(state.notchReal ? [['spread', t('Notch')]] : [])], state.notch, (x) => act(`notch_${x}`), 'notch',
            { off: t('Everything beside your cursor, as usual.'), spread: t('Everything in the notch, widening sideways.'), drop: state.notchReal ? t('Everything in a capsule that drops from the notch.') : t('Everything in a capsule at the top of the screen.') })) : null,
        state.gameMode != null ? toggle(t('Game mode'), t('In a fullscreen game, I move to a panel at the edge of the screen.'), state.gameMode, () => act('gamemode'), 'gamemode') : null,
        toggle(t('Allow file edits and commands'), t('Change files and run commands'), state.actions, () => act('actions'), 'actions'),
        state.actions ? toggle(t('Skip Allow prompts'), t('Go ahead without asking first. Blocked steps stay blocked.'), state.skipAllow, () => act('skipallow'), 'skipallow') : null,
        state.hands ? handsGroup() : null,
        state.learnSkills != null ? toggle(t('Learn skills'), t('After a long task that worked, I keep the how-to for next time.'), state.learnSkills, () => act('learnskills'), 'learnskills') : null,
        state.login ? toggle(t('Open at login'), null, state.login.on, () => act('login'), 'login') : null,
        state.sync ? el('div', { className: 'setting' },
          el('span', {}, t('Sync memory'), el('small', { title: state.sync.dir, textContent: !state.sync.dir ? t('Share reminders and memory with your other computer') : state.sync.error ? t('Not syncing: {error}', { error: state.sync.error }) : `${t('Via {folder}', { folder: state.sync.dir.split(/[\\/]/).filter(Boolean).pop() })}${state.sync.at ? ` · ${new Date(state.sync.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}` })),
          state.sync.dir ? [state.sync.paused ? link(t('Sync anyway'), () => act('syncallow'), { k: 'syncallow', danger: true, aria: t('Sync anyway, removing those items on every computer') }) : null,
            link(t('Stop'), () => act('syncstop'), { k: 'syncstop', aria: t('Stop syncing memory') })] : link(t('Set up'), () => act('syncsetup'), { k: 'syncsetup', aria: t('Set up memory sync') })) : null),
      // Help (it was on the About page): the setup guide, the logs and a diagnostics file to send.
      group(t('Help'), null, null,
        el('div', { className: 'links' },
          link(t('Setup guide'), () => act('setup', true), { k: 'setup' }),
          link(t('Show logs'), () => act('logs'), { k: 'logs' }),
          link(t('Save diagnostics'), () => act('diagnostics'), { k: 'diagnostics', aria: t('Save a diagnostics file to send when something goes wrong') }),
          // Only once there is one: the latest error anyone saw, in full, for pasting into a report.
          state.problem ? link(t('Copy last error'), copyProblem, { k: 'copy-problem' }) : null)),
    ];
  }
  // ---------------------------------------------------------------- Second brain
  // A folder of their notes the chat works from (secondbrain.mjs): an existing one, its locations found by name and
  // any of them chosen by hand, or a new one made from a parent folder and a name. The sidecar checks every path
  // (inside the home folder) and says what's there; folders are chosen in the system's dialog (pick_folder, main.rs).
  // [id, label, hint, folder name]: a function, so the words are in the interface language.
  const SB_LOCS = () => [
    ['root', t('Root'), t('Its rules (AGENTS.md); relative file paths start here')],
    ['raw', t('Raw evidence'), t('Unedited proof: I read it, never change it'), '_raw'],
    ['context', t('Context (wiki)'), t('Summarised memory, words only'), '_context'],
    ['research', t('Research'), t('Write-ups built from the context'), '_research'],
    ['projects', t('Projects'), t('Each one self-contained'), 'projects'],
    ['agents', t('Agents folder'), t('Its skills/ folder is listed beside your skills'), '.agents'],
  ];
  const SB_STATUS = () => ({ found: t('Found'), missing: t('Missing'), 'will create': t('Will create') });
  const sepOf = (p) => (/^[a-z]:\\/i.test(p) || (p.includes('\\') && !p.includes('/')) ? '\\' : '/');
  const joinPath = (dir, name) => (dir && name ? `${dir.replace(/[\\/]+$/, '')}${sepOf(dir)}${name}` : '');
  // The page's own copy of what's being set: the mode, the locations typed or found, the ones chosen by hand (never
  // refilled), the new one's parent and name, and the sidecar's last check (seq: only the latest answer counts).
  function sbInit() {
    const b = state.secondBrain ?? {}, saved = b.saved ?? {}, using = b.using ?? {};
    const form = Object.fromEntries(SB_LOCS().map(([k]) => [k, saved[k] || using[k] || '']));
    // A new one starts as ~/Desktop/<First> OS (the sidecar's name for it, the setup guide's default too); both can be changed.
    ui.sb = { savedKey: JSON.stringify(b.saved ?? null), mode: 'existing', form, over: new Set(SB_LOCS().map(([k]) => k).filter((k) => k !== 'root' && saved[k])), parent: b.home ? joinPath(b.home, 'Desktop') : '', name: b.name || 'Second Brain', status: null, found: {}, seq: 0, fill: false };
    if (form.root) sbCheck();
  }
  function sbCheck(fill = false) {
    const sb = ui.sb;
    sb.seq += 1; if (fill) sb.fill = true;
    send({ type: 'secondbrain', op: 'check', mode: sb.mode, form: sb.form, seq: sb.seq });
  }
  // Create: root is parent + name, and each location not chosen by hand is its default name in it.
  function sbDefaults() {
    const sb = ui.sb, root = joinPath(sb.parent, sb.name.trim());
    sb.form.root = root;
    for (const [k, , , name] of SB_LOCS()) if (k !== 'root' && !sb.over.has(k)) sb.form[k] = root ? joinPath(root, name) : '';
  }
  function sbMode(m) {
    const sb = ui.sb;
    if (sb.mode === m) return;
    sb.mode = m; sb.over.clear(); sb.status = null;
    if (m === 'create') sbDefaults(); else { const b = state.secondBrain ?? {}; for (const [k] of SB_LOCS()) sb.form[k] = b.saved?.[k] || b.using?.[k] || ''; }
    render(`sbmode:${m}`);
    if (sb.form.root) sbCheck(m === 'existing');
  }
  const pickFor = (title, start) => invoke('pick_folder', { title, start: start || state.secondBrain?.using?.root || null }).catch(() => null);
  async function sbChoose(k) {
    const sb = ui.sb, label = SB_LOCS().find(([x]) => x === k)[1];
    const dir = await pickFor(k === 'root' ? t('Choose your second brain folder') : t('Choose the {name} folder', { name: label.toLowerCase() }), sb.form[k] || sb.form.root);
    if (!dir) return;
    sb.form[k] = dir;
    if (k === 'root') { for (const [x] of SB_LOCS()) if (x !== 'root' && !sb.over.has(x)) sb.form[x] = ''; } else sb.over.add(k);
    render(`sbpick:${k}`); sbCheck(k === 'root');
  }
  async function sbParent() {
    const dir = await pickFor(t('Choose where to make your second brain'), ui.sb.parent);
    if (!dir) return;
    ui.sb.parent = dir; sbDefaults(); render('sbparent'); sbCheck();
  }
  // Back to what's found in the root (existing) or the default name (create).
  function sbAuto(k) {
    const sb = ui.sb;
    sb.over.delete(k);
    if (sb.mode === 'create') sbDefaults(); else sb.form[k] = sb.found?.[k] || '';
    render(`sbpick:${k}`); sbCheck();
  }
  let sbTimer = 0;
  function onBrain(m) {
    const sb = ui.sb;
    if (!sb) return;
    if (m.op === 'created') { ui.sb = null; return; } // the new state brings it in as the one in use
    if (m.op !== 'check' || m.seq !== sb.seq) return;
    sb.status = m.status; sb.found = m.found ?? {};
    if (sb.fill && sb.mode === 'existing') {
      sb.fill = false;
      for (const [k] of SB_LOCS()) if (k !== 'root' && !sb.over.has(k)) sb.form[k] = sb.found[k] || '';
      return sbCheck();
    }
    if (tab === 'secondbrain') render();
  }
  function sbRow(k, label, hint) {
    const sb = ui.sb, st = sb.status?.[k], p = sb.form[k];
    const create = sb.mode === 'create', over = sb.over.has(k);
    const line = !p ? (k === 'root' ? (create ? t('Choose a parent folder and a name') : t('Choose a folder')) : create ? t('Not made') : t('None found in the root. I look again at each new chat.'))
      : st ? (st.status === 'bad' ? st.why : `${SB_STATUS()[st.status] ?? ''}${over ? ` · ${t('chosen by hand')}` : ''}`) : t('Checking…');
    const bad = st && p && (st.status === 'bad' || st.status === 'missing');
    return el('div', { className: 'setting' },
      el('span', { id: `lbl-sb-${k}` }, label, el('small', { title: p || hint, textContent: p || hint }),
        el('small', { className: `wrap${bad ? ' late' : st?.status === 'found' || st?.status === 'will create' ? ' ok' : ''}`, textContent: line }),
        st?.warn && p ? el('small', { className: 'wrap late', textContent: st.warn }) : null),
      el('span', { className: 'links' },
        over ? link(create ? t('Default') : t('Auto'), () => sbAuto(k), { k: `sbauto:${k}`, aria: create ? t('{name}: back to the default name', { name: label }) : t('{name}: back to what is found in the root', { name: label }) }) : null,
        create && k === 'root' ? null : link(t('Choose folder…'), () => sbChoose(k), { k: `sbpick:${k}`, aria: t('Choose the {name} folder', { name: label }) })));
  }
  function secondBrainPage() {
    // Saved, cleared or made (the saved setting changed): start again from it.
    if (!ui.sb || ui.sb.savedKey !== JSON.stringify(state.secondBrain?.saved ?? null)) sbInit();
    const sb = ui.sb, b = state.secondBrain ?? {}, create = sb.mode === 'create';
    const nameField = el('span', { className: 'px field' }, el('input', {
      id: 'sb-name', value: sb.name, placeholder: t('Second brain'), 'aria-label': t('Name of the new second brain folder'), type: 'text', autocomplete: 'off', spellcheck: false, maxLength: 80,
      on: { input: (e) => { sb.name = e.target.value.replace(/[\\/:]/g, ''); sbDefaults(); clearTimeout(sbTimer); sbTimer = setTimeout(() => sbCheck(), 250); } } }));
    const using = b.using?.root;
    const save = () => send({ type: 'secondbrain', op: create ? 'create' : 'save', form: sb.form });
    return [
      group(t('Second brain'), t('A folder of your notes I work from: its rules, files and skills.'), null,
        el('div', { className: 'setting' },
          el('span', {}, t('In use'), el('small', { title: using || '', textContent: using || (b.missing ? t("Can't find {path}", { path: b.saved?.root }) : t('None yet')) }),
            b.found?.length ? el('small', { className: 'wrap', textContent: t('Found: {list}', { list: b.found.join(', ') }) }) : null),
          b.saved ? link(t('Clear'), () => act('secondbrainclear'), { k: 'secondbrainclear', aria: t('Stop using the second brain folder') }) : null),
        picks(t('How to start'), [['existing', t('Use an existing folder')], ['create', t('Create a new one')]], sb.mode, sbMode, 'sbmode',
          { existing: t('Choose its folder; I find the rest by name.'), create: t('Pick where and a name; I make the folders and starter files.') })),
      create ? group(t('New one'), t('Made with AGENTS.md and the index files. Nothing there already is written over.'), null,
        el('div', { className: 'setting' },
          el('span', {}, t('Parent folder'), el('small', { title: sb.parent, textContent: sb.parent || t('Where to make it') })),
          link(t('Choose folder…'), sbParent, { k: 'sbparent', aria: t('Choose the folder to make the second brain in') })),
        el('div', { className: 'keyform' }, nameField)) : null,
      group(t('Locations'), t('Outside the root is fine while it is in your home folder.'), null, SB_LOCS().map(([k, label, hint]) => sbRow(k, label, hint))),
      foot(el('span', { className: 'links' },
        btn(create ? t('Create') : t('Save'), save, { k: 'sbsave', kind: 'primary', disabled: !sb.form.root || SB_LOCS().some(([k]) => sb.status?.[k]?.status === 'bad') })), null),
    ];
  }
  // ---------------------------------------------------------------- What's new
  // One change per row, from whatsnew.json (written with each commit): this update's first, lit, then the rest.
  // This update: everything since the version they updated from (whatsNewFrom), else this version's own.
  let news = null;
  fetch('whatsnew.json').then((r) => r.json()).then((d) => { news = Array.isArray(d?.updates) ? d.updates : []; })
    .catch(() => { news = []; }).finally(() => { if (state && tab === 'whatsnew') render(); });
  const KIND = () => ({ new: t('New'), improved: t('Improved'), fixed: t('Fixed'), removed: t('Removed') });
  const later = (a, b) => {
    const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    return false;
  };
  function whatsNewPage() {
    if (!news) return [];
    const from = state.whatsNewFrom, now = state.version;
    const fresh = (u) => u.version == null || (from ? later(u.version, from) && !later(u.version, now) : u.version === now);
    const all = news.flatMap((u) => (u.items ?? []).map((it) => ({ ...it, version: u.version, date: u.date, fresh: fresh(u) })));
    all.sort((a, b) => b.fresh - a.fresh);
    const lit = all.filter((r) => r.fresh).length;
    const kinds = KIND();
    const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    const { box, nav } = paged('whatsnew', all, (r) => el('li', { className: `item wn${r.fresh ? ' fresh' : ''}` },
        el('div', { className: 'wn-top' },
          el('span', { className: 'wn-title', textContent: r.title }),
          el('span', { className: `wn-kind k-${r.kind}`, textContent: kinds[r.kind] ?? r.kind })),
        el('span', { className: 'wn-date', textContent: `${day(r.date)} · ${r.version ? `v${r.version}` : t('Not out yet')}` }),
        el('p', { className: 'wn-text', textContent: r.text }),
        r.fresh ? el('span', { className: 'sr-only', textContent: t('In this update.') }) : null),
    { label: t("What's new"), empty: t('Nothing here yet.') });
    return [
      el('div', { className: 'group paged' }, el('div', { className: 'ghead' },
        el('h2', {}, t("What's new"), el('span', { className: 'n', textContent: `v${now}` })),
        el('p', { textContent: lit ? (lit === 1 ? t("The lit one is what's new in this update.") : t("The lit {n} are what's new in this update.", { n: lit })) : t('Everything I changed lately, newest first.') })), box),
      foot(null, nav),
    ];
  }

  // ---------------------------------------------------------------- render
  const PANES = { home, memory, abilities: abilitiesPage, appearance: appearancePage, speaking: speakingPage, listening: listeningPage, model: modelPage, shortcuts: shortcutsPage, general: generalPage, secondbrain: secondBrainPage, whatsnew: whatsNewPage };
  // focusKey: what to focus after (a data-k, or an element id); otherwise whatever had focus keeps it.
  function render(focusKey, animate = false) {
    if (!state) return;
    const active = document.activeElement;
    // Never rebuild under someone typing a key: catch up when they leave the field.
    if (!focusKey && !animate && active?.tagName === 'INPUT' && active.closest('.pane')) { deferred = true; return; }
    deferred = false;
    const keep = focusKey ?? active?.dataset?.k ?? (active?.id?.startsWith('key-') ? active.id : null);
    hideTip();
    const scroll = $('pane-' + tab).closest('.body').scrollTop;
    head();
    const pane = $(`pane-${tab}`);
    const same = render.tab === tab; render.tab = tab;
    const before = new Set([...pane.querySelectorAll('[data-anim]')].filter(shown).map((n) => n.dataset.anim));
    // A page with a list fits it to the room left and pages it; any other page scrolls.
    const draw = () => { pane.replaceChildren(...PANES[tab]().flat().filter(Boolean));
    pane.classList.toggle('paged', !!pane.querySelector('.pagebox')); keepGone(); };
    draw();
    // Lists show as many rows as fit: drawn once to measure, again if a different number fits.
    if (fit()) draw();
    pane.closest('.body').scrollTop = scroll;
    if (same && !animate) for (const n of pane.querySelectorAll('[data-anim]')) if (shown(n) && !before.has(n.dataset.anim)) grow(n, true);
    // Rows fill in one after another (a page's worth; the rest come with the last), only when it opens or
    // the tab changes, never on the updates that arrive while it's open.
    pane.classList.toggle('enter', animate);
    if (animate) {
      let i = 0;
      for (const n of pane.children) { n.style.setProperty('--i', Math.min(i++, 10)); for (const li of n.querySelectorAll('.list > li')) li.style.setProperty('--i', Math.min(i++, 10)); }
      clearTimeout(render.t); render.t = setTimeout(() => pane.classList.remove('enter'), 600);
    }
    if (keep) (document.querySelector(`.pane [data-k="${CSS.escape(keep)}"]`) ?? document.getElementById(keep))?.focus();
  }
  document.addEventListener('focusout', (e) => { if (deferred && e.target.tagName === 'INPUT') setTimeout(() => deferred && render(), 0); });
  // The window changes size with the screen it opens on: as many rows as fit there.
  let resizeTimer = 0;
  addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => state && render(), 120); });

  // copy: the app has the full error behind this line; Copy details puts it on the clipboard (and the note stays
  // up longer, to leave time to press it).
  const copyProblem = () => send({ type: 'copy_problem', from: 'panel' });
  let noteTimer = 0;
  function note(text, bad = false, copy = false) {
    const n = $('note');
    n.replaceChildren(el('span', { textContent: text, title: text }), ...(copy ? [link(t('Copy details'), copyProblem, { k: 'note-copy' })] : []));
    n.removeAttribute('title'); n.className = `note${bad ? ' bad' : ''}`; n.hidden = false;
    clearTimeout(noteTimer); noteTimer = setTimeout(() => { n.hidden = true; }, copy ? 20000 : bad ? 9000 : 5000);
  }

  // ---------------------------------------------------------------- sidebar and keys
  const TABS = Object.keys(PANES);
  const navi = (t) => $(`nav-${t}`);
  function show(name, focus = false) {
    // Pages that became Abilities tabs (and Memory's old Skills tab) open that tab.
    if (abilityTabs().some(([id]) => id === name)) { ui.tabs.abilities = name; name = 'abilities'; }
    if (!PANES[name]) name = name === 'settings' ? 'model' : 'home';
    const changed = name !== tab;
    if (!changed && !focus) return;
    tab = name;
    disarm(); ui.key = null; ui.rec = null;
    for (const t of TABS) {
      if (t === name) navi(t).setAttribute('aria-current', 'page'); else navi(t).removeAttribute('aria-current');
      $(`pane-${t}`).hidden = t !== name;
    }
    $('pane-' + name).closest('.body').scrollTop = 0;
    render(null, changed);
    const t = navi(name);
    if (changed) { t.classList.remove('ping'); void t.offsetWidth; t.classList.add('ping'); }
    if (focus) t.focus();
  }
  // ---------------------------------------------------------------- settings search
  // Every setting's name and hint, read from the pages themselves (each drawn off screen, and each of its tabs), so the
  // index never drifts from what the pages show. Built from the current state each time the search changes.
  const fold = (x) => String(x ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  function settingsIndex() {
    const keep = { ...ui.tabs }, out = [];
    const draw = (page) => el('div', {}, ...PANES[page]().flat().filter(Boolean));
    for (const page of TABS) {
      const first = draw(page);
      const tabs = [...first.querySelectorAll('[role="tab"]')].map((b) => [b.id.replace(/^tab-/, ''), b.textContent]);
      const drawn = tabs.length ? tabs.map(([id, name]) => { ui.tabs[page] = id; return [id, name, draw(page)]; }) : [[null, null, first]];
      ui.tabs = { ...keep };
      for (const [tabId, tabName, box] of drawn) {
        // A setting row: its name, and its hint.
        for (const row of box.querySelectorAll('.setting')) {
          const span = row.querySelector(':scope > span');
          const label = span ? [...span.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() : '';
          if (label) out.push({ page, tab: tabId, tabName, label, hint: span.querySelector('small')?.textContent ?? '', kind: 'setting' });
        }
        // A titled group (Interface language, Effort): its title, its description and its choices.
        for (const g of box.querySelectorAll('.group')) {
          const h = g.querySelector(':scope > .ghead h2:not(.sr-only)');
          const label = h ? [...h.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() : '';
          if (!label) continue;
          const picks = [...g.querySelectorAll(':scope > .picks button, :scope > .picks [role="radio"]')].map((b) => b.textContent);
          out.push({ page, tab: tabId, tabName, label, hint: [g.querySelector(':scope > .ghead p')?.textContent ?? '', ...picks].join(' '), kind: 'group' });
        }
      }
    }
    return out;
  }
  const results = el('section', { className: 'pane', id: 'search-results', hidden: true, 'aria-live': 'polite' });
  document.querySelector('.body').append(results);
  const findField = $('find-settings');
  function settingsSearch() {
    const q = fold(findField.value.trim());
    results.hidden = !q;
    for (const t of TABS) $(`pane-${t}`).hidden = !!q || t !== tab;
    if (!q) return;
    const pageName = (page) => navi(page).firstChild?.textContent ?? page;
    const hits = settingsIndex().filter((x) => fold(`${x.label} ${x.hint} ${pageName(x.page)} ${x.tabName ?? ''}`).includes(q))
      .sort((a, b) => Number(!fold(a.label).includes(q)) - Number(!fold(b.label).includes(q))).slice(0, 30);
    results.replaceChildren(el('div', { className: 'group' },
      el('h2', { className: 'sr-only', textContent: t('Search results') }),
      hits.length ? el('ul', { className: 'list' }, hits.map((x) => el('li', {},
        el('button', { className: 'found-row', type: 'button', on: { click: () => openSetting(x) } },
          el('span', { className: 'found-label', textContent: x.label }),
          el('small', { textContent: [pageName(x.page), x.tabName].filter(Boolean).join(' › ') })))))
        : el('p', { className: 'empty', textContent: t('No settings match “{q}”.', { q: findField.value.trim() }) })));
  }
  // A result: its page on its tab, the setting centred and lit for a moment.
  function openSetting(x) {
    findField.value = ''; results.hidden = true;
    if (x.tab) ui.tabs[x.page] = x.tab;
    if (x.page === tab) { for (const t of TABS) $(`pane-${t}`).hidden = t !== tab; render(); } else show(x.page);
    const row = x.kind === 'group'
      ? [...$(`pane-${x.page}`).querySelectorAll('.group')].find((g) => g.querySelector(':scope > .ghead h2')?.firstChild?.textContent?.trim() === x.label)
      : [...$(`pane-${x.page}`).querySelectorAll('.setting')].find((r) => r.querySelector(':scope > span')?.firstChild?.textContent?.trim() === x.label);
    if (!row) return;
    row.classList.remove('found'); void row.offsetWidth; row.classList.add('found');
    row.scrollIntoView?.({ block: 'center', behavior: REDUCED.matches ? 'auto' : 'smooth' });
    row.querySelector('button, select, input')?.focus({ preventScroll: true });
  }
  findField.addEventListener('input', settingsSearch);
  findField.addEventListener('keydown', (e) => { if (e.key === 'Escape' && findField.value) { e.stopPropagation(); findField.value = ''; settingsSearch(); } });

  document.querySelector('.side').addEventListener('animationend', (e) => e.target.classList.remove('ping'));
  for (const t of TABS) navi(t).addEventListener('click', () => show(t));
  // Up and down walk the sidebar (Home and End jump to its ends); Tab goes on into the page.
  document.querySelector('.side').addEventListener('keydown', (e) => {
    const i = TABS.indexOf(e.target.dataset?.page);
    if (i < 0) return;
    const n = TABS.length;
    const j = e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowUp' ? (i + n - 1) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (j >= 0) { e.preventDefault(); show(TABS[j], true); }
  });
  // Changing a shortcut on the Shortcuts page: the next key with Control, Option (Alt) or Command (Win) is the new one.
  const KEY_CODE = /^(Key[A-Z]|Digit\d|F\d{1,2}|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash)$/;
  document.addEventListener('keydown', (e) => {
    const which = ui.rec;
    if (!which) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape') { ui.rec = null; render(`rec-${which}`); return; }
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key) || !KEY_CODE.test(e.code)) return;
    const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Command'].filter(Boolean);
    if (!mods.some((x) => x !== 'Shift')) { note(state.os === 'mac' ? t('Hold Control, Option or Command too.') : t('Hold Ctrl or Alt too.'), true); return; }
    ui.rec = null;
    act(`shortcut:${which}:${[...mods, e.code].join('+')}`);
    render(`rec-${which}`);
  }, true);
  // Radio groups: arrows move the choice, like the setup guide's.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented && tipFor) { e.preventDefault(); hideTip(); return; }
    if (e.key === 'Escape' && !e.defaultPrevented) { const was = ui.arm; if (ui.key) closeKey(); else if (disarm()) render(was ?? undefined); else hide(); return; }
    const tl = e.target.closest?.('[role="tablist"]');
    if (tl && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const all = [...tl.querySelectorAll('[role="tab"]')], i = all.indexOf(e.target);
      all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]?.click();
      return;
    }
    const g = e.target.closest?.('[role="radiogroup"]');
    if (!g || !['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    const all = [...g.querySelectorAll('[role="radio"]')], i = all.indexOf(e.target);
    const next = all[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
    next?.click();
    // Focus follows the choice (the group may be redrawn when the new state arrives).
    const k = next?.dataset.k;
    if (k) { next.focus(); setTimeout(() => document.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus(), 200); }
  });
  // The recent list's "2m ago" stays true while it's open.
  setInterval(() => { if (tab === 'home' && !document.hidden) render(); }, 30000);

  // Switching on and off. main.rs calls these as it shows the window and before it hides it. One listener, and it
  // only acts on the animation that's playing now: a close cut short (the window hides on the last frame, which
  // pauses it) must never finish later and blank the panel it just reopened.
  const body = $('frame');
  body.addEventListener('animationend', (e) => {
    if (e.target !== body) return;
    if (e.animationName === 'glass-in' && body.classList.contains('opening')) body.classList.remove('opening');
    else if (e.animationName === 'glass-out' && body.classList.contains('shutting')) { body.classList.remove('shutting'); body.classList.add('shut'); }
  });
  window.__panelOpen = (fromBottom = false) => {
    body.classList.remove('shut', 'shutting', 'opening');
    // Jarvis switches on with the panel, and waves if it's been a while.
    if (avatar) { avatar.kit.vanish(null, true); setTimeout(() => { avatar.appear(); if (Date.now() - seen.opened > 10 * 60e3) setTimeout(() => avatar.act('wave'), 500); seen.opened = Date.now(); }, REDUCED.matches ? 0 : 120); }
    body.classList.toggle('from-bottom', !!fromBottom);
    if (REDUCED.matches) return render(null, false);
    void body.offsetWidth;
    body.classList.add('opening');
    render(null, true);
  };
  window.__panelShut = () => {
    // A form left open closes with the panel, except the cloud agent's: its ids are copied from the Claude Console
    // one at a time, and each trip to the browser closes the panel. It stays as typed until saved or cancelled.
    disarm(); if (ui.key !== CLOUD) ui.key = null; unarmQuit();
    clearTimeout(cloudLinkTimer); ui.cloudLink = ui.cloudFor = null; // a closed panel doesn't keep the setup code
    body.classList.remove('opening');
    if (REDUCED.matches) { body.classList.add('shut'); return; }
    body.classList.add('shutting');
  };
  // A click anywhere else puts an armed Confirm back.
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest?.('#head-quit')) unarmQuit();
    if (ui.arm && !e.target.closest?.('.arm[aria-pressed="true"], .ibtn[aria-pressed="true"]')) {
      const text = document.querySelector('.pane .arm[aria-pressed="true"]');
      disarm(); calmIcons(); if (text) render(); // a tick or X goes back in place, so it can ease back
    }
  }, true);

  window.__panel = (m) => {
    // The interface language (i18n.js): pages redraw in it.
    if (m.kind === 'lang') { Jarvis.setLang?.(m); Jarvis.translateDom?.(); relabelNav(); if (state) render(); return; }
    if (m.kind === 'state') {
      const first = !state; state = m.state;
      if (ui.arm && !document.querySelector(`[data-k="${CSS.escape(ui.arm)}"]`)) ui.arm = null;
      render(null, first);
      if (m.state.tab) show(m.state.tab, true); // opened for a reason (asked with nothing signed in: the Model page)
    }
    else if (m.kind === 'note') note(m.text, m.bad, m.copy);
    else if (m.kind === 'cloudlink') showCloudLink(m.image, m.held === true ? { name: String(m.name ?? ''), vaults: String(m.vaults ?? '') } : null);
    else if (m.kind === 'cloudsaved') { if (ui.key === CLOUD) closeKey(); } // the cloud agent's form, once its save worked
    else if (m.kind === 'brain') onBrain(m);
    else if (m.kind === 'agent_report') { ui.report = { id: String(m.id), text: String(m.text ?? '') }; render(`agent:report:${m.id}`); }
    else if (m.kind === 'copied' && m.which === 'problem') note(m.ok ? t('Copied the error details. Paste them into your report.') : t("Couldn't copy the error details. Try Save diagnostics."), !m.ok);
    else if (m.kind === 'copied') {
      if (!m.ok && state?.bind?.[m.which]) { ui.bindShown.add(m.which); render(`bind-${m.which}`); }
      note(m.ok ? t('Copied. Paste it into a new custom shortcut.') : t("Couldn't copy it. Select the command and copy it instead."), !m.ok);
    }
  };
  send({ type: 'panel_open' });
  // The first show: the window was made hidden, so the switch-on is played here (main.rs's call may land
  // before this script has run).
  window.__panelOpen();

  // ---------------------------------------------------------------- browser preview
  function preview() {
    document.title = 'Jarvis panel (preview with sample data)';
    const at = Date.now(), q = new URLSearchParams(location.search);
    const CLAUDE_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
    const s = {
      version: '0.9.0', os: /Win/.test(navigator.platform) ? 'win' : 'mac',
      status: { state: 'ready', text: 'Ready' }, busy: false, canNew: true,
      model: { provider: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', providerLabel: 'Anthropic' },
      providers: [
        { id: 'anthropic', label: 'Anthropic', on: true, method: 'oauth', key: true, signedIn: true, models: [{ id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', levels: CLAUDE_LEVELS }, { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', levels: CLAUDE_LEVELS }] },
        { id: 'openai', label: 'OpenAI', on: false, method: 'oauth', key: true, models: [] },
        { id: 'gemini', label: 'Gemini', on: true, method: 'key', key: true, keySaved: true, models: [{ id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', levels: ['high'] }] },
        { id: 'moonshot', label: 'Kimi (Moonshot)', on: false, method: 'key', models: [], kinds: [
          { id: 'kimi-code', label: 'Kimi Code', billing: 'Uses your Kimi Code plan. Create the key in the Kimi Code Console.' },
          { id: 'moonshot', label: 'Moonshot', billing: 'Pay-per-token from platform.moonshot.ai.' }] },
        { id: 'local', label: 'Local models', on: q.has('local'), method: 'local', models: q.has('local') ? [{ id: 'local/ollama/qwen3-vl:8b', name: 'qwen3-vl:8b (Ollama)', levels: [] }] : [] },
        ...['xAI', 'GLM (Z.ai)', 'MiniMax', 'Xiaomi', 'DeepSeek', 'Sakana', 'OpenRouter', 'Hugging Face'].map((label) => ({ id: label.toLowerCase().replace(/\W/g, ''), label, on: false, method: 'key', models: [] })),
      ],
      // ?local: Ollama connected, LM Studio not running, and an added server whose models can't see images.
      localServers: [
        { id: 'ollama', label: 'Ollama', custom: false, baseUrl: null, on: q.has('local'), note: '' },
        { id: 'lmstudio', label: 'LM Studio', custom: false, baseUrl: null, on: q.has('local'), note: q.has('local') ? "LM Studio isn't running." : '' },
        ...(q.has('local') ? [{ id: 'gpu-box', label: 'GPU box', custom: true, baseUrl: 'http://192.168.1.40:8000/v1', on: true, note: 'None marked as seeing images. Re-add to change.' }] : []),
      ],
      loggingIn: null,
      recent: [
        { at: at - 20e3, kind: 'did', text: 'Saved to memory' },
        { at: at - 25e3, kind: 'did', text: 'Searched the web' },
        { at: at - 30e3, kind: 'ask', text: "what's a good name for the new release?" },
        { at: at - 9 * 60e3, kind: 'bad', text: "Couldn't finish: read budget.xlsx" },
        { at: at - 9.2 * 60e3, kind: 'did', text: 'Looked at your screen' },
        { at: at - 9.4 * 60e3, kind: 'ask', text: 'what does this error mean' },
      ],
      usage: { requests: 14, tokens: 31240 },
      facts: [{ id: 'f1', text: 'Prefers short answers in the morning' }, { id: 'f2', text: 'Working on the Jarvis 1.0 launch, due end of month' }, { id: 'f3', text: 'Has a cat called Miso' }],
      commitments: [{ id: 'c1', text: 'Send the launch email', when: 'Fri 7 Nov, 10:00', overdue: false }, { id: 'c2', text: 'Book the dentist', when: 'Mon 3 Nov, 09:00', overdue: true }],
      jobs: [{ id: 'j1a2b3c', title: 'Tech news', paused: false, next: 'Thu 6 Nov, 08:00', repeat: 'weekdays', last: 'Last: Summed up 6 stories on AI chips and a Mac update', bad: false },
        { id: 'j4d5e6f', title: 'Tidy Downloads', paused: true, next: 'Paused', repeat: 'Fri', last: "Didn't run: Allow File Edits & Commands is off", bad: true }],
      skills: [{ slug: 'export-figma-frames', name: 'Export Figma frames', description: 'When they want frames out of Figma as PNGs at 2x.' },
        { slug: 'weekly-invoice', name: 'Weekly invoice', description: 'When making the Friday invoice in Numbers from the hours sheet.' }], learnSkills: true,
      agents: [{ id: 'a3d', title: 'Tidy Downloads', state: 'waiting', label: 'Waiting for your yes', started: at - 4 * 60e3, sub: null, live: true },
        { id: 'a2c', title: 'Flights to Tokyo', state: 'working', label: 'Working', started: at - 9 * 60e3, sub: 'Scout', live: true },
        { id: 'a4e', title: 'Pitch slides', state: 'failed', label: 'Failed', started: at - 3 * 3600e3, sub: 'Writer', live: false },
        { id: 'a1b', title: 'Woof page', state: 'done', label: 'Done', started: at - 26 * 3600e3, sub: null, live: false }],
      connections: [{ name: 'linear', remote: true, where: 'https://mcp.linear.app/mcp', enabled: true, state: 'connected', toolCount: 23, error: null },
        { name: 'notion', remote: true, where: 'https://mcp.notion.com/mcp', enabled: true, state: 'needs-login', toolCount: 0, error: 'Requires login.' },
        { name: 'everything', remote: false, where: 'npx -y @modelcontextprotocol/server-everything', enabled: true, state: 'error', toolCount: 0, error: 'spawn npx ENOENT' },
        { name: 'files', remote: false, where: 'npx -y @modelcontextprotocol/server-filesystem ~/Desktop', enabled: false, state: 'off', toolCount: 0, error: null },
        { name: 'gmail', remote: true, where: 'https://gmailmcp.googleapis.com/mcp/v1', enabled: true, state: 'needs-client', toolCount: 0, error: 'Incompatible auth server: does not support dynamic client registration', redirect: 'http://localhost:41999/oauth/callback', clientId: null, clientSecret: false }],
      uiLang: 'auto', uiLangs: [['auto', 'Automatic'], ['en', 'English'], ['es', 'Español']], uiLangNow: 'en', uiLangAuto: 'en',
      name: 'JARVIS', look: 'jarvis', looks: [['jarvis', 'JARVIS'], ['glayos', 'GlayOS'], ['ultren', 'Ultren'], ['sarah', 'Sarah'], ['adrian', 'Adrian'], ['rita', 'Rita X']],
      size: 'default', sizes: [['default', 'Default'], ['small', 'Small'], ['cursor', 'Cursor']],
      replies: 'voice', fishKey: true, fishModel: 'drama-3', fishFree: false,
      // ?tts=gemini: Gemini as the voice, its key saved.
      tts: new URLSearchParams(location.search).get('tts') === 'gemini' ? 'gemini' : 'fish', geminiKey: new URLSearchParams(location.search).get('tts') === 'gemini', geminiVoice: 'Kore',
      geminiVoices: [['Zephyr', 'Bright'], ['Puck', 'Upbeat'], ['Charon', 'Informative'], ['Kore', 'Firm']].map(([id, style]) => ({ id, style })),
      // &shared: speaking with the AI's Gemini key, none saved for the voice.
      geminiShared: new URLSearchParams(location.search).has('shared'), geminiModel: 'gemini-3.8-flash-lite-tts',
      geminiModels: [{ id: 'gemini-3.8-flash-lite-tts', name: 'Flash Lite', per10s: 0.0015 }, { id: 'gemini-3.8-flash-tts', name: 'Flash', per10s: 0.00225 }],
      fishModels: [{ id: 'drama-3', name: 'Drama 3', perM: 50, promo: { perM: 10, until: '2026-12-01T08:00:00Z' } }, { id: 's2.1-pro', name: 'S2.1 Pro', perM: 15 }],
      // Hybrid models: a job on a model picked here (the sidecar sends these; active is the one a heavy job is on right now).
      hybrid: { on: true, jobs: [
        { kind: 'code', label: 'Coding and commands', value: '' },
        { kind: 'computer', label: 'Computer use', value: 'anthropic:claude-sonnet-5' },
        { kind: 'web', label: 'Web research', value: '' },
        { kind: 'draw', label: 'Drawing', value: '' },
        { kind: 'agents', label: 'Background agents', value: '' } ], active: '' },
      // Subagents: Scout has its own model, Builder follows hybrid's coding model (none set here, so it is off the crew).
      subagents: { on: true, delegate: 'auto', crew: [
        { id: 'scout', label: 'Scout', hint: 'Web research.', value: 'gemini:gemini-3.8-flash', via: 'own', uses: 'gemini:gemini-3.8-flash' },
        { id: 'builder', label: 'Builder', hint: 'Code, pages and scripts.', value: '', via: 'hybrid', uses: 'anthropic:claude-sonnet-5' },
        { id: 'writer', label: 'Writer', hint: 'Documents, slides and copy.', value: '', via: '', uses: '' } ] },
      // If a limit is reached: backups 1 and 2 (the Gemini model is free while Claude is at its limit, so it's in use).
      fallbacks: { on: true, slots: ['gemini:gemini-3.8-flash', ''], limited: [{ label: 'Claude', until: at + 40 * 60e3 }], using: 'gemini:gemini-3.8-flash' },
      // Effort per slot: '' is automatic (low); computer use is set to High, and backup 1 (Gemini, which only thinks at High) too.
      efforts: { default: '', computer: 'high', code: '', agents: '', draw: '', web: '', backup1: 'high', backup2: '' },
      voice: { on: true, keys: '⌃⌥', ready: true, mac: true, lang: 'auto', langOnline: null, studioSpeak: 'short', mute: true, autoListen: q.has('listen'), listenEvery: false, listenSecs: 8, listenChoices: [3, 5, 8, 10, 15], mics: [{ id: 'BuiltIn', name: 'MacBook Pro Microphone' }, { id: 'airpods', name: 'AirPods Pro' }], mic: '', micAuto: 'MacBook Pro Microphone', wake: !q.has('nowake'), wakeWord: false, wakeName: 'Jarvis', download: null }, askKeys: '⌥⌘', brief: { on: true, todoist: false, canTodoist: true }, focus: { until: null, task: '', list: ['YouTube', 'Reddit', 'X', 'Steam', 'Netflix'], custom: false }, sync: { dir: '', at: null, error: null, paused: false }, secondBrain: { saved: null, using: null, missing: false, found: [], home: '/Users/you' }, shortcuts: { talk: { value: 'control+option', pairs: [['control+option', 'Control+Option'], ['option+command', 'Option+Command'], ['control+command', 'Control+Command'], ['control+shift', 'Control+Shift'], ['option+shift', 'Option+Shift']] }, keys: [{ id: 'summon', words: 'Control+Option+S' }, { id: 'snap', words: 'Control+Option+A' }, { id: 'list', words: 'Control+Option+L' }] }, writeKeys: { value: 'option+command', pairs: [['option+command', 'Option+Command'], ['control+command', 'Control+Command'], ['control+shift', 'Control+Shift'], ['option+shift', 'Option+Shift']] },
      sound: true, notch: q.has('notch') || q.has('capsule') ? 'drop' : null, notchReal: q.has('notch'), actions: false, skipAllow: false, hands: { level: 'confirm', always: [{ id: 'com.apple.Terminal', name: 'Terminal' }] }, login: { on: true },
      update: { available: new URLSearchParams(location.search).has('update') && new URLSearchParams(location.search).get('update') !== 'failed' ? '0.9.1' : null, installing: false, checking: false, result: null },
      intro: false,
    };
    if (q.has('busy')) Object.assign(s, { busy: true, status: { state: 'busy', text: 'Reading notes.md' } });
    if (q.has('empty')) Object.assign(s, { recent: [], facts: [], commitments: [], jobs: [], skills: [], connections: [], agents: [], usage: null });
    if (q.has('many')) {
      const things = ['Prefers short answers', 'Drinks oat flat whites', 'Works late on Thursdays', 'Has a cat called Miso', 'Training for a 10k in March', 'Learning Japanese', 'Uses Figma for design', 'Ships on Fridays', 'Allergic to peanuts', 'Sister is called Ana'];
      s.facts = Array.from({ length: 100 }, (_, i) => ({ id: `f${i}`, text: `${things[i % things.length]}${i >= things.length ? ` (${Math.floor(i / things.length) + 1})` : ''}` }));
      s.commitments = Array.from({ length: 14 }, (_, i) => ({ id: `c${i}`, text: `Follow up on item ${i + 1}`, when: 'Fri 7 Nov, 10:00', overdue: i < 2 }));
      s.recent = Array.from({ length: 30 }, (_, i) => ({ ...s.recent[i % s.recent.length], at: at - i * 70e3 }));
    }
    // ?problem: an error was shown earlier (General's Help gets Copy last error). ?note=bad: a failed save, with Copy details.
    // ?update=failed: the last check for updates failed (the button's tooltip says why).
    if (q.has('problem') || q.get('note') === 'bad') s.problem = { code: 'E30', at };
    if (q.get('note') === 'bad') setTimeout(() => window.__panel({ kind: 'note', text: "That key didn't save (E30). Try again.", bad: true, copy: true }), 400);
    if (q.get('update') === 'failed') s.update.result = { ok: false, error: "Couldn't check for updates. Check your internet." };
    if (q.has('checking')) s.update.checking = true;
    // ?studio: VoiceStudio is the voice provider (?studio=off: it isn't running; ?studio=engine: its engine isn't ready; ?studio=empty: no saved voices).
    const STUDIO = {
      on: { ok: true, engine: 'OmniVoice', voices: [{ id: 'a642d572', name: 'Ben' }, { id: 'fa08aff1', name: 'British · Female · Young Adult · High' }], voice: 'fa08aff1' },
      empty: { ok: true, engine: 'KittenTTS', voices: [], voice: null },
      off: { ok: false, reason: 'offline', message: 'Run VoiceStudio first.' },
      engine: { ok: false, reason: 'engine', message: "VoiceStudio's voice engine isn't ready (CosyVoice): not installed. Pick or install an engine in VoiceStudio, then press Check again." },
    };
    if (q.has('studio')) Object.assign(s, { tts: 'voicestudio', studio: STUDIO[q.get('studio')] ?? STUDIO.on });
    if (q.has('uptodate')) s.update.result = { ok: true, at: Date.now() + 60e3 };
    // ?v=0.1.36&from=0.1.35: What's new as it looks just after updating from one version to the other.
    if (q.get('v')) s.version = q.get('v');
    if (q.get('from')) s.whatsNewFrom = q.get('from');
    if (q.get('tab')) setTimeout(() => { if (q.get('mtab')) ui.mtab = q.get('mtab'); if (q.get('atab')) ui.tabs.abilities = q.get('atab'); if (q.get('modeltab')) ui.tabs.model = q.get('modeltab'); show(q.get('tab')); }, 0);
    setTimeout(() => window.__panel({ kind: 'state', state: s }), 0);
    return async (cmd, args) => {
      if (cmd === 'pick_folder') return '/Users/you/Documents/Notes';
      if (cmd !== 'sidecar_send') return null;
      console.log('[preview] would send', JSON.stringify(args.msg));
      // A look change comes back as new state, as from the sidecar, so Jarvis's reaction can be seen.
      if (args.msg?.type === 'copy_problem') setTimeout(() => window.__panel({ kind: 'copied', which: 'problem', ok: q.get('copy') !== 'fail' }), 150);
      const id = args.msg?.id ?? '';
      if (id.startsWith('size:')) { s.size = id.slice(5); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('tts:')) { s.tts = id.slice(4); s.studio = s.tts === 'voicestudio' ? STUDIO[q.get('studio')] ?? STUDIO.on : null; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('studiovoice:') && s.studio) { s.studio.voice = id.slice(12) === 'default' ? null : id.slice(12); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'secondbrainclear') { s.secondBrain = { saved: null, using: null, missing: false, found: [] }; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      // The Second brain page's checks and saves, answered with sample results (everything there, or to be made).
      const sbm = args.msg;
      if (sbm?.type === 'secondbrain' && sbm.op === 'check') {
        const status = Object.fromEntries(Object.entries(sbm.form).map(([k, v]) => [k, v ? { path: v, status: sbm.mode === 'create' ? 'will create' : 'found' } : { path: '', status: 'unset' }]));
        const r = sbm.form.root, found = r && sbm.mode !== 'create' ? { raw: `${r}/_raw`, context: `${r}/_context`, research: '', projects: `${r}/projects`, agents: `${r}/.agents` } : {};
        setTimeout(() => window.__panel({ kind: 'brain', op: 'check', seq: sbm.seq, status, found }), 80);
      }
      if (sbm?.type === 'secondbrain' && (sbm.op === 'save' || sbm.op === 'create')) {
        s.secondBrain = { saved: { ...sbm.form }, using: { ...sbm.form }, missing: false, found: ['raw', 'context (wiki)', 'projects', 'skills'] };
        setTimeout(() => window.__panel({ kind: 'state', state: s }), 120);
      }
      if (id === 'lite') { s.lite = !s.lite; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'hybrid') { s.hybrid.on = !s.hybrid.on; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id === 'backups') { s.fallbacks.on = !s.fallbacks.on; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (id.startsWith('effort_')) { const at = id.indexOf(':'); s.efforts[id.slice(7, at)] = id.slice(at + 1); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && ['autolisten', 'listenevery'].includes(id)) { const k = id === 'autolisten' ? 'autoListen' : 'listenEvery'; s.voice[k] = !s.voice[k]; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && id.startsWith('speechlang:')) { s.voice.lang = id.slice(11); s.voice.langOnline = ['ar-SA', 'he-IL'].includes(s.voice.lang) ? true : null; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      if (s.voice && id.startsWith('listensecs:')) { s.voice.listenSecs = Number(id.slice(11)); setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      // Removing a row (a skill, connection, job, fact or commitment) comes back as new state, as from the sidecar.
      const gone = [[/^skill:forget:(.+)$/, 'skills', (x, v) => x.slug === v], [/^mcp:remove:(.+)$/, 'connections', (x, v) => x.name === v], [/^job:remove:(.+)$/, 'jobs', (x, v) => x.id === v], [/^agent:remove:(.+)$/, 'agents', (x, v) => x.id === v],
        [/^forget:(.+)$/, 'facts', (x, v) => x.id === v], [/^(?:done|drop):(.+)$/, 'commitments', (x, v) => x.id === v]].find(([re]) => re.test(id));
      if (gone) { const v = id.match(gone[0])[1]; s[gone[1]] = s[gone[1]].filter((x) => !gone[2](x, v)); setTimeout(() => window.__panel({ kind: 'state', state: s }), Number(q.get('lag') ?? 120)); }
      if (id.startsWith('agent:report:')) setTimeout(() => window.__panel({ kind: 'agent_report', id: id.slice(13), text: `${id.slice(13)} "Woof page" (maker): done.\n## Run 1 · 2026-11-13 14:05 · done\nAsked: A landing page for Woof & Co, blue theme.\nOutcome: Made the landing page.\nFiles:\nfiles/index.html\nfiles/style.css` }), 120);
      if (id.startsWith('look:')) { s.look = id.slice(5); s.name = s.looks.find(([v]) => v === s.look)?.[1] ?? s.name; setTimeout(() => window.__panel({ kind: 'state', state: s }), 120); }
      return null;
    };
  }
})();

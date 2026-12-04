// The card look shared by the Sidekick's own UI (bubbles, the thinking tag, task tags, the step list): Liquid Glass,
// painted (a transparent window can't blur the desktop behind it): rounded smoked glass with a light from the top, a
// specular rim brightest top-left, a soft shadow, and capsule chips, the picked one teal-lit. Martian Mono for text.
(() => {
  const R = window.Jarvis;
  if (!R || typeof document === 'undefined') return;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ACC = '#78ffe2', HOT = '#e6fffa', MID = '#28c4b8', DEEP = '#0e5c60', EDGE = 'rgba(3,39,34,0.6)';
  const GLASS = 'rgba(18,22,27,0.78)', TEXT = '#f2fbf9', DIM = '#8ab8b0', CORAL = '#ff8a7a', NOTE = '#e9a196';
  const MONO = '"Martian Mono", "Jarvis Arabic", ui-monospace, monospace';
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const rgba = (h, a) => `rgba(${hex(h).join(',')},${a})`;

  // The outline, clockwise from the top-left; tail: { side: 'top'|'right'|'bottom'|'left', at, to: [x, y] } adds a
  // stepped tail on that side, centred at `at` along it and stepping toward the point `to`.
  function stepped(x, y, w, h, c = 8, tail = null) {
    const s = c / 2, b = y + h, r = x + w;
    const pts = [[x + c, y], [r - c, y], [r - c, y + s], [r - s, y + s], [r - s, y + c], [r, y + c], [r, b - c], [r - s, b - c], [r - s, b - s], [r - c, b - s], [r - c, b],
      [x + c, b], [x + c, b - s], [x + s, b - s], [x + s, b - c], [x, b - c], [x, y + c], [x + s, y + c], [x + s, y + s], [x + c, y + s]];
    if (!tail) return pts;
    // Each side as the path walks it: where it starts, its direction, its outward normal, and the point it follows.
    const SIDE = { top: [[x, y], [1, 0], [0, -1], 0], right: [[r, y], [0, 1], [1, 0], 5], bottom: [[r, b], [-1, 0], [0, 1], 10], left: [[x, b], [0, -1], [-1, 0], 15] }[tail.side];
    if (!SIDE) return pts;
    const [o, e, n, after] = SIDE, len = Math.abs(e[0]) ? w : h;
    // Position along the walked side, kept clear of the corners.
    const w0 = tail.w ?? 12, along = clamp(Math.abs(e[0]) ? (tail.at - o[0]) * e[0] : (tail.at - o[1]) * e[1], c + w0 / 2 + 2, len - c - w0 / 2 - 2);
    const base = [o[0] + e[0] * along, o[1] + e[1] * along];
    const to = tail.to ?? [base[0] + n[0] * 14, base[1] + n[1] * 14];
    const depth = clamp((to[0] - base[0]) * n[0] + (to[1] - base[1]) * n[1], 6, tail.max ?? 18), shift = (to[0] - base[0]) * e[0] + (to[1] - base[1]) * e[1];
    const hs = depth / 3, ws = [w0, w0 * 0.66, w0 * 0.33], ds = [0, shift * 0.45, shift * 0.8];
    const P = (a, d) => [base[0] + e[0] * a + n[0] * d, base[1] + e[1] * a + n[1] * d];
    const t = [P(-ws[0] / 2, 0), P(-ws[0] / 2, hs), P(ds[1] - ws[1] / 2, hs), P(ds[1] - ws[1] / 2, 2 * hs), P(ds[2] - ws[2] / 2, 2 * hs), P(ds[2] - ws[2] / 2, 3 * hs),
      P(ds[2] + ws[2] / 2, 3 * hs), P(ds[2] + ws[2] / 2, 2 * hs), P(ds[1] + ws[1] / 2, 2 * hs), P(ds[1] + ws[1] / 2, hs), P(ws[0] / 2, hs), P(ws[0] / 2, 0)];
    pts.splice(after + 1, 0, ...t);
    return pts;
  }
  const steppedPath = (x, y, w, h, c, tail) => { const p = new Path2D(); stepped(x, y, w, h, c, tail).forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1]))); p.closePath(); return p; };

  // A rounded rectangle, corners of radius r, clockwise from the top-left; tail: { side, at, to, w, max } adds a
  // smooth pointed tail on that side, its base centred at `at` along it, its tip toward the point `to` (as stepped()).
  function glassPath(x, y, w, h, r = 14, tail = null) {
    r = clamp(r, 0, Math.min(w, h) / 2);
    const b = y + h, R = x + w, p = new Path2D();
    const SIDES = { top: [[x, y], [1, 0], [0, -1]], right: [[R, y], [0, 1], [1, 0]], bottom: [[R, b], [-1, 0], [0, 1]], left: [[x, b], [0, -1], [-1, 0]] };
    const addTail = (side) => {
      if (!tail || tail.side !== side || !SIDES[side]) return;
      const [o, e, n] = SIDES[side], len = Math.abs(e[0]) ? w : h, w0 = tail.w ?? 12;
      const along = clamp(Math.abs(e[0]) ? (tail.at - o[0]) * e[0] : (tail.at - o[1]) * e[1], r + w0 / 2 + 2, len - r - w0 / 2 - 2);
      const base = [o[0] + e[0] * along, o[1] + e[1] * along], to = tail.to ?? [base[0] + n[0] * 14, base[1] + n[1] * 14];
      const depth = clamp((to[0] - base[0]) * n[0] + (to[1] - base[1]) * n[1], 6, tail.max ?? 18), shift = clamp((to[0] - base[0]) * e[0] + (to[1] - base[1]) * e[1], -w0, w0);
      const P = (a, d) => [base[0] + e[0] * a + n[0] * d, base[1] + e[1] * a + n[1] * d], tip = P(shift * 0.8, depth);
      const a0 = P(-w0 / 2, 0), c0 = P(-w0 / 6 + shift * 0.3, depth * 0.45), c1 = P(w0 / 6 + shift * 0.3, depth * 0.45), a1 = P(w0 / 2, 0);
      p.lineTo(a0[0], a0[1]); p.quadraticCurveTo(c0[0], c0[1], tip[0], tip[1]); p.quadraticCurveTo(c1[0], c1[1], a1[0], a1[1]);
    };
    p.moveTo(x + r, y); addTail('top'); p.lineTo(R - r, y); p.arcTo(R, y, R, y + r, r);
    addTail('right'); p.lineTo(R, b - r); p.arcTo(R, b, R - r, b, r);
    addTail('bottom'); p.lineTo(x + r, b); p.arcTo(x, b, x, b - r, r);
    addTail('left'); p.lineTo(x, y + r); p.arcTo(x, y, x + r, y, r);
    p.closePath();
    return p;
  }
  // The corner a card of this `corner` (the old stepped size) gets: 8 → 16; the thought bubble's dots (2 and less) are round.
  const radius = (corner, w, h) => (corner <= 2 ? Math.min(w, h) / 2 : Math.min(corner * 2, Math.min(w, h) / 2));

  // Liquid Glass: smoked glass with a light from the top and a soft shadow, then the rim — light catching its top-left
  // edge, fainter round the rest. `edge` (a colour other than the accent: a fail's coral) tints the glass and its rim.
  function chrome(c, x, y, w, h, o = {}) {
    const path = o.path || glassPath(x, y, w, h, radius(o.corner ?? 8, w, h), o.tail), tint = o.edge && o.edge !== ACC ? o.edge : null;
    c.save();
    c.fillStyle = GLASS; c.shadowColor = 'rgba(0,0,0,0.32)'; c.shadowBlur = 18; c.shadowOffsetY = 6; c.fill(path);
    c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetY = 0;
    const light = c.createLinearGradient(x, y, x, y + Math.min(h, 90));
    light.addColorStop(0, 'rgba(255,255,255,0.13)'); light.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = light; c.fill(path);
    if (tint) { c.fillStyle = rgba(tint, 0.14); c.fill(path); }
    if (o.glint !== false && w > 24) {
      const rim = c.createLinearGradient(x, y, x + w, y + h);
      rim.addColorStop(0, 'rgba(255,255,255,0.6)'); rim.addColorStop(0.45, 'rgba(255,255,255,0.16)'); rim.addColorStop(1, 'rgba(255,255,255,0.1)');
      c.strokeStyle = rim;
    } else c.strokeStyle = 'rgba(255,255,255,0.22)';
    c.lineWidth = 1; c.stroke(path);
    if (tint) { c.strokeStyle = rgba(tint, 0.55); c.stroke(path); }
    c.restore();
  }

  const meas = document.createElement('canvas').getContext('2d');
  const textW = (s, font) => { meas.font = font; return meas.measureText(String(s ?? '')).width; };
  // Words typing themselves in; the last couple land white. Returns the full width.
  function typed(c, str, x, y, font, color, u = 1, o = {}) {
    str = String(str ?? '');
    c.save(); c.font = R.rtlFont ? R.rtlFont(str, font) : font; c.textBaseline = o.baseline || 'middle'; c.textAlign = 'left';
    const full = c.measureText(str).width, x0 = o.anchor === 'middle' ? x - full / 2 : o.anchor === 'end' ? x - full : x;
    const n = Math.floor(str.length * clamp(u, 0, 1));
    if (n >= str.length) { c.fillStyle = color; c.fillText(str, x0, y); }
    else if (n > 0) { const head = str.slice(0, Math.max(0, n - 2)); c.fillStyle = color; c.fillText(head, x0, y); c.fillStyle = '#ffffff'; c.fillText(str.slice(head.length, n), x0 + c.measureText(head).width, y); }
    c.restore();
    return full;
  }
  // Lines of at most w px (a word wider than a line is broken); past max rows the last one ends in an ellipsis.
  function wrapRows(str, w, font, max = Infinity) {
    meas.font = font;
    const fits = (t) => meas.measureText(t).width <= w, rows = [];
    for (const para of String(str ?? '').split('\n')) {
      let row = '';
      for (let wd of para.split(/\s+/).filter(Boolean)) {
        const tr = row ? `${row} ${wd}` : wd;
        if (fits(tr)) { row = tr; continue; }
        if (row) { rows.push(row); row = ''; }
        while (!fits(wd)) { let k = wd.length - 1; while (k > 1 && !fits(wd.slice(0, k))) k--; rows.push(wd.slice(0, k)); wd = wd.slice(k); }
        row = wd;
      }
      rows.push(row);
    }
    if (rows.length > max) {
      const rest = rows.splice(max), full = `${rows[max - 1]} ${rest.join(' ')}`;
      let last = full;
      while (last && !fits(`${last}…`)) last = last.slice(0, -1);
      // End on a whole word when one is close, rather than mid-word.
      const sp = last.lastIndexOf(' ');
      if (full[last.length] !== ' ' && sp > last.length * 0.6) last = last.slice(0, sp);
      rows[max - 1] = `${last.trimEnd()}…`;
    }
    return rows;
  }
  // A hand-drawn ring: a slightly wobbly circle that overshoots where it closes, the same each time for one seed.
  const ringPts = (cx, cy, r, seed = 0) => Array.from({ length: 34 }, (_, i) => {
    const a = -2.2 + (i / 30) * Math.PI * 2, k = 1 + 0.06 * Math.sin(i * 1.7 + seed) + (i > 28 ? 0.08 : 0);
    return [cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k];
  });
  // The pen's stroke (a dark edge so it reads on white, then the colour with a soft glow), drawn up to u of its length.
  function pen(c, pts, color, w = 2.2, u = 1) {
    const n = Math.max(2, Math.ceil(pts.length * clamp(u, 0, 1)));
    if (u <= 0) return;
    const path = new Path2D(); pts.slice(0, n).forEach((q, i) => (i ? path.lineTo(q[0], q[1]) : path.moveTo(q[0], q[1])));
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = EDGE; c.lineWidth = w + 2; c.stroke(path);
    c.shadowColor = rgba(color, 0.7); c.shadowBlur = 6; c.strokeStyle = color; c.lineWidth = w; c.stroke(path);
    c.restore();
  }

  // A capsule button: filled is teal-lit glass (the picked or main choice), otherwise clear glass with a light rim; both
  // with light ink. focus adds a bright ring, so the keyboard's choice shows; down presses it in a little.
  const CHIP_F = `700 11px ${MONO}`;
  const chipW = (label) => Math.round(textW(label, CHIP_F) + 22);
  function chip(c, x, y, w, h, label, o = {}) {
    c.save();
    const r = h / 2;
    if (o.focus) { c.strokeStyle = HOT; c.lineWidth = 2; c.stroke(glassPath(x - 3.5, y - 3.5, w + 7, h + 7, r + 3.5)); }
    if (o.down) c.translate(0, 1);
    const face = glassPath(x, y, w, h, r), g = c.createLinearGradient(x, y, x, y + h);
    if (o.filled) { g.addColorStop(0, rgba(ACC, o.hover ? 0.6 : 0.46)); g.addColorStop(1, rgba(ACC, o.hover ? 0.38 : 0.26)); }
    else { g.addColorStop(0, `rgba(255,255,255,${o.hover ? 0.22 : 0.15})`); g.addColorStop(1, `rgba(255,255,255,${o.hover ? 0.1 : 0.05})`); }
    c.fillStyle = GLASS; c.fill(face); c.fillStyle = g; c.fill(face);
    c.strokeStyle = o.filled ? 'rgba(170,255,240,0.75)' : 'rgba(255,255,255,0.3)'; c.lineWidth = 1; c.stroke(face);
    if (o.filled) { c.shadowColor = rgba(ACC, 0.45); c.shadowBlur = 10; c.stroke(face); c.shadowBlur = 0; c.shadowColor = 'transparent'; }
    c.font = CHIP_F; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffffff';
    c.fillText(String(label ?? ''), x + w / 2, y + h / 2 + 0.5);
    c.restore();
  }

  R.glass = { ACC, HOT, MID, DEEP, EDGE, GLASS, TEXT, DIM, CORAL, NOTE, MONO, rgba, stepped, steppedPath, glassPath, chrome, textW, typed, wrapRows, ringPts, pen, chip, chipW, CHIP_H: 23 };
})();

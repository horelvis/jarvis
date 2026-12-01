// Robot looks: full-colour characters (PNG art in jarvis/looks), drawn as pictures over the LED layer instead of
// in it. The picture moves as a whole: a slow bob and breath at rest, a squash on a boop, a lean into the way it
// moves, a bounce with the voice, a shake when upset, a sway on a wave. It can't blink or move a mouth.
// 10-dither.js asks place() where the picture goes each frame and draws it in draw(); at cursor size the pixel arrow
// is drawn on the grid (arrow()) with the picture beside it. The notch lens shows its head and shoulders (lens()).
// They join Jarvis.people, so every page that picks a look by id finds them; image: true tells them apart.
(() => {
  const R = window.Jarvis;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  // id → the file in jarvis/looks. The names, voices and greetings are the sidecar's (sidekick.mjs LOOKS).
  const IDS = ['max', 'luna', 'victor', 'elena', 'leo', 'ada', 'marco', 'nova', 'bruno', 'aria'];
  // The pictures sit next to this script: jarvis/looks/ from the overlay, ../jarvis/looks/ from the panel and the guide.
  const BASE = (() => {
    try { return new URL('looks/', document.currentScript.src).href; } catch { return 'jarvis/looks/'; }
  })();
  const ARROW = ['4', '44', '444', '4444', '44', '.4'];

  // The picture and the box its opaque pixels fill (the art has empty margins), found once it loads.
  const pictures = {};
  const picture = (id) => {
    let p = pictures[id];
    if (p) return p;
    p = pictures[id] = { img: null, box: null };
    if (typeof Image === 'undefined') return p;
    const img = new Image();
    img.onload = () => { p.box = opaqueBox(img); p.img = img; };
    img.src = `${BASE}${id}.png`;
    return p;
  };
  const opaqueBox = (img) => {
    const w = img.naturalWidth, h = img.naturalHeight, full = [0, 0, w, h];
    try {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = -1, y1 = -1;
      for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
        if (d[(y * w + i) * 4 + 3] < 24) continue;
        if (i < x0) x0 = i; if (i > x1) x1 = i; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      return x1 < 0 ? full : [x0, y0, x1 + 1, y1 + 1];
    } catch { return full; }
  };

  // Talking: the real voice when it's playing, else a made-up level while it talks (as the people do).
  const level = (st) => {
    if (st.mode === 'talk' && st.voice != null) return clamp(st.voice * 1.4, 0, 1);
    if (st.mode === 'talk') return clamp(0.5 + 0.5 * Math.sin(st.t * 13) * Math.abs(Math.sin(st.t * 3.1 + 1)), 0, 1);
    return 0;
  };
  // A spring for the lean, so it eases into a move and settles after it instead of snapping.
  const lean = (st, want) => {
    const s = (st.robotLean ??= { x: 0, v: 0 }), dt = Math.min(0.05, st.dt ?? 0.016);
    s.v += ((want - s.x) * 60 - s.v * 9) * dt; s.x += s.v * dt;
    return s.x;
  };

  const robot = (id) => ({
    image: true,
    // Where the picture goes: centred on (x, y) in CSS px, h tall. Null until it has loaded.
    // Returns { img, src: [x, y, w, h] in the picture, x, y (its centre), w, h, rot, kx, ky } for the kit to draw,
    // turned and squashed about its feet.
    place(x, y, h, st) {
      const p = picture(id);
      if (!p.img) return null;
      const [sx0, sy0, sx1, sy1] = p.box, sw = sx1 - sx0, sh = sy1 - sy0;
      const t = st.t ?? 0, A = st.act, a = st.actA ?? 0, lvl = level(st);
      const breath = Math.sin(t * 2.2);
      const sq = clamp((st.sq ?? 0) * 0.06, -0.22, 0.22);
      const asleep = (st.sleepy ?? 0) > 0.5;
      let rot = lean(st, clamp((st.vx ?? 0) / 1800, -0.16, 0.16) + clamp(st.look?.[0] ?? 0, -1, 1) * 0.03);
      if (A === 'upset' && a % 0.9 < 0.32) rot += Math.sin(t * 48) * 0.05;
      if (A === 'wave') rot += Math.sin(a * 9) * 0.07;
      if (A === 'hype') rot += Math.sin(a * 14) * 0.05;
      rot += Math.sin(t * 7) * 0.12 * (st.dizzy ?? 0);
      if (asleep) rot += 0.1;
      const ky = (1 + breath * 0.012 + lvl * 0.05 - sq) * (asleep ? 0.97 : 1);
      const kx = 1 - breath * 0.006 - lvl * 0.02 + sq * 0.6;
      return { img: p.img, src: [sx0, sy0, sw, sh], x, y: y + breath * h * 0.01, w: (h * sw) / sh, h, rot, kx, ky };
    },
    // Cursor size: the pixel arrow with its tip on (hx, hy) (cells), outlined so it shows on any background.
    arrow(k, hx, hy) {
      const on = (i, j) => ARROW[j]?.[i] === '4';
      for (let j = -1; j <= ARROW.length; j++) for (let i = -1; i <= 4; i++) {
        if (on(i, j)) k.put(hx + i, hy + j, k.L);
        else if (on(i - 1, j) || on(i + 1, j) || on(i, j - 1) || on(i, j + 1)) k.put(hx + i, hy + j, 0);
      }
    },
    // The notch lens: the head and shoulders filling a size × size square. False until the picture has loaded.
    lens(ctx, size) {
      const p = picture(id);
      if (!p.img) return false;
      const [x0, y0, x1, y1] = p.box, w = x1 - x0, h = Math.min(y1 - y0, w);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(p.img, x0, y0, w, h, 0, 0, size, size);
      return true;
    },
    // Nothing on the grid: the kit draws the picture (place) instead of calling body().
    body() {},
    cursor() {},
  });

  R.people = R.people ?? {};
  for (const id of IDS) R.people[id] = robot(id);
  R.robots = IDS;
})();

// Jarvis herself on the call screen: the desktop's LED globe (showcase/jarvis: core.js, jarvis.js, 10-dither.js, loaded
// as plain scripts before the page's own), on a canvas. It is the panel's small Jarvis (panel.js liveJarvis) drawn
// larger, and told what the call is doing instead of following a cursor.

const LED = [[4, 16, 18], [14, 92, 96], [40, 196, 184], [120, 255, 226], [230, 255, 250]];
const MODE = { listening: 'listen', thinking: 'think', speaking: 'talk' };
// The size the kit draws her at, and how much larger the phone shows that: every dot grows with it.
const UNIT = 340, ROOM = { w: 200, h: 150 }, Y = 0.48;

/**
 * avatar(canvas) → { show(on), state(name), voice(level), step(dt) }, or null where the globe's scripts are missing
 * (the tests' page) or there is nothing to draw on.
 * show: she appears when a call starts and is gone when it ends. state: the call's (listening, thinking, speaking).
 * voice: how loud she is right now, 0 to 1. step: draw the next frame, dt seconds after the last.
 */
export function avatar(canvas, { win = globalThis } = {}) {
  const Jarvis = win.Jarvis, ctx = canvas?.getContext?.('2d');
  if (!Jarvis?.ditherKit || !ctx) return null;
  const still = win.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: false };
  const { w, h } = ROOM;
  // mouse: nothing to look at on a phone, so she looks ahead (the panel's Jarvis with the cursor away).
  const env = {
    w, h, dpr: Math.min(2, win.devicePixelRatio || 1), t: 0, unit: UNIT, transparent: true, spawn: { x: w / 2, y: h * Y },
    safe: { left: 0, right: 0, top: 0, bottom: 0 }, mouse: { x: w * 1.6, y: h * Y, inside: true, active: true }, sleepy: 0, reduced: still.matches,
  };
  let mode = null, level = 0, shown = false;
  // Her own voice ripples the globe (10-dither.js asks this while she talks).
  Jarvis.voiceOut = { playing: () => mode === 'talk', level: () => level };
  const kit = Jarvis.ditherKit({
    id: 'call', label: 'Call', matrix: true, pixel: 1.3, glow: 0.55, speed: 80, pal: LED, fine: false,
    // busy: no acts of her own. pose: what the call is doing.
    plugin: () => ({ busy: () => true, pose: () => (mode ? { mode } : null) }),
  }).create(env);
  kit.setLook('jarvis'); kit.setForm('default'); kit.resize(env);
  kit.mover.anchor = { x: w / 2, y: h * Y, r: 1.5 };
  kit.vanish(null, true);
  return {
    show(on) {
      if (on === shown) return;
      shown = on;
      if (on) kit.appear(still.matches ? 'crt' : 'materialize', w / 2, h * Y); else kit.vanish(null, true);
    },
    state(name) { mode = MODE[name] ?? null; },
    voice(v) { level = Math.max(0, Math.min(1, v)); },
    step(dt) {
      // The canvas is as large as the page made it: she is drawn to fill it, crisp on this screen.
      const dpr = Math.min(2, win.devicePixelRatio || 1), cw = canvas.clientWidth, ch = canvas.clientHeight;
      if (!cw || !ch) return;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
      const zoom = Math.min(cw / w, ch / h);
      env.t += dt; env.reduced = still.matches; env.dpr = dpr;
      level *= 0.9; // a level not renewed fades: she has stopped
      kit.update(dt, env);
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, (cw - w * zoom) / 2 * dpr, (ch - h * zoom) / 2 * dpr);
      ctx.save(); kit.draw(ctx, env); ctx.restore();
    },
  };
}

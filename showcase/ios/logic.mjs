// The parts of the iOS page that don't touch the screen (tested in sidecar/test/iosapp.test.mjs).

/** 'iPad' or 'iPhone': the device the page is on, for the words it uses and what the agent is told. A large iPad
 *  may say it is a Mac (it asks for desktop pages); what tells them apart is the touch screen. */
export function device(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent ?? '');
  return /iPad/.test(ua) || (/Macintosh/.test(ua) && nav?.maxTouchPoints > 1) ? 'iPad' : 'iPhone';
}

/** A reply as it should be read aloud: the words, without Markdown marks, code blocks or web addresses. */
export function speakable(text) {
  const lines = String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/([^\s/)]+)[^\s)]*/g, '$1')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:#{1,6}|[-*+•]|\d+[.)])\s+/, '').replace(/[*_`~]+/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  // A heading or a list item ends without a full stop: give the voice its pause.
  return lines.map((line, i) => (i < lines.length - 1 && !/[.!?:;,…]$/.test(line) ? `${line}.` : line)).join(' ');
}

/** Reading a reply aloud while it is still being written. The agent's words come as previews (delta), then as the
 *  message that stands (text); each call gives back the sentences that are ready to be spoken, each exactly once.
 *  shown(id) is the message so far, for the screen; reset() starts a new turn. */
export function speaker() {
  const MIN = 16; // shorter than this waits for the next sentence: "Yes." alone makes a clipped utterance
  let msgs = new Map(); // id → { seen: the preview so far, said: how many of its characters were handed out }
  const of = (id) => { if (!msgs.has(id)) msgs.set(id, { seen: '', said: 0 }); return msgs.get(id); };
  // The whole sentences in `text` from `from` on: up to the last sentence end that leaves a long enough piece.
  const ready = (m, text, all) => {
    const rest = text.slice(m.said);
    let cut = all ? rest.length : 0;
    if (!all) for (const hit of rest.matchAll(/[.!?…]+["')\]]*\s+|\n+/g)) { if (hit.index + hit[0].length >= MIN) cut = hit.index + hit[0].length; }
    const piece = rest.slice(0, cut).trim();
    m.said += cut;
    return piece ? [piece] : [];
  };
  return {
    delta(id, piece) { const m = of(id); m.seen += piece; return ready(m, m.seen, false); },
    text(id, whole) {
      const m = of(id);
      // The preview is a beginning of the message. If it isn't (it shouldn't happen), the message is said only when
      // nothing of the preview was.
      if (!whole.startsWith(m.seen.slice(0, m.said))) { const fresh = m.said === 0; m.seen = whole; m.said = whole.length; return fresh && whole.trim() ? [whole.trim()] : []; }
      m.seen = whole;
      return ready(m, whole, true);
    },
    shown: (id) => msgs.get(id)?.seen ?? '',
    reset() { msgs = new Map(); },
  };
}

/**
 * Her voice as a wave that moves: levels come in as she speaks (push), and at any moment marks(now, width) says where
 * each one is drawn. A mark is the loudest level of `every` ms; it enters at the right edge and travels left at
 * `speed` pixels a second, growing to its height over `grow` ms so it doesn't pop in. Nothing said is nothing
 * drawn: the line through the middle is the caller's.
 *   push(v, now)  v from 0 to 1; out of range is held to it
 *   marks(now, width) → [{ x, h }] with x from the left edge and h from 0 to 1, oldest first; old ones are dropped
 *   reset()
 */
export function wave({ every = 90, speed = 46, grow = 160 } = {}) {
  let kept = [], loudest = 0, since = null;
  return {
    push(v, now) {
      v = Math.max(0, Math.min(1, Number(v) || 0));
      since ??= now;
      loudest = Math.max(loudest, v);
      if (now - since < every) return;
      if (loudest > 0) kept.push({ t: now, v: Math.sqrt(loudest) }); // the root lifts quiet speech, which is most of it
      loudest = 0; since = now;
    },
    marks(now, width) {
      kept = kept.filter((m) => (now - m.t) * speed / 1000 <= width);
      return kept.map((m) => ({ x: width - (now - m.t) * speed / 1000, h: m.v * Math.min(1, (now - m.t) / grow) }));
    },
    reset() { kept = []; loudest = 0; since = null; },
  };
}

/** How long a call has lasted, for the screen: 0:07, 12:40, 1:02:05. */
export function callClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), two = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/**
 * The part of a picture a line was drawn round: points [{ x, y }] as fractions of the picture, size its
 * { width, height } in pixels → { x, y, w, h } in pixels, the box round the line with a little room, kept inside the
 * picture. null when the line is no more than a tap.
 */
export function areaOf(points, size) {
  if (!points?.length) return null;
  const W = size.width, H = size.height, room = Math.round(0.03 * Math.max(W, H));
  const xs = points.map((p) => p.x * W), ys = points.map((p) => p.y * H);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  if (Math.max(right - left, bottom - top) < room) return null;
  const x = Math.max(0, Math.round(left) - room), y = Math.max(0, Math.round(top) - room);
  return { x, y, w: Math.min(W, Math.round(right) + room) - x, h: Math.min(H, Math.round(bottom) + room) - y };
}

/** The languages to speak in, as the desktop's Listening page lists them: [locale, its name]. */
export const SPEECH_LANGS = [
  ['en-US', 'English (US)'], ['ar-SA', 'Arabic'], ['he-IL', 'Hebrew'], ['es-ES', 'Spanish (Spain)'], ['fr-FR', 'French'], ['de-DE', 'German'],
  ['it-IT', 'Italian'], ['pt-BR', 'Portuguese (Brazil)'], ['ja-JP', 'Japanese'], ['ko-KR', 'Korean'], ['zh-CN', 'Chinese (Mandarin)'], ['hi-IN', 'Hindi'],
];

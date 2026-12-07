// The parts of the iOS page that don't touch the screen (tested in sidecar/test/iosapp.test.mjs).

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

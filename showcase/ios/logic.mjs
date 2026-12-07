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

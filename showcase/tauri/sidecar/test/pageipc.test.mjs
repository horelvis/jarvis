// Web pages reach the sidecar only through the sidecar_send command (src-tauri/src/main.rs), which passes on just the
// message types pages send. Types only Rust or the voice helper send (voice, highlight and live_look carry a file the
// sidecar reads and deletes; screenshot_done and clipboard_done answer the shell) never come from a page. This reads
// the allow list from main.rs and every type the pages send. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const show = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const main = fs.readFileSync(path.join(show, 'tauri/src-tauri/src/main.rs'), 'utf8');
const list = (name) => {
  const m = main.match(new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`));
  assert.ok(m, `main.rs defines ${name}`);
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
};
const TYPES = list('PAGE_TYPES'), PREFIXES = list('PAGE_PREFIXES'), NOT = list('NOT_FROM_PAGES');
const ok = (t) => !NOT.includes(t) && (TYPES.includes(t) || PREFIXES.some((p) => t.startsWith(p)));

// Every literal type a page sends, in every page's scripts.
const files = ['jarvis', 'panel', 'onboarding'].flatMap((d) => fs.readdirSync(path.join(show, d)).filter((f) => f.endsWith('.js')).map((f) => path.join(show, d, f)));
const sent = new Set();
for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/send\??\.?\(\s*\{\s*type:\s*'([a-z_]+)'/g)) sent.add(m[1]);
assert.ok(sent.size > 40, `found the pages' message types (${sent.size})`);
// Built from a variable: the key forms for Fish Audio and Gemini (panel.js `panel_${tts}key`, onboarding's TTS[…].send),
// and the onboarding switches.
for (const t of ['panel_fishkey', 'panel_geminikey', 'ob_fishkey', 'ob_geminikey', 'ob_autolisten', 'ob_wake', 'ob_lite', 'set_actions', 'set_login', 'cli']) sent.add(t);
const missing = [...sent].filter((t) => !ok(t));
assert.deepEqual(missing, [], 'every type a page sends gets through');

// Only Rust and the voice helper send these.
for (const t of ['voice', 'voice_state', 'voice_ready', 'voice_error', 'voice_lang', 'voice_mics', 'highlight', 'live_look', 'live_pcm', 'live_toggle',
  'live_wake', 'live_open', 'live_cancel', 'system_sleep', 'user_click', 'screenshot_done', 'clipboard_done', 'snap', 'show_list', 'diagnostics',
  'panel_closed', 'keybind_error', 'ob_closed', 'write_tap', 'update_status', 'login_item_status', 'notch_screen', '', 'anything_else']) {
  assert.ok(!ok(t), `${t || '(no type)'} is refused from pages`);
}
// And the command checks before writing anything.
assert.match(main, /fn sidecar_send\([^)]*\)\s*\{\s*if page_msg_ok\(&msg\)/, 'sidecar_send filters with page_msg_ok');
console.log('page IPC tests: passed');

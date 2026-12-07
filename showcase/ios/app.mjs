// Jarvis on iOS: the one screen. Tap Talk, speak, tap Send: the words go to your Claude Managed Agent (cloudchat.mjs,
// the same logic as the desktop's cloud agents) and each thing it answers is read aloud. Speech and the Keychain are
// the native voice plugin; requests leave through Rust (native-fetch.mjs), which holds the API key.
//   idle → listening (Talk) → thinking (Send) → speaking → idle; the button stops whatever is going on.
import { checkCloud, cloudSettings, makeClient } from '../tauri/sidecar/cloudcore.mjs';
import { cloudChat } from '../tauri/sidecar/cloudchat.mjs';
import { readLink } from '../tauri/sidecar/cloudlink.mjs';
import { speakable } from './logic.mjs';
import { nativeFetch } from './native-fetch.mjs';

const { invoke, Channel } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const voice = (cmd, args = {}) => invoke(`plugin:voice|${cmd}`, args);
const clientOptions = { fetch: nativeFetch({ invoke, Channel }), dangerouslyAllowBrowser: true };
// The key stays in the Keychain: Rust replaces this stand-in on every request.
const KEY = 'keychain';
const FIELDS = ['agent', 'environment', 'vaults', 'cap', 'locale'];
const store = {
  get(name) { try { return localStorage.getItem(`jarvis.${name}`) ?? ''; } catch { return ''; } },
  set(name, value) { try { value ? localStorage.setItem(`jarvis.${name}`, value) : localStorage.removeItem(`jarvis.${name}`); } catch {} },
};

const LABEL = { idle: 'Talk', listening: 'Send', thinking: 'Stop', speaking: 'Stop' };
const STATUS = { idle: 'Ready', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
let state = 'idle', chat = null, hasKey = false, allowed = null, talking = false, asking = null;

function setState(next, status) {
  state = next;
  document.body.dataset.state = next;
  $('mic').textContent = LABEL[next];
  $('status').textContent = status ?? STATUS[next];
}
function line(kind, text) {
  $('hint')?.remove();
  const p = document.createElement('p');
  if (kind) p.className = kind;
  p.textContent = text;
  $('log').append(p);
  $('log').scrollTop = $('log').scrollHeight;
}
const locale = () => store.get('locale') || navigator.language || null;
const settings = () => cloudSettings(Object.fromEntries(FIELDS.map((f) => [f, store.get(f)])), hasKey ? KEY : '');

// ---------- the agent ----------
function onChat(m) {
  if (m.t === 'session') store.set('session', m.id);
  else if (m.t === 'text') say(m.text);
  else if (m.t === 'tool') line('tool', `Using ${m.name.replace(/_/g, ' ')}`);
  else if (m.t === 'ask') { asking = m.id; $('ask-text').textContent = m.question; $('ask').hidden = false; }
  else if (m.t === 'ask_cancel' && asking === m.id) closeAsk();
  else if (m.t === 'state' && m.state === 'connecting' && state === 'thinking') $('status').textContent = 'Connecting';
  else if (m.t === 'state' && m.state === 'thinking' && state === 'thinking') $('status').textContent = STATUS.thinking;
}
function closeAsk() { asking = null; $('ask').hidden = true; }
function say(text) {
  line('', text);
  const aloud = speakable(text);
  if (!aloud) return;
  talking = true;
  voice('speak', { text: aloud, locale: locale() }).catch(() => { talking = false; });
}

async function send(text) {
  text = String(text ?? '').trim();
  if (!text || state === 'thinking') return;
  const s = settings();
  if (s.error) { openSettings(`Before talking: ${s.error.replace(/ \(Settings[^)]*\)/, '')}.`); return setState('idle'); }
  chat ??= cloudChat({ settings: s, clientOptions, session: store.get('session') || null, title: 'Jarvis on iPhone', on: onChat });
  line('you', text);
  setState('thinking');
  const turn = chat, result = await turn.say(text);
  if (turn !== chat) return; // a new conversation began meanwhile
  closeAsk();
  if (!result.ok && result.error !== 'Stopped' && result.error !== 'Closed') {
    line('error', result.error);
    // The session can't go on (gone, ended, over its cap): the next thing said starts another.
    if (/session (is gone|ended|failed)|spend cap/i.test(result.error)) forget();
  }
  setState(talking ? 'speaking' : 'idle');
}
// Let go of the conversation's connection. A turn under way ends with it, and send() no longer speaks for that
// turn (it sees another chat), so the button is freed here.
function drop() {
  chat?.close();
  chat = null;
  closeAsk();
  if (state === 'thinking') setState(talking ? 'speaking' : 'idle');
}
function forget() { drop(); store.set('session', ''); }

// ---------- the voice ----------
async function onVoice(m) {
  if (m.t === 'partial') $('hearing').textContent = m.text;
  else if (m.t === 'final') {
    $('hearing').textContent = '';
    if (state !== 'listening') return;
    if (m.text.trim()) send(m.text); else setState('idle', "I didn't hear anything");
  } else if (m.t === 'spoken') { talking = false; if (state === 'speaking') setState('idle'); }
  else if (m.t === 'error') { line('error', m.message); if (state === 'listening') setState('idle'); }
}

async function listen() {
  allowed ??= await voice('authorize').catch(() => null);
  if (!allowed?.mic || !allowed?.speech) {
    allowed = null;
    return line('error', 'Jarvis needs the microphone and speech recognition. Turn them on in the iPhone\'s Settings, under Jarvis, or type instead.');
  }
  try { await voice('listen', { locale: locale() }); setState('listening'); }
  catch (e) { line('error', String(e?.message ?? e)); setState('idle'); }
}

$('mic').addEventListener('click', () => {
  if (state === 'idle') listen();
  else if (state === 'listening') { $('status').textContent = 'Sending'; voice('stop_listening').catch(() => setState('idle')); }
  else { // thinking or speaking: stop both her voice and the turn
    voice('hush').catch(() => {});
    talking = false;
    if (state === 'thinking') chat?.stop(); else setState('idle');
  }
});
$('type').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('typed').value;
  $('typed').value = '';
  $('typed').blur();
  if (state === 'idle') send(text);
});
$('ask-yes').addEventListener('click', () => { if (asking) chat?.answer(asking, true); closeAsk(); });
$('ask-no').addEventListener('click', () => { if (asking) chat?.answer(asking, false); closeAsk(); });

// ---------- settings ----------
function result(text, kind = '') { $('s-result').textContent = text; $('s-result').className = `result ${kind}`.trim(); }
function openSettings(note = '') {
  for (const f of FIELDS) $(`s-${f}`).value = store.get(f);
  $('s-key').value = '';
  $('s-key').placeholder = hasKey ? 'Saved (type a new one to replace it)' : 'sk-ant-…';
  result(note, note ? 'bad' : '');
  $('settings').hidden = false;
}
$('open-settings').addEventListener('click', () => openSettings());
$('close-settings').addEventListener('click', () => { $('settings').hidden = true; });
$('s-new').addEventListener('click', () => {
  forget();
  $('log').replaceChildren();
  result('The next thing you say starts a new conversation.', 'good');
});
// Save what the form holds (and a new key, when one was typed or read from a setup code), then check it with Anthropic.
async function apply(next, key = '') {
  $('s-save').disabled = true;
  try {
    const s = cloudSettings(next, key || hasKey ? KEY : '');
    if (s.error) return result(`${s.error.replace(/ \(Settings[^)]*\)/, '')}.`.replace(/^./, (c) => c.toUpperCase()), 'bad');
    result('Checking…');
    if (key) { await voice('secret_set', { name: 'anthropic', value: key }); hasKey = true; $('s-key').value = ''; }
    // Another agent or environment is another conversation.
    if (next.agent !== store.get('agent') || next.environment !== store.get('environment')) forget();
    else drop();
    for (const f of FIELDS) store.set(f, next[f]);
    const check = await checkCloud(s, { client: await makeClient(KEY, clientOptions) });
    result(check.ok ? `Saved. Connected to ${check.name}.` : check.error, check.ok ? 'good' : 'bad');
    // Settings that work are done with: back to the conversation, which says who it's with.
    if (check.ok) { $('settings').hidden = true; line('tool', `Connected to ${check.name}.`); }
  } catch (err) { result(String(err?.message ?? err), 'bad'); } finally { $('s-save').disabled = false; }
}
$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  return apply(Object.fromEntries(FIELDS.map((f) => [f, $(`s-${f}`).value.trim()])), $('s-key').value.trim());
});
// The quick way: the setup code your computer shows (Settings → Agents → Cloud agent → Connect an iPhone), scanned
// with the camera or pasted. It fills the form and saves it; the language stays as it is.
async function useCode(text) {
  const link = readLink(text);
  if (!link.ok) return result(link.error, 'bad');
  const next = { agent: link.agent, environment: link.environment, vaults: link.vaults, cap: link.cap, locale: $('s-locale').value.trim() };
  for (const f of FIELDS) $(`s-${f}`).value = next[f];
  await apply(next, link.key);
}
$('s-scan').addEventListener('click', async () => {
  try {
    const { text } = await voice('scan');
    if (text) await useCode(text); // nothing: the camera was closed without a code
  } catch (err) { result(String(err?.message ?? err), 'bad'); }
});
$('s-paste').addEventListener('click', async () => {
  const text = $('s-code').value;
  $('s-code').value = '';
  if (text.trim()) await useCode(text);
});

// ---------- start ----------
(async () => {
  const channel = new Channel();
  channel.onmessage = onVoice;
  await voice('watch', { channel }).catch((e) => line('error', String(e?.message ?? e)));
  hasKey = await voice('secret_has', { name: 'anthropic' }).catch(() => false);
  if (settings().error) openSettings();
})();

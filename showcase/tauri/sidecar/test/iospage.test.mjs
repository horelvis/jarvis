import assert from 'node:assert/strict';
import { linkText } from '../cloudlink.mjs';

// The iOS page itself (showcase/ios/app.mjs) in a fake page: a fake DOM, a fake Tauri whose http_fetch plays the
// Anthropic API, and the real SDK. What it checks: dropping the conversation in the middle of a turn (a new
// conversation, or saving Settings) must not leave the button on "Stop / Thinking" for good.
const pause = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 3000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await pause(5); return ok(); };

// ---------- the page ----------
const els = {};
const el = (id) => els[id] ??= {
  id, textContent: '', value: '', hidden: id === 'ask' || id === 'settings', className: '', dataset: {}, disabled: false, placeholder: '',
  children: [], listeners: {}, scrollTop: 0, scrollHeight: 0,
  addEventListener(type, f) { this.listeners[type] = f; }, remove() { delete els[id]; }, append(c) { this.children.push(c); },
  replaceChildren() { this.children = []; }, blur() {},
};
globalThis.document = {
  getElementById: (id) => (id === 'hint' && !els.hint ? null : el(id)),
  createElement: () => ({ className: '', textContent: '' }),
  body: { dataset: {} },
};
const saved = new Map(Object.entries({ 'jarvis.agent': 'agent_1', 'jarvis.environment': 'env_1' }));
Object.defineProperty(globalThis, 'localStorage', {
  value: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k) },
  configurable: true,
});

// ---------- Rust's side: the voice plugin and the Anthropic API ----------
const enc = (s) => [...new TextEncoder().encode(s)];
const api = { requests: [], sessions: new Map(), n: 0, onSend: () => {}, secrets: [], scan: '', voice: [], sent: [], hear: () => {} };
const reply = (ch, status, body) => {
  ch.onmessage({ t: 'head', status, headers: { 'content-type': 'application/json' } });
  ch.onmessage({ t: 'chunk', bytes: enc(JSON.stringify(body)) });
  ch.onmessage({ t: 'end' });
};
// The agent says something in a session: kept in its history and written to whoever is streaming it.
api.push = (id, ...events) => {
  const s = api.sessions.get(id);
  for (const e of events) { if (e.id) s.history.push(e); /* previews are never kept */ for (const write of s.streams) write({ t: 'chunk', bytes: enc(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`) }); }
};
class Channel { onmessage = () => {}; }
async function invoke(cmd, a = {}) {
  if (cmd === 'plugin:voice|secret_has') return true;
  if (cmd === 'plugin:voice|authorize') return { mic: true, speech: true };
  if (cmd === 'plugin:voice|scan') { if (api.scan instanceof Error) throw api.scan.message; return { text: api.scan }; }
  if (cmd === 'plugin:voice|secret_set') api.secrets.push(a);
  else if (cmd === 'plugin:voice|watch') api.hear = (m) => a.channel.onmessage(m);
  else if (cmd.startsWith('plugin:voice|')) api.voice.push([cmd.split('|')[1], a]);
  if (cmd.startsWith('plugin:voice|') || cmd === 'http_abort') return { ok: true };
  assert.equal(cmd, 'http_fetch');
  const u = new URL(a.url), ch = a.channel, id = u.pathname.match(/\/v1\/sessions\/([^/]+)/)?.[1];
  api.requests.push(`${a.method} ${u.pathname}`);
  queueMicrotask(() => {
    if (a.method === 'GET' && u.pathname.startsWith('/v1/agents/')) return reply(ch, 200, { id: 'agent_1', name: 'My agent' });
    if (a.method === 'POST' && u.pathname === '/v1/sessions') {
      const session = `sesn_${++api.n}`;
      api.sessions.set(session, { history: [], streams: [] });
      return reply(ch, 200, { id: session });
    }
    const s = api.sessions.get(id);
    if (!s) return reply(ch, 404, { type: 'error', error: { type: 'not_found_error', message: 'Session not found' } });
    if (u.pathname.endsWith('/events/stream')) {
      ch.onmessage({ t: 'head', status: 200, headers: { 'content-type': 'text/event-stream' } });
      return void s.streams.push((m) => ch.onmessage(m));
    }
    if (a.method === 'GET' && u.pathname.endsWith('/events')) return reply(ch, 200, { data: [...s.history], next_page: null });
    if (a.method === 'POST' && u.pathname.endsWith('/events')) { const events = JSON.parse(a.body).events; api.sent.push(...events.map((e) => e.type)); reply(ch, 200, { data: [] }); return api.onSend(id, events); }
    reply(ch, 500, { type: 'error', error: { type: 'api_error', message: `unrouted ${a.method} ${u.pathname}` } });
  });
}
globalThis.window = { __TAURI__: { core: { invoke, Channel } } };

let n = 0;
const answering = (text) => (id, events) => {
  const said = events.find((e) => e.type === 'user.message');
  if (!said) return;
  api.push(id,
    { id: `u${++n}`, type: 'user.message', content: said.content },
    { id: `m${++n}`, type: 'agent.message', content: [{ type: 'text', text }] },
    { id: `i${++n}`, type: 'session.status_idle', stop_reason: { type: 'end_turn' } });
};
const silent = () => {}; // the agent takes its time
const state = () => `${document.body.dataset.state}/${el('mic').textContent}`;
const type = (text) => { el('typed').value = text; el('type').listeners.submit({ preventDefault() {} }); };
const lines = () => el('log').children.map((p) => `${p.className || 'jarvis'}: ${p.textContent}`);
const midTurn = async (text) => {
  api.onSend = silent;
  const before = api.requests.length;
  type(text);
  assert.ok(await until(() => api.requests.slice(before).some((r) => r.endsWith('/events/stream'))), 'the turn is under way');
  await pause(50);
  assert.equal(state(), 'thinking/Stop');
};

await import('../../../ios/app.mjs');
await pause(50);
assert.equal(el('settings').hidden, true, 'everything is set: no Settings sheet at the start');

// ---------- a new conversation in the middle of a turn ----------
await midTurn('do a long task');
el('s-new').listeners.click();
assert.ok(await until(() => state() === 'idle/Talk'), `the button is free again, not ${state()}`);
assert.equal(saved.has('jarvis.session'), false, 'the old session is forgotten');
// The next thing said is heard, in another session.
api.onSend = answering('Hello again');
type('hello?');
assert.ok(await until(() => lines().includes('jarvis: Hello again')), 'the next message gets its answer');
assert.ok(await until(() => document.body.dataset.state !== 'thinking'), 'and its turn ends');
assert.equal(saved.get('jarvis.session'), 'sesn_2');
el('mic').listeners.click(); // quiet her, back to idle
assert.equal(state(), 'idle/Talk');

// ---------- saving Settings in the middle of a turn ----------
await midTurn('another long task');
el('open-settings').listeners.click();
await el('settings-form').listeners.submit({ preventDefault() {} });
assert.equal(el('s-result').textContent, 'Saved. Connected to My agent.');
assert.ok(await until(() => state() === 'idle/Talk'), `the button is free again, not ${state()}`);
assert.equal(saved.get('jarvis.session'), 'sesn_2', 'the same agent keeps its conversation');
api.onSend = answering('Still here');
type('are you there?');
assert.ok(await until(() => lines().includes('jarvis: Still here')), 'the conversation goes on');

// ---------- a spoken conversation, hands-free ----------
{
  const start = (id) => ({ type: 'event_start', event: { type: 'agent.message', id } });
  const delta = (id, text) => ({ type: 'event_delta', event_id: id, delta: { type: 'content_delta', index: 0, content: { type: 'text', text } } });
  const whole = (id, text) => ({ id, type: 'agent.message', content: [{ type: 'text', text }] });
  const end = () => ({ id: `i${++n}`, type: 'session.status_idle', stop_reason: { type: 'end_turn' } });
  const echo = (said) => ({ id: `u${++n}`, type: 'user.message', content: said.content });
  const spoken = () => api.voice.filter(([c]) => c === 'speak').map(([, a]) => a.text);
  const listens = () => api.voice.filter(([c]) => c === 'listen').map(([, a]) => ({ auto: a.auto, barge: !!a.barge }));
  const status = () => el('status').textContent;
  const soon = (id, ...events) => setTimeout(() => api.push(id, ...events), 40); // the agent takes a moment, as a real one does
  await until(() => document.body.dataset.state !== 'thinking');
  el('mic').listeners.click(); // whatever the last scenario left: stopped
  assert.equal(state(), 'idle/Talk');
  api.voice.length = 0; api.sent.length = 0;

  // Talk, once. From here on nothing is tapped until the end.
  api.onSend = (id, events) => {
    const said = events.find((e) => e.type === 'user.message');
    if (said) soon(id, echo(said), start('v1'), delta('v1', 'It is nine. '), delta('v1', 'You have a meeting at ten. Shall'),
      whole('v1', 'It is nine. You have a meeting at ten. Shall I move it?'), end());
  };
  el('mic').listeners.click();
  assert.ok(await until(() => state() === 'listening/Done'));
  assert.deepEqual(listens(), [{ auto: true, barge: false }], 'the recording ends by itself when you go quiet');
  api.hear({ t: 'partial', text: 'what time' });
  assert.equal(el('hearing').textContent, 'what time');
  api.hear({ t: 'final', text: 'what time is it' });
  // The answer is said a sentence at a time, the first ones before the message is even whole.
  assert.ok(await until(() => spoken().length === 2), `got ${JSON.stringify(spoken())}`);
  // (A very short opening sentence goes with the next one rather than alone.)
  assert.deepEqual(spoken(), ['It is nine. You have a meeting at ten.', 'Shall I move it?']);
  assert.ok(lines().includes('jarvis: It is nine. You have a meeting at ten. Shall I move it?'), 'one line for the message, as it stands');
  assert.deepEqual(listens().at(-1), { auto: true, barge: true }, 'while she answers, the phone listens for you talking over her');
  assert.equal(state(), 'speaking/Stop');
  await pause(80); // the turn ends in the session; she is still talking
  assert.equal(state(), 'speaking/Stop');
  api.hear({ t: 'spoken' });
  assert.ok(await until(() => state() === 'listening/Done'), 'then it listens again, by itself');
  assert.deepEqual(listens().at(-1), { auto: true, barge: false });

  // Talking over her: she stops, the turn is interrupted, and what you say next is a new turn.
  api.onSend = (id, events) => {
    const said = events.find((e) => e.type === 'user.message');
    if (said && /story/.test(said.content[0].text)) soon(id, echo(said), start('v2'), delta('v2', 'Once upon a time there was a robot. And'));
    else if (said) soon(id, echo(said), whole('v3', 'Tomorrow is free.'), end());
    else if (events[0].type === 'user.interrupt') soon(id, delta('v2', ' it never stopped talking. '), whole('v2', 'Once upon a time there was a robot. And it never stopped talking.'), end());
  };
  api.hear({ t: 'final', text: 'tell me a story' });
  assert.ok(await until(() => spoken().includes('Once upon a time there was a robot.')));
  api.hear({ t: 'barge' });
  assert.equal(state(), 'listening/Done');
  api.hear({ t: 'partial', text: 'no wait' });
  api.hear({ t: 'final', text: 'no wait, what about tomorrow' });
  assert.ok(await until(() => spoken().includes('Tomorrow is free.')), 'the new turn is answered');
  assert.ok(api.sent.includes('user.interrupt'), 'the turn talked over was interrupted');
  assert.ok(!spoken().some((t) => /never stopped/.test(t)), 'nothing more of the interrupted answer is said');
  assert.ok(!lines().some((t) => /never stopped/.test(t)), 'or shown');
  assert.equal(api.sent.filter((t) => t === 'system.message').length, 0, 'a conversation carried on is not told again that it is spoken');

  // Nobody says anything: the conversation ends by itself.
  await pause(80);
  api.hear({ t: 'spoken' });
  assert.ok(await until(() => state() === 'listening/Done'));
  api.hear({ t: 'final', text: '' });
  assert.equal(state(), 'idle/Talk');
  assert.equal(status(), 'Tap Talk to go on');

  // Stop, in the middle of an answer: everything goes quiet and nothing listens on.
  api.onSend = (id, events) => { const said = events.find((e) => e.type === 'user.message'); if (said) soon(id, echo(said), start('v4'), delta('v4', 'This is a long answer that goes on. And')); else soon(id, end()); };
  el('mic').listeners.click();
  assert.ok(await until(() => state() === 'listening/Done'));
  api.hear({ t: 'final', text: 'go on then' });
  assert.ok(await until(() => state() === 'speaking/Stop'));
  api.voice.length = 0;
  el('mic').listeners.click();
  assert.equal(state(), 'idle/Talk');
  assert.deepEqual(api.voice.map(([c, a]) => (c === 'stop_listening' ? `${c}:${a.discard}` : c)), ['hush', 'stop_listening:true']);
  api.hear({ t: 'spoken' });
  await pause(80);
  assert.equal(state(), 'idle/Talk', 'and it stays quiet');
  assert.deepEqual(listens(), [], 'no microphone after Stop');
}

// ---------- settings from the computer: scanning its QR code, or pasting the code ----------
{
  const KEY = `sk-ant-api03-${'aB3_-'.repeat(19)}AA`;
  const code = linkText({ apiKey: KEY, agent: 'agent_9', environment: 'env_9', vaults: ['vlt_9'], cap: 2 });
  const scanned = async () => { el('s-result').textContent = ''; await el('s-scan').listeners.click(); return el('s-result').textContent; };
  // Something else's QR code: nothing is saved.
  el('open-settings').listeners.click();
  api.scan = 'https://example.com/';
  assert.match(await scanned(), /isn't a Jarvis setup code/);
  // Closing the camera without scanning says nothing.
  api.scan = '';
  assert.equal(await scanned(), '');
  // No camera (the simulator), or not allowed: said as it is.
  api.scan = new Error('This device has no camera. Paste the setup code instead.');
  assert.match(await scanned(), /no camera/);
  assert.deepEqual(api.secrets, [], 'nothing saved so far');
  assert.equal(el('settings').hidden, false, 'a code that fails leaves the sheet open, with why');
  assert.equal(saved.get('jarvis.agent'), 'agent_1');
  // The real code: the key goes to the Keychain, the ids to the settings, and the connection is checked.
  api.scan = code;
  el('open-settings').listeners.click();
  assert.equal(await scanned(), 'Saved. Connected to My agent.');
  assert.equal(el('settings').hidden, true, 'settings that work close the sheet');
  assert.equal(lines().at(-1), 'tool: Connected to My agent.', 'and the conversation says so');
  assert.deepEqual(api.secrets, [{ name: 'anthropic', value: KEY }]);
  assert.deepEqual(['agent', 'environment', 'vaults', 'cap'].map((f) => saved.get(`jarvis.${f}`)), ['agent_9', 'env_9', 'vlt_9', '2']);
  assert.equal(saved.has('jarvis.session'), false, 'another agent is another conversation');
  assert.equal(el('s-agent').value, 'agent_9', 'the form shows what was read');
  assert.ok(![...Object.values(els)].some((e) => String(e.value).includes(KEY) || e.textContent.includes(KEY)), 'the key is nowhere on the page');
  // Pasting the code does the same.
  el('s-code').value = `  ${linkText({ apiKey: KEY, agent: 'agent_7', environment: 'env_7', vaults: [], cap: null })}  `;
  await el('s-paste').listeners.click();
  assert.equal(el('s-result').textContent, 'Saved. Connected to My agent.');
  assert.equal(saved.get('jarvis.agent'), 'agent_7');
  assert.equal(saved.has('jarvis.vaults'), false);
  assert.equal(el('s-code').value, '', 'the pasted code is cleared');
}

console.log('iospage: ok');
process.exit(0);

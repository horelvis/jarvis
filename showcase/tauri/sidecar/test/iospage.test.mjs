import assert from 'node:assert/strict';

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
const api = { requests: [], sessions: new Map(), n: 0, onSend: () => {} };
const reply = (ch, status, body) => {
  ch.onmessage({ t: 'head', status, headers: { 'content-type': 'application/json' } });
  ch.onmessage({ t: 'chunk', bytes: enc(JSON.stringify(body)) });
  ch.onmessage({ t: 'end' });
};
// The agent says something in a session: kept in its history and written to whoever is streaming it.
api.push = (id, ...events) => {
  const s = api.sessions.get(id);
  for (const e of events) { s.history.push(e); for (const write of s.streams) write({ t: 'chunk', bytes: enc(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`) }); }
};
class Channel { onmessage = () => {}; }
async function invoke(cmd, a = {}) {
  if (cmd === 'plugin:voice|secret_has') return true;
  if (cmd === 'plugin:voice|authorize') return { mic: true, speech: true };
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
    if (a.method === 'POST' && u.pathname.endsWith('/events')) { reply(ch, 200, { data: [] }); return api.onSend(id, JSON.parse(a.body).events); }
    reply(ch, 500, { type: 'error', error: { type: 'api_error', message: `unrouted ${a.method} ${u.pathname}` } });
  });
}
globalThis.window = { __TAURI__: { core: { invoke, Channel } } };

let n = 0;
const answering = (text) => (id, events) => {
  if (events[0].type !== 'user.message') return;
  api.push(id,
    { id: `u${++n}`, type: 'user.message', content: events[0].content },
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

console.log('iospage: ok');
process.exit(0);

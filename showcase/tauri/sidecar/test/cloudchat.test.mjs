import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cloudChat } from '../cloudchat.mjs';
import * as core from '../cloudcore.mjs';
import * as managed from '../managedagents.mjs';

// The cloud conversation (cloudchat.mjs): one session, a turn for each thing the user says. It runs in the phone's
// webview, so it and cloudcore.mjs must not need Node.
const until = async (ok, ms = 5000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 5)); };
const pause = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const err = (message, status) => Object.assign(new Error(message), { status });

// ---------- a fake SDK client: sessions, events (list + stream + send), as in cloudagents.test.mjs ----------
// drop() breaks the open stream; failStream / failSend / fail (create) give the error to throw, or null.
function fakeClient({ history = [], fail = null, onSend = () => {}, failSend = () => null, failStream = () => null } = {}) {
  const c = { calls: [], created: [], sent: [], history: [...history], queue: [], wake: null, streams: [], dropped: false };
  c.push = (...es) => { c.queue.push(...es); c.wake?.(); };
  c.drop = () => { c.dropped = true; c.wake?.(); };
  c.beta = {
    sessions: {
      create: async (p) => { c.calls.push('create'); if (fail) throw fail; c.created.push(p); return { id: 'sesn_1' }; },
      events: {
        stream: async (sid) => {
          c.calls.push('stream');
          const e = failStream(c); if (e) throw e;
          c.streamed = sid;
          const controller = new AbortController();
          c.streams.push(controller);
          return {
            controller,
            async *[Symbol.asyncIterator]() {
              for (;;) {
                if (c.dropped) { c.dropped = false; throw new Error('socket hang up'); }
                while (c.queue.length) { const ev = c.queue.shift(); c.history.push(ev); yield ev; }
                if (controller.signal.aborted) return;
                await new Promise((r) => { c.wake = r; controller.signal.addEventListener('abort', r, { once: true }); });
              }
            },
          };
        },
        list: () => { c.calls.push('list'); const snap = [...c.history]; return (async function* () { yield* snap; })(); },
        send: async (sid, { events }) => { c.calls.push('send'); const e = failSend(events, c); if (e) throw e; c.sid = sid; c.sent.push(...events); onSend(events, c); return {}; },
      },
    },
  };
  return c;
}
const msg = (id, text) => ({ id, type: 'agent.message', content: [{ type: 'text', text }] });
const idle = (id, type = 'end_turn') => ({ id, type: 'session.status_idle', stop_reason: { type } });
const echoOf = (events, c) => ({ id: `u${c.sent.length}`, type: 'user.message', content: events[0].content });
// The session answers each message: its echo, running, the reply (a text, or one for each message in turn), idle.
const turn = (...replies) => (events, c) => {
  if (events[0]?.type !== 'user.message') return;
  const n = c.sent.length, reply = replies.length > 1 ? replies[c.sent.filter((e) => e.type === 'user.message').length - 1] : replies[0];
  c.push(echoOf(events, c), { id: `r${n}`, type: 'session.status_running' }, ...[].concat(reply).map((t, i) => (typeof t === 'string' ? msg(`m${n}_${i}`, t) : t)), idle(`i${n}`));
};
const settings = core.cloudSettings({ agent: 'agent_1', environment: 'env_1', vaults: ['vlt_1'], cap: 5 }, 'sk-test');
const chat = (client, extra = {}) => { const got = []; const c = cloudChat({ settings, client, retryMs: [5], on: (m) => got.push(m), ...extra }); return { c, got, of: (t) => got.filter((m) => m.t === t) }; };
const userMessages = (c) => c.sent.filter((e) => e.type === 'user.message');

// ---------- portable: nothing from Node in the two files the phone bundles ----------
{
  for (const f of ['../cloudcore.mjs', '../cloudchat.mjs']) {
    const src = fs.readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/node:/.test(src), `${f}: no node: import`);
    assert.ok(!/\bBuffer\b|\bprocess\.|\bsetImmediate\b|\brequire\(/.test(src), `${f}: no Buffer, process or setImmediate`);
  }
  // The desktop module hands on the very same functions (agents.mjs and sidekick.mjs import them from it).
  for (const name of ['CLOUD_BETA', 'parseCap', 'cloudSettings', 'checkCloud', 'sessionParams', 'askQuestion', 'sessionState', 'endError']) assert.equal(managed[name], core[name], `managedagents.mjs re-exports ${name}`);
  assert.equal(typeof managed.safeName, 'function');
  assert.equal(typeof managed.cloudRun, 'function');
  // The phone's client: the key plus what a webview needs.
  const client = await core.makeClient('sk-test', { dangerouslyAllowBrowser: true, baseURL: 'https://example.invalid' });
  assert.equal(typeof client.beta.sessions.create, 'function');
  assert.equal(client.baseURL, 'https://example.invalid', 'extra options reach the SDK');
  assert.equal((await core.makeClient('sk-test')).apiKey, 'sk-test', 'the key alone, as the desktop calls it');
}

// ---------- one conversation, one session: two turns ----------
{
  const client = fakeClient({ onSend: turn(['Two emails are urgent.', 'The bank wants a reply.'], 'Nothing tomorrow.') });
  const { c, got, of } = chat(client, { title: 'Voice' });
  assert.equal(c.session, null, 'no session before the first say');
  const first = await c.say('  Check my email ');
  assert.deepEqual(first, { ok: true, text: 'Two emails are urgent.\n\nThe bank wants a reply.' });
  assert.deepEqual(client.calls, ['create', 'stream', 'send', 'list'], 'the stream opens before the message goes, then the history is read');
  assert.deepEqual(client.created, [core.sessionParams(settings, 'Voice')]);
  assert.equal(client.sid, 'sesn_1');
  assert.equal(client.streamed, 'sesn_1');
  assert.deepEqual(client.sent, [{ type: 'user.message', content: [{ type: 'text', text: 'Check my email' }] }]);
  assert.equal(c.session, 'sesn_1');
  assert.deepEqual(got.map((m) => (m.t === 'text' ? { t: m.t, text: m.text } : m)), [
    { t: 'state', state: 'connecting' }, { t: 'session', id: 'sesn_1' }, { t: 'state', state: 'thinking' },
    { t: 'text', text: 'Two emails are urgent.' }, { t: 'text', text: 'The bank wants a reply.' }, { t: 'state', state: 'idle' },
  ], 'each message as it arrives, in order');
  assert.equal(client.streams.at(-1).signal.aborted, true, 'the stream is let go once the turn is over');

  got.length = 0;
  const second = await c.say('And tomorrow?');
  assert.deepEqual(second, { ok: true, text: 'Nothing tomorrow.' }, 'only this turn\'s text');
  assert.equal(client.created.length, 1, 'the same session');
  assert.deepEqual(userMessages(client).map((e) => e.content[0].text), ['Check my email', 'And tomorrow?']);
  assert.deepEqual(of('text').map((m) => m.text), ['Nothing tomorrow.'], 'the first turn is not said again');
  assert.deepEqual(of('session'), [], 'the session is announced once');
  assert.deepEqual(of('state').map((m) => m.state), ['connecting', 'thinking', 'idle']);
}

// Carrying on in a session from another day: its old turns are neither said again nor taken for this turn's end,
// even when the user says the very same words as before.
{
  const client = fakeClient({ history: [{ id: 'o1', type: 'user.message', content: [{ type: 'text', text: 'Hello' }] }, msg('o2', 'Old answer'), idle('o3')], onSend: turn('New answer') });
  const { c, of } = chat(client, { session: 'sesn_9' });
  assert.equal(c.session, 'sesn_9');
  assert.deepEqual(await c.say('Hello'), { ok: true, text: 'New answer' });
  assert.ok(!client.calls.includes('create'), 'no new session');
  assert.equal(client.calls[0], 'stream', 'still the stream first');
  assert.ok(client.calls.indexOf('stream') < client.calls.indexOf('send'));
  assert.equal(client.sid, 'sesn_9');
  assert.deepEqual(of('text').map((m) => m.text), ['New answer']);
  assert.deepEqual(of('session'), [], 'nothing to save: the session was given');
}

// ---------- tools: shown by the names the desktop uses; one that waits is asked, and answered yes or no ----------
{
  const waits = (events, c) => {
    const n = c.sent.length;
    if (events[0].type === 'user.message') c.push(echoOf(events, c), { id: `t${n}`, type: 'agent.tool_use', name: 'bash', evaluated_permission: 'allow' },
      { id: `k${n}`, type: 'agent.mcp_tool_use', name: 'send_email', mcp_server_name: 'gmail', input: { to: 'boss' }, evaluated_permission: 'ask' }, idle(`w${n}`, 'requires_action'));
    else if (events[0].type === 'user.tool_confirmation') c.push({ id: `c${n}`, ...events[0] }, msg(`m${n}`, events[0].result === 'allow' ? 'Sent.' : 'Okay, not sent.'), idle(`i${n}`));
  };
  const client = fakeClient({ onSend: waits });
  const { c, got, of } = chat(client);
  let done = null;
  const said = c.say('Answer the boss').then((r) => { done = r; });
  await until(() => of('ask').length);
  assert.deepEqual(of('tool'), [{ t: 'tool', name: 'run_command' }, { t: 'tool', name: 'run_command' }], 'bash and an MCP tool both show as work');
  assert.deepEqual(of('ask'), [{ t: 'ask', id: 'k1', question: 'The cloud agent wants to use send_email on gmail: {"to":"boss"}. Allow it?' }]);
  await pause();
  assert.equal(done, null, 'waiting on a yes is not the end of the turn');
  assert.equal(of('state').at(-1).state, 'thinking');
  c.answer('k1', true);
  await said;
  assert.deepEqual(client.sent[1], { type: 'user.tool_confirmation', tool_use_id: 'k1', result: 'allow' });
  assert.deepEqual(done, { ok: true, text: 'Sent.' });
  assert.deepEqual(of('ask_cancel'), [{ t: 'ask_cancel', id: 'k1' }], 'the question goes away once the session has the answer');

  got.length = 0;
  const again = c.say('Now the other one');
  await until(() => of('ask').length);
  const id = of('ask')[0].id;
  c.answer(id, false);
  assert.deepEqual(await again, { ok: true, text: 'Okay, not sent.' });
  assert.deepEqual(client.sent.at(-1), { type: 'user.tool_confirmation', tool_use_id: id, result: 'deny', deny_message: 'The user said no.' });
  assert.deepEqual(of('ask').map((m) => m.id), [id], 'asked once');
}

// Reading a session back: only the asks still open are asked, once, after the history; an answer that can't be sent
// is logged, not thrown.
{
  const ask = (id) => ({ id, type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' });
  const client = fakeClient({
    history: [{ id: 'q1', type: 'user.message', content: [{ type: 'text', text: 'Clean up' }] }, ask('a1'), { id: 'q3', type: 'user.tool_confirmation', tool_use_id: 'a1', result: 'allow' }, ask('a2'), idle('q5', 'requires_action')],
    onSend: (events, c) => { if (events[0].type === 'user.message') c.push(echoOf(events, c)); },
    failSend: (events) => (events[0].type === 'user.tool_confirmation' ? err('offline') : null),
  });
  const logs = [];
  const { c, of } = chat(client, { session: 'sesn_9', log: (...a) => logs.push(a) });
  const said = c.say('Go on');
  await until(() => of('ask').length);
  await pause();
  assert.deepEqual(of('ask').map((m) => m.id), ['a2'], 'the answered one is not asked again');
  assert.deepEqual(of('ask_cancel'), []);
  c.answer('a2', true);
  await until(() => logs.length);
  assert.deepEqual(logs, [['cloud_send', { error: 'offline' }]]);
  c.close();
  assert.deepEqual(await said, { ok: false, error: 'Closed' });
}

// ---------- stop: an interrupt; the turn ends as stopped, and the conversation goes on ----------
{
  const client = fakeClient({ onSend: (events, c) => {
    const n = c.sent.length, first = events[0].type === 'user.message' && n === 1;
    if (first) c.push(echoOf(events, c), { id: 'r1', type: 'session.status_running' }, msg('m1', 'Let me look'));
    else if (events[0].type === 'user.interrupt') c.push(idle('i1'));
    else turn('Here again.')(events, c);
  } });
  const { c, of } = chat(client);
  const said = c.say('Long job');
  await until(() => of('text').length);
  c.stop();
  assert.deepEqual(await said, { ok: false, error: 'Stopped' });
  assert.deepEqual(client.sent[1], { type: 'user.interrupt' });
  assert.equal(of('state').at(-1).state, 'idle');
  assert.deepEqual(await c.say('Still there?'), { ok: true, text: 'Here again.' }, 'a stopped turn does not end the conversation');
  assert.equal(client.created.length, 1);
  c.stop();
  await pause();
  assert.equal(client.sent.filter((e) => e.type === 'user.interrupt').length, 1, 'nothing to stop: nothing sent');
}

// ---------- close: lets go at once, the session is left as it is ----------
{
  const client = fakeClient({ onSend: (events, c) => c.push(echoOf(events, c), msg('m1', 'Working on it')) });
  const { c, got, of } = chat(client);
  const said = c.say('Long job');
  await until(() => of('text').length);
  got.length = 0;
  c.close();
  assert.deepEqual(await said, { ok: false, error: 'Closed' });
  assert.equal(client.streams.at(-1).signal.aborted, true, 'the stream is aborted');
  assert.ok(!client.sent.some((e) => e.type === 'user.interrupt'), 'no interrupt');
  client.push(msg('m2', 'Late words'));
  await pause();
  assert.deepEqual(got, [], 'nothing more is passed on');
  assert.equal(c.session, 'sesn_1');
  const before = client.calls.length;
  assert.deepEqual(await c.say('Hello?'), { ok: false, error: 'Closed' });
  c.answer('k1', true); c.stop();
  await pause();
  assert.equal(client.calls.length, before, 'a closed conversation sends nothing');
}

// ---------- busy, and nothing to send ----------
{
  const client = fakeClient({ onSend: (events, c) => { if (c.sent.length === 1) c.push(echoOf(events, c)); } });
  const { c, got } = chat(client);
  assert.deepEqual(await c.say('   '), { ok: false, error: 'Nothing to send' });
  assert.deepEqual(await c.say(), { ok: false, error: 'Nothing to send' });
  assert.deepEqual(client.calls, [], 'no session for nothing');
  assert.deepEqual(got, []);
  const said = c.say('First');
  assert.deepEqual(await c.say('Second'), { ok: false, error: 'Busy' });
  await until(() => client.sent.length);
  assert.deepEqual(await c.say('Third'), { ok: false, error: 'Busy' });
  assert.deepEqual(userMessages(client).map((e) => e.content[0].text), ['First'], 'only the running turn was sent');
  client.push(msg('m1', 'Done.'), idle('i1'));
  assert.deepEqual(await said, { ok: true, text: 'Done.' }, 'the running turn is not disturbed');
}

// ---------- a dropped connection: followed again, nothing lost, nothing said twice ----------
{
  const client = fakeClient({ onSend: (events, c) => c.push(echoOf(events, c), { id: 'r1', type: 'session.status_running' }, msg('m1', 'Part one')) });
  const logs = [];
  const { c, of } = chat(client, { log: (...a) => logs.push(a) });
  const said = c.say('Tell me');
  await until(() => of('text').length === 1);
  client.history.push(msg('m2', 'Part two')); // written while the connection was down: only the history has it
  client.drop();
  await until(() => of('text').length === 2);
  client.push(msg('m2', 'Part two'), msg('m1', 'Part one'), msg('m3', 'Part three'), idle('i1')); // a stream that repeats itself
  assert.deepEqual(await said, { ok: true, text: 'Part one\n\nPart two\n\nPart three' });
  assert.deepEqual(of('text').map((m) => m.text), ['Part one', 'Part two', 'Part three']);
  assert.equal(client.calls.filter((x) => x === 'stream').length, 2, 'the stream was opened again');
  assert.equal(userMessages(client).length, 1, 'the message is sent once');
  assert.deepEqual(of('state').map((m) => m.state), ['connecting', 'thinking', 'connecting', 'thinking', 'idle']);
  assert.deepEqual(logs, [['cloud_stream', { error: 'socket hang up', status: null }]]);
}

// The message not sent yet: tried again until it goes through (once); given up after 8 tries; a refused one fails
// with the reason at once.
{
  let n = 0;
  const client = fakeClient({ onSend: turn('Done.'), failSend: (events) => (events[0].type === 'user.message' && n++ < 2 ? err('overloaded', 529) : null) });
  const { c } = chat(client);
  assert.deepEqual(await c.say('Do it'), { ok: true, text: 'Done.' });
  assert.equal(userMessages(client).length, 1, 'sent once it went through');
  assert.equal(client.calls.filter((x) => x === 'send').length, 3);

  const down = fakeClient({ failSend: () => err('fetch failed') });
  const d = chat(down);
  assert.deepEqual(await d.c.say('Do it'), { ok: false, error: "Couldn't send the task to the cloud agent (no connection)" });
  assert.equal(down.calls.filter((x) => x === 'send').length, 8, 'eight tries');
  assert.equal(d.of('state').at(-1).state, 'idle');

  const refused = fakeClient({ failSend: () => err('messages: text too long', 400) });
  const r = chat(refused);
  assert.deepEqual(await r.c.say('Do it'), { ok: false, error: 'The cloud agent refused the task: messages: text too long' });
  assert.equal(refused.calls.filter((x) => x === 'send').length, 1, 'not sent again');
}

// ---------- failures say what to do ----------
{
  const noKey = fakeClient({ fail: err('unauthorized', 401) });
  const a = chat(noKey);
  assert.deepEqual(await a.c.say('Hi'), { ok: false, error: 'The Anthropic API key was refused (check it in Settings)' });
  assert.deepEqual(noKey.calls, ['create'], 'nothing followed, nothing sent');
  assert.equal(a.c.session, null);
  assert.deepEqual(a.got, [{ t: 'state', state: 'connecting' }, { t: 'state', state: 'idle' }]);

  const noAgent = chat(fakeClient({ fail: err('not found', 404) }));
  assert.deepEqual(await noAgent.c.say('Hi'), { ok: false, error: "The cloud agent or environment in Settings wasn't found" });
  const offline = chat(fakeClient({ fail: err('fetch failed') }));
  assert.deepEqual(await offline.c.say('Hi'), { ok: false, error: "Couldn't reach the cloud agent: fetch failed" });

  // In a session that exists: the key refused (403 too), the session gone.
  const forbidden = fakeClient({ failStream: () => err('forbidden', 403) });
  assert.deepEqual(await chat(forbidden, { session: 'sesn_9' }).c.say('Hi'), { ok: false, error: 'The Anthropic API key was refused (check it in Settings)' });
  assert.deepEqual(forbidden.sent, []);
  const gone = fakeClient({ failStream: () => err('not found', 404) });
  assert.deepEqual(await chat(gone, { session: 'sesn_9' }).c.say('Hi'), { ok: false, error: 'The cloud session is gone' });

  // The spend cap reached is a failure; a custom tool Jarvis can't run gets an answer so the session moves on.
  const capped = fakeClient({ onSend: (events, c) => { if (events[0].type === 'user.message') c.push(echoOf(events, c), msg('b9', 'Half way'), { id: 'b0', type: 'agent.custom_tool_use', name: 'lint' }, idle('b1', 'budget_reached')); } });
  const b = chat(capped);
  assert.deepEqual(await b.c.say('Big job'), { ok: false, error: 'Reached its spend cap ($5)' });
  assert.deepEqual(capped.sent[1], { type: 'user.custom_tool_result', custom_tool_use_id: 'b0', is_error: true, content: [{ type: 'text', text: "Jarvis can't run custom tools for a cloud agent. Carry on without it." }] });
  assert.deepEqual(b.of('text').map((m) => m.text), ['Half way']);
  const ended = fakeClient({ onSend: (events, c) => c.push(echoOf(events, c), { id: 'x1', type: 'session.status_terminated' }) });
  assert.deepEqual(await chat(ended).c.say('Hi'), { ok: false, error: 'The cloud session ended' });
}

// ---------- the reply as it is written: previews (event deltas), then the message itself ----------
{
  const start = (id) => ({ type: 'event_start', event: { type: 'agent.message', id } });
  const delta = (id, text, index = 0) => ({ type: 'event_delta', event_id: id, delta: { type: 'content_delta', index, content: { type: 'text', text } } });
  const client = fakeClient({ onSend: (events, c) => {
    if (events.at(-1)?.type !== 'user.message') return;
    c.push({ id: 'u1', type: 'user.message', content: events.at(-1).content }, { id: 'r1', type: 'session.status_running' },
      start('m1'), delta('m1', 'Hello. '), delta('m1', 'How are'), delta('m1', ' you?'), msg('m1', 'Hello. How are you?'),
      // A preview the server cut short (deltas are best effort): the message still arrives whole.
      start('m2'), delta('m2', 'Second'), msg('m2', 'Second thing.'), idle('i1'));
  } });
  const asked = [], stream = client.beta.sessions.events.stream;
  client.beta.sessions.events.stream = (sid, params) => { asked.push(params); return stream(sid, params); };
  const { c, got } = chat(client);
  const r = await c.say('hi');
  assert.deepEqual(asked[0], { event_deltas: ['agent.message'] }, 'the stream asks for previews of what the agent says');
  assert.deepEqual(got.filter((m) => m.t === 'delta' || m.t === 'text'), [
    { t: 'delta', id: 'm1', text: 'Hello. ' }, { t: 'delta', id: 'm1', text: 'How are' }, { t: 'delta', id: 'm1', text: ' you?' },
    { t: 'text', id: 'm1', text: 'Hello. How are you?' },
    { t: 'delta', id: 'm2', text: 'Second' }, { t: 'text', id: 'm2', text: 'Second thing.' },
  ], 'each fragment as it arrives, then the message that stands');
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Hello. How are you?\n\nSecond thing.', 'the answer is built from the messages, never from previews');
  c.close();
}
// Previews refused (an older API): the conversation goes on without them.
{
  let refused = 0;
  const client = fakeClient({ onSend: turn('Fine') });
  const stream = client.beta.sessions.events.stream;
  client.beta.sessions.events.stream = (sid, params) => { if (params?.event_deltas) { refused++; return Promise.reject(err('event_deltas: unknown parameter', 400)); } return stream(sid, params); };
  const { c, of } = chat(client);
  assert.deepEqual(await c.say('hi'), { ok: true, text: 'Fine' });
  assert.equal(refused, 1, 'asked for once, then left out');
  assert.deepEqual(of('text').map((m) => m.text), ['Fine']);
  assert.deepEqual(await c.say('again'), { ok: true, text: 'Fine' });
  assert.equal(refused, 1);
  c.close();
}
// A stopped turn says nothing more, even if the agent's last words were already on their way.
{
  const client = fakeClient({ onSend: (events, c) => {
    if (events[0].type === 'user.message') c.push(echoOf(events, c), { id: 'r1', type: 'session.status_running' });
    if (events[0].type === 'user.interrupt') c.push({ type: 'event_delta', event_id: 'm9', delta: { type: 'content_delta', index: 0, content: { type: 'text', text: 'Too late' } } }, msg('m9', 'Too late'), idle('i9'));
  } });
  const { c, got } = chat(client);
  const said = c.say('hi');
  await until(() => client.sent.length === 1 && got.some((m) => m.t === 'state' && m.state === 'thinking'));
  await pause();
  c.stop();
  assert.deepEqual(await said, { ok: false, error: 'Stopped' });
  assert.deepEqual(got.filter((m) => m.t === 'delta' || m.t === 'text'), [], 'nothing is passed on after Stop');
  c.close();
}

// ---------- a spoken conversation: the agent is told so, once, with the session's first message ----------
{
  const VOICE = 'The user is talking to you. Answer briefly.';
  const client = fakeClient({ onSend: (events, c) => {
    const said = events.find((e) => e.type === 'user.message');
    if (said) c.push({ id: `u${c.sent.length}`, type: 'user.message', content: said.content }, msg(`m${c.sent.length}`, 'Sure'), idle(`i${c.sent.length}`));
  } });
  const { c } = chat(client, { system: VOICE });
  assert.equal((await c.say('first')).ok, true);
  assert.equal((await c.say('second')).ok, true);
  assert.deepEqual(client.sent.map((e) => e.type), ['system.message', 'user.message', 'user.message'], 'before the first message only');
  assert.deepEqual(client.sent[0].content, [{ type: 'text', text: VOICE }]);
  c.close();
  // A session carried on from before was already told.
  const old = fakeClient({ history: [{ id: 'u0', type: 'user.message', content: [{ type: 'text', text: 'earlier' }] }, msg('m0', 'ok'), idle('i0')], onSend: turn('Yes') });
  const again = chat(old, { system: VOICE, session: 'sesn_old' });
  assert.equal((await again.c.say('more')).ok, true);
  assert.deepEqual(old.sent.map((e) => e.type), ['user.message']);
  again.c.close();
}
// A model that takes no system messages: the message goes alone, and it isn't tried again.
{
  const client = fakeClient({
    failSend: (events) => (events.some((e) => e.type === 'system.message') ? err('model_does_not_support_mid_conversation_system', 400) : null),
    onSend: turn('Hi there'),
  });
  const { c } = chat(client, { system: 'Spoken.' });
  assert.deepEqual(await c.say('hi'), { ok: true, text: 'Hi there' });
  assert.deepEqual(await c.say('hi again'), { ok: true, text: 'Hi there' });
  assert.deepEqual(client.sent.map((e) => e.type), ['user.message', 'user.message']);
  assert.equal(client.calls.filter((x) => x === 'send').length, 3, 'one refused try, then each message once');
  c.close();
}

// ---------- attachments: images and documents go with the message ----------
// The fake Files API and session resources: each upload gets the next id; what was uploaded and mounted is kept.
function withFiles(client, { failUpload = null } = {}) {
  client.uploaded = []; client.mounted = [];
  client.files = { upload: async (p) => { client.calls.push('upload'); if (failUpload) throw failUpload; client.uploaded.push(p.file); return { id: `file_${client.uploaded.length}` }; } };
  client.beta.sessions.resources = { add: async (sid, p) => { client.calls.push('mount'); client.mounted.push({ sid, ...p }); return { id: 'sesrsc_1', type: 'file', file_id: 'file_copy', mount_path: `/mnt/session/uploads/${p.file_id}` }; } };
  return client;
}
const file = (name, type, text = 'x') => new File([text], name, { type });
{ // an image and a PDF: uploaded, then named in the message ahead of the words
  const client = withFiles(fakeClient({ onSend: turn('A cat.') }));
  const { c } = chat(client);
  assert.deepEqual(await c.say('What is this?', { files: [file('cat.png', 'image/png'), file('report.pdf', 'application/pdf')] }), { ok: true, text: 'A cat.' });
  assert.deepEqual(client.uploaded.map((f) => [f.name, f.type]), [['cat.png', 'image/png'], ['report.pdf', 'application/pdf']]);
  assert.deepEqual(userMessages(client)[0].content, [
    { type: 'image', source: { type: 'file', file_id: 'file_1' } },
    { type: 'document', source: { type: 'file', file_id: 'file_2' } },
    { type: 'text', text: 'What is this?' },
  ]);
  assert.ok(client.calls.indexOf('upload') < client.calls.indexOf('send'), 'uploaded before the message goes');
  assert.deepEqual(client.mounted, [], 'nothing to mount: the agent reads these in the message');
  c.close();
}
{ // text of any kind (notes, a table, code) is a document the agent reads: uploaded as plain text
  const client = withFiles(fakeClient({ onSend: turn('Notes.') }));
  const { c } = chat(client);
  await c.say('Sum it up', { files: [file('notes.md', 'text/markdown', '# Hi'), file('table.csv', ''), file('data.json', 'application/json')] });
  assert.deepEqual(client.uploaded.map((f) => [f.name, f.type]), [['notes.md', 'text/plain'], ['table.csv', 'text/plain'], ['data.json', 'text/plain']]);
  assert.equal(await client.uploaded[0].text(), '# Hi', 'the same bytes');
  assert.deepEqual(userMessages(client)[0].content.map((b) => b.type), ['document', 'document', 'document', 'text']);
  c.close();
}
{ // any other file (a Word document, a spreadsheet) is put in the agent's sandbox, and the message says where
  const client = withFiles(fakeClient({ onSend: turn('Read.') }));
  const { c } = chat(client);
  assert.deepEqual(await c.say('Check the totals', { files: [file('budget.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')] }), { ok: true, text: 'Read.' });
  assert.deepEqual(client.mounted, [{ sid: 'sesn_1', type: 'file', file_id: 'file_1' }]);
  assert.deepEqual(userMessages(client)[0].content, [{ type: 'text', text: 'Check the totals\n\nAttached, in your sandbox: budget.xlsx at /mnt/session/uploads/file_1' }]);
  c.close();
}
{ // a marked area: what it is comes right before it, and with nothing said the question is about it
  const client = withFiles(fakeClient({ onSend: turn('A paw.') }));
  const { c } = chat(client);
  const area = Object.assign(file('cat (area).jpg', 'image/jpeg'), { note: 'The area I marked in cat.png:' });
  assert.deepEqual(await c.say('', { files: [file('cat.png', 'image/png'), area] }), { ok: true, text: 'A paw.' });
  assert.deepEqual(userMessages(client)[0].content, [
    { type: 'image', source: { type: 'file', file_id: 'file_1' } },
    { type: 'text', text: 'The area I marked in cat.png:' },
    { type: 'image', source: { type: 'file', file_id: 'file_2' } },
    { type: 'text', text: 'What is this? Explain it simply.' },
  ]);
  c.close();
}
{ // files alone: the message still has words
  const client = withFiles(fakeClient({ onSend: turn('A cat.') }));
  const { c } = chat(client);
  assert.deepEqual(await c.say('', { files: [file('cat.png', 'image/png')] }), { ok: true, text: 'A cat.' });
  assert.deepEqual(userMessages(client)[0].content.at(-1), { type: 'text', text: 'Take a look at what I attached.' });
  assert.deepEqual(await c.say('', { files: [] }), { ok: false, error: 'Nothing to send' });
  c.close();
}
{ // an upload that fails: the turn ends saying which file, and nothing is sent
  const client = withFiles(fakeClient({ onSend: turn('never') }), { failUpload: err('too large', 413) });
  const { c, of } = chat(client);
  assert.deepEqual(await c.say('What is this?', { files: [file('cat.png', 'image/png')] }), { ok: false, error: "Couldn't send cat.png: too large" });
  assert.deepEqual(client.sent, []);
  assert.equal(of('state').at(-1).state, 'idle');
  client.files.upload = async () => { throw err('unauthorized', 401); };
  assert.deepEqual(await c.say('What is this?', { files: [file('cat.png', 'image/png')] }), { ok: false, error: 'The Anthropic API key was refused (check it in Settings)' });
  c.close();
}
{ // stopped while a file is on its way up: the message never goes
  const client = withFiles(fakeClient({ onSend: turn('never') }));
  let arrived; client.files.upload = () => new Promise((r) => { arrived = () => r({ id: 'file_1' }); });
  const { c } = chat(client);
  const said = c.say('What is this?', { files: [file('cat.png', 'image/png')] });
  await until(() => arrived);
  c.stop(); arrived();
  assert.deepEqual(await said, { ok: false, error: 'Stopped' });
  await pause();
  assert.deepEqual(userMessages(client), [], 'nothing for the agent to answer unseen');
  c.close();
}
{ // no files, as before: the words alone, and nothing uploaded
  const client = withFiles(fakeClient({ onSend: turn('Hi there') }));
  const { c } = chat(client);
  assert.deepEqual(await c.say('hi'), { ok: true, text: 'Hi there' });
  assert.deepEqual(userMessages(client)[0].content, [{ type: 'text', text: 'hi' }]);
  assert.ok(!client.calls.includes('upload') && !client.calls.includes('mount'));
  c.close();
}

console.log('cloud chat tests: passed');

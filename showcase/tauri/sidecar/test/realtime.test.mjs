// The Realtime Live adapter (realtime.mjs): Grok Voice over the OpenAI Realtime protocol, speaking the same contract as
// live.mjs. A fake WebSocket plays the server's side: connect(url, {headers}) records what it was asked for and hands
// back a socket that records every JSON message sent and lets the test push server events. No network. Run: npm test
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createRealtimeLive } from '../realtime.mjs';
import { LIVE_PROVIDERS } from '../liveproviders.mjs';
import { createLiveBrain } from '../livebrain.mjs';

const grok = LIVE_PROVIDERS.grok;
const fakeServer = ({ fail = null } = {}) => {
  const sockets = [];
  const connect = async (url, opts) => {
    if (fail) throw fail;
    const s = {
      url, opts, sent: [], closed: false,
      send: (text) => s.sent.push(JSON.parse(text)),
      close: () => { s.closed = true; },
      // The server's side, for the test.
      open: () => s.onopen?.({}),
      server: (ev) => s.onmessage?.({ data: JSON.stringify(ev) }),
      error: (message) => s.onerror?.({ message }),
      drop: (code = 1006, reason = '') => s.onclose?.({ code, reason }),
      of: (type) => s.sent.filter((m) => m.type === type),
    };
    sockets.push(s);
    return s;
  };
  return { connect, sockets };
};
const setup = (opts = {}) => {
  const t = fakeServer(opts);
  const out = [];
  const live = createRealtimeLive({ connect: t.connect, emit: (e) => out.push(e), key: 'xai-k', card: grok, systemInstruction: 'You are Jarvis.', tools: [{ type: 'function', name: 'remember', description: 'Save', parameters: { type: 'object', properties: {} } }], ...opts.live });
  return { t, out, live };
};
// A started call whose session is configured (open + session.updated).
const ready = async (opts) => {
  const r = setup(opts);
  await r.live.start();
  r.s = r.t.sockets[0];
  r.s.open();
  r.s.server({ type: 'session.updated', session: {} });
  return r;
};
const tick = () => new Promise((r) => setTimeout(r, 0));
const states = (out) => out.filter((e) => e.type === 'state').map((e) => e.state);

{ // Start opens one socket to the card's endpoint with the model and the key, then configures the session once.
  const { t, out, live } = setup({ live: { languageHint: 'es-ES' } });
  await live.start();
  const s = t.sockets[0];
  assert.equal(s.url, 'wss://api.x.ai/v1/realtime?model=grok-voice-3.0');
  assert.equal(s.opts.headers.Authorization, 'Bearer xai-k');
  assert.equal(live.state, 'connecting');
  s.open();
  const [upd, ...more] = s.of('session.update');
  assert.equal(more.length, 0, 'configured once');
  assert.equal(upd.session.instructions, 'You are Jarvis.');
  assert.equal(upd.session.voice, 'eve', 'the card\'s default voice');
  assert.deepEqual(upd.session.turn_detection, { type: 'server_vad' });
  assert.deepEqual(upd.session.audio.input.format, { type: 'audio/pcm', rate: 16000 });
  assert.deepEqual(upd.session.audio.output.format, { type: 'audio/pcm', rate: 24000 });
  assert.equal(upd.session.audio.input.transcription.language_hint, 'es-ES');
  assert.deepEqual(upd.session.tools.map((x) => x.name), ['remember'], 'tools passed through as given');
  // Mic audio waits for the session to be configured, then goes in as base64.
  live.pushAudio(Buffer.from([1, 2, 3]));
  assert.equal(s.of('input_audio_buffer.append').length, 0, 'no mic audio before session.updated');
  assert.equal(live.state, 'connecting');
  s.server({ type: 'session.updated', session: {} });
  assert.equal(live.state, 'listening');
  live.pushAudio(Buffer.from([1, 2, 3]));
  live.pushAudio('BAUG');
  assert.deepEqual(s.of('input_audio_buffer.append'), [{ type: 'input_audio_buffer.append', audio: 'AQID' }, { type: 'input_audio_buffer.append', audio: 'BAUG' }]);
  assert.deepEqual(states(out), ['connecting', 'listening']);
}

{ // A model and voice given override the card; no language hint means none is sent.
  const { t, live } = setup({ live: { model: 'grok-voice-latest', voice: 'ara' } });
  await live.start();
  t.sockets[0].open();
  assert.equal(t.sockets[0].url, 'wss://api.x.ai/v1/realtime?model=grok-voice-latest');
  const upd = t.sockets[0].of('session.update')[0];
  assert.equal(upd.session.voice, 'ara');
  assert.equal(upd.session.audio.input.transcription.language_hint, undefined);
}

{ // Her audio: one stable id per reply at the card's output rate, the legacy event name too; its end ends it.
  const { s, out, live } = await ready();
  s.server({ type: 'response.created', response: { id: 'r1' } });
  assert.equal(live.state, 'thinking');
  s.server({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AQID' });
  s.server({ type: 'response.audio.delta', response_id: 'r1', delta: 'BAUG' });
  const chunks = out.filter((e) => e.type === 'audio');
  assert.deepEqual(chunks[0], { type: 'audio', id: chunks[0].id, rate: 24000, pcm: 'AQID' });
  assert.equal(chunks[1].id, chunks[0].id);
  assert.equal(chunks[1].pcm, 'BAUG');
  assert.equal(live.state, 'speaking');
  s.server({ type: 'response.output_audio.done', response_id: 'r1' });
  assert.deepEqual(out.at(-1), { type: 'audioEnd', id: chunks[0].id });
  s.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  assert.equal(out.filter((e) => e.type === 'audioEnd').length, 1, 'ended once');
  assert.equal(live.state, 'listening');
  // A reply whose audio never says done is ended at response.done; the next reply has a new id.
  s.server({ type: 'response.created', response: { id: 'r2' } });
  s.server({ type: 'response.output_audio.delta', response_id: 'r2', delta: 'BwgJ' });
  const id2 = out.at(-1).id;
  assert.notEqual(id2, chunks[0].id);
  s.server({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
  assert.ok(out.some((e) => e.type === 'audioEnd' && e.id === id2));
}

{ // Captions: their words (cumulative, then completed) and hers (deltas, then done); a turn starts their words.
  const { s, out } = await ready();
  s.server({ type: 'input_audio_buffer.speech_started' });
  s.server({ type: 'conversation.item.input_audio_transcription.updated', transcript: 'Open the' });
  s.server({ type: 'conversation.item.input_audio_transcription.updated', transcript: 'Open the repo' });
  s.server({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Open the repo.' });
  s.server({ type: 'response.created', response: { id: 'r1' } });
  s.server({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'On ' });
  s.server({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'it.' });
  s.server({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: 'On it.' });
  s.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  const talk = out.filter((e) => e.type === 'caption' || e.type === 'turn');
  assert.deepEqual(talk, [
    { type: 'turn' },
    { type: 'caption', who: 'user', text: 'Open the', done: false },
    { type: 'caption', who: 'user', text: 'Open the repo', done: false },
    { type: 'caption', who: 'user', text: 'Open the repo.', done: true },
    { type: 'caption', who: 'jarvis', text: 'On ', done: false },
    { type: 'caption', who: 'jarvis', text: 'On it.', done: false },
    { type: 'caption', who: 'jarvis', text: 'On it.', done: true },
  ]);
  s.server({ type: 'conversation.item.input_audio_transcription.updated', transcript: 'Thanks' });
  assert.equal(out.filter((e) => e.type === 'turn').length, 2, 'their next words after her turn are a new turn');
}

{ // They cut in while she speaks: interrupted, and the rest of that reply is dropped; the next reply plays.
  const { s, out, live } = await ready();
  s.server({ type: 'response.created', response: { id: 'r1' } });
  s.server({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AQID' });
  s.server({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'Well, ' });
  const first = out.filter((e) => e.type === 'audio')[0].id;
  s.server({ type: 'input_audio_buffer.speech_started' });
  assert.deepEqual(out.at(-1).type === 'state' ? out.at(-2) : out.at(-1), { type: 'interrupted' });
  assert.equal(live.state, 'listening');
  const n = out.length;
  s.server({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'BAUG' });
  s.server({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: 'as I said' });
  s.server({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  assert.equal(out.length, n, 'late deltas of the cut reply are dropped');
  s.server({ type: 'response.created', response: { id: 'r2' } });
  s.server({ type: 'response.output_audio.delta', response_id: 'r2', delta: 'BwgJ' });
  assert.notEqual(out.at(-1).id, first, 'the next reply has a new id');
  // Speech while she is quiet is not a cut-in.
  s.server({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
  const m = out.filter((e) => e.type === 'interrupted').length;
  s.server({ type: 'input_audio_buffer.speech_started' });
  s.server({ type: 'input_audio_buffer.speech_started' });
  assert.ok(out.filter((e) => e.type === 'interrupted').length <= m + 1, 'at most one cut for one reply');
}

{ // Tool calls of one reply come together with parsed args; respond sends one output each and one response.create.
  const { s, out, live } = await ready();
  s.server({ type: 'response.created', response: { id: 'r1' } });
  s.server({ type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'c1', name: 'remember', arguments: '{"fact":"tea"}' });
  s.server({ type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'c2', name: 'web_search', arguments: '' });
  assert.ok(!out.some((e) => e.type === 'toolCall'), 'held until the reply is done');
  s.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  assert.deepEqual(out.filter((e) => e.type === 'toolCall'), [{ type: 'toolCall', calls: [{ id: 'c1', name: 'remember', args: { fact: 'tea' } }, { id: 'c2', name: 'web_search', args: {} }] }]);
  live.respond([{ id: 'c1', name: 'remember', response: { output: 'Saved.' } }, { id: 'c2', name: 'web_search', response: { error: 'offline' } }]);
  const items = s.of('conversation.item.create').map((m) => m.item);
  assert.deepEqual(items, [
    { type: 'function_call_output', call_id: 'c1', output: 'Saved.' },
    { type: 'function_call_output', call_id: 'c2', output: JSON.stringify({ error: 'offline' }) },
  ]);
  assert.equal(s.of('response.create').length, 1);
  assert.equal(s.sent.at(-1).type, 'response.create', 'after the outputs');
  // A cancelled reply with calls: they are dropped.
  s.server({ type: 'response.created', response: { id: 'r2' } });
  s.server({ type: 'response.function_call_arguments.done', response_id: 'r2', call_id: 'c3', name: 'remember', arguments: '{}' });
  s.server({ type: 'response.done', response: { id: 'r2', status: 'cancelled' } });
  assert.deepEqual(out.at(-1).type === 'state' ? out.at(-2) : out.at(-1), { type: 'toolCancel', ids: ['c3'] });
  assert.equal(out.filter((e) => e.type === 'toolCall').length, 1);
}

{ // A note goes in as their message and asks for an answer; a picture sends nothing and doesn't throw.
  const { s, live } = await ready();
  const before = s.sent.length;
  live.pushImage(Buffer.from([9]), 'image/png');
  assert.equal(s.sent.length, before, 'no images in this protocol');
  live.pushNote('Agent "docs" finished.');
  assert.deepEqual(s.sent.slice(before), [
    { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Agent "docs" finished.' }] } },
    { type: 'response.create' },
  ]);
}

{ // A server error event is not the end of the call.
  const logged = [];
  const { s, out, live } = await ready({ live: { log: (m) => logged.push(m) } });
  s.server({ type: 'error', error: { message: 'Unknown event' } });
  assert.equal(live.state, 'listening');
  assert.ok(!out.some((e) => e.type === 'error'));
  assert.match(logged.join(' '), /Unknown event/);
}

{ // No key: a key error, no socket.
  const { t, out, live } = setup({ live: { key: () => '' } });
  await live.start();
  assert.equal(t.sockets.length, 0);
  assert.deepEqual(out.find((e) => e.type === 'error'), { type: 'error', reason: 'key', message: 'No Grok Voice key: add one on the keys card' });
  assert.equal(live.state, 'closed');
}

for (const [message, reason] of [['Unexpected server response: 401', 'key'], ['Unexpected server response: 403', 'key'], ['Unexpected server response: 429', 'quota'], ['getaddrinfo ENOTFOUND api.x.ai', 'network']]) {
  const { out, live } = setup({ fail: new Error(message) });
  await live.start();
  assert.equal(out.find((e) => e.type === 'error')?.reason, reason, message);
  assert.equal(live.state, 'closed');
}

{ // A handshake refused after the socket was made (ws reports it as error + close before open).
  const { t, out, live } = setup();
  await live.start();
  t.sockets[0].error('Unexpected server response: 401');
  t.sockets[0].drop(1006, '');
  assert.equal(out.find((e) => e.type === 'error')?.reason, 'key');
  assert.equal(live.state, 'closed');
}

{ // An unexpected close mid-call: dropped, then closed.
  const { s, out, live } = await ready();
  s.drop(1011, 'internal');
  const err = out.find((e) => e.type === 'error');
  assert.equal(err.reason, 'dropped');
  assert.equal(live.state, 'closed');
  assert.equal(out.at(-1).state, 'closed');
}

{ // Stop hangs up and says so; nothing after it.
  const { s, out, live } = await ready();
  live.stop();
  assert.ok(s.closed);
  assert.equal(live.state, 'closed');
  const n = out.length, sent = s.sent.length;
  s.server({ type: 'response.output_audio.delta', response_id: 'r9', delta: 'AQID' });
  s.drop(1000, '');
  live.pushAudio('AQID');
  live.pushNote('hi');
  await tick();
  assert.equal(out.length, n);
  assert.equal(s.sent.length, sent);
}
console.log('realtime adapter tests: passed');

{ // End to end through the brain: Grok asks for a tool, the tool runs, its output goes back with one response.create.
  const t = fakeServer();
  const ran = [];
  const remember = { name: 'remember', description: 'Save a fact', parameters: z.object({ fact: z.string() }), execute: async ({ fact }) => { ran.push(fact); return 'Saved.'; } };
  const out = [];
  const brain = createLiveBrain({ emit: (e) => out.push(e), tools: [remember], system: () => 'You are Jarvis.', provider: grok, adapters: { realtime: createRealtimeLive }, key: 'xai-k', connect: t.connect });
  await brain.start();
  const s = t.sockets[0];
  s.open();
  s.server({ type: 'session.updated', session: {} });
  const upd = s.of('session.update')[0];
  assert.match(upd.session.instructions, /You are Jarvis\./);
  assert.deepEqual(upd.session.tools.map((x) => [x.type, x.name]), [['function', 'remember']]);
  s.server({ type: 'response.created', response: { id: 'r1' } });
  s.server({ type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'c1', name: 'remember', arguments: '{"fact":"tea"}' });
  s.server({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ran, ['tea']);
  assert.deepEqual(s.of('conversation.item.create').map((m) => m.item), [{ type: 'function_call_output', call_id: 'c1', output: 'Saved.' }]);
  assert.equal(s.of('response.create').length, 1);
  assert.ok(out.some((e) => e.type === 'toolEnd' && e.id === 'c1' && e.ok));
  brain.stop();
}
console.log('realtime brain tests: passed');

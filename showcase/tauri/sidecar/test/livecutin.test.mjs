// Cutting in on her in a Live call (livecall.mjs): loud speech on the mic while she talks stops her playback at once,
// without waiting for Gemini's `interrupted`, and the rest of that reply's audio is dropped. Quiet or short noise
// doesn't stop her, and her next reply plays normally. Synthetic 16 kHz PCM frames, the real Live brain, a fake
// Live transport plays Gemini's side. Run: npm test
import assert from 'node:assert/strict';
import { createLiveBrain } from '../livebrain.mjs';
import { createLiveCall } from '../livecall.mjs';

const fakeTransport = () => {
  const calls = [];
  const connect = async (params) => {
    const s = {
      sent: [], closed: false,
      sendRealtimeInput: (m) => s.sent.push({ realtime: m }),
      sendClientContent: (m) => s.sent.push({ content: m }),
      sendToolResponse: (m) => s.sent.push({ tool: m }),
      close() { s.closed = true; },
      server: (msg) => params.callbacks.onmessage(msg),
    };
    calls.push(s);
    return s;
  };
  return { connect, calls };
};
const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); }
};

// One helper mic frame: 21 ms of 16 kHz s16le mono, a sine at `level` of full scale, as base64 (what live_pcm carries).
const frame = (level, ms = 21) => {
  const n = Math.round(16 * ms), b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 3) * level * 32767), i * 2);
  return b.toString('base64');
};
const frames = (level, count) => Array.from({ length: count }, () => frame(level));
const her = (data) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data } }] } } });

const setup = async (opts = {}) => {
  const t = fakeTransport();
  const uis = [], logs = [];
  const call = createLiveCall({
    makeBrain: async (emit) => createLiveBrain({ emit, connect: t.connect, key: 'k', tools: [], system: () => 'You are Jarvis.' }),
    ui: (m) => uis.push(m), send: () => {}, ask: async () => null, toClassic: () => {}, log: (kind, data) => logs.push([kind, data]),
    ...opts,
  });
  await call.toggle();
  await until(() => t.calls.length === 1);
  const speech = () => uis.filter((m) => m.kind === 'speech');
  // The mic audio Gemini received, as base64 frames.
  const heard = () => t.calls[0].sent.map((m) => m.realtime?.audio?.data).filter(Boolean);
  const silent = (b64) => Buffer.from(b64, 'base64').every((x) => x === 0);
  return { s: t.calls[0], call, uis, speech, logs, heard, silent };
};

{ // Loud speech for ~150 ms while she talks stops her at once, and the rest of that reply is dropped.
  const { s, call, speech } = await setup();
  s.server(her('AAAA'));
  for (const f of frames(0.3, 8)) call.pcm(f); // 8 × 21 ms = 168 ms
  assert.deepEqual(speech().at(-1), { kind: 'speech', stop: true }, 'she stops before Gemini says interrupted');
  const n = speech().length;
  s.server(her('BBBB')); // still the cut reply: dropped
  assert.equal(speech().length, n);
  s.server({ serverContent: { interrupted: true } }); // Gemini's backstop still works
  s.server(her('CCCC')); // her next reply plays normally
  assert.equal(speech().at(-1).pcm, 'CCCC');
  call.hangUp();
}

{ // Quiet sound, or a short loud click, doesn't stop her.
  const { s, call, speech } = await setup();
  s.server(her('AAAA'));
  for (const f of frames(0.005, 30)) call.pcm(f); // quiet room / echo residue
  for (const f of frames(0.3, 3)) call.pcm(f); // a 63 ms knock
  for (const f of frames(0.005, 3)) call.pcm(f);
  for (const f of frames(0.3, 3)) call.pcm(f); // another, not joined to the first
  assert.ok(!speech().some((m) => m.stop), 'no stop');
  s.server(her('BBBB'));
  assert.equal(speech().at(-1).pcm, 'BBBB');
  call.hangUp();
}

{ // Talking while she is silent (no reply playing) doesn't send a stop: there's nothing to cut.
  const { call, speech } = await setup();
  for (const f of frames(0.3, 20)) call.pcm(f);
  assert.equal(speech().length, 0);
  call.hangUp();
}

{ // Speaking up at a normal level (above the bar, under `loud`) still cuts in: it just has to last longer than a peak
  // of her echo. Its first frames waited, and reach Gemini as they were once it's clear they're his.
  const { s, call, speech, heard, silent } = await setup();
  s.server(her('AAAA'));
  for (const f of frames(0.014, 25)) call.pcm(f); // her echo, ~0.01
  for (const f of frames(0.12, 12)) call.pcm(f); // 250 ms at ~0.085: no cut yet
  assert.ok(!speech().some((m) => m.stop), 'not after 250 ms');
  for (const f of frames(0.12, 12)) call.pcm(f); // 500 ms in all
  assert.deepEqual(speech().at(-1), { kind: 'speech', stop: true }, 'he cut in');
  assert.ok(heard().slice(-22).every((x) => !silent(x)), 'his first words reached Gemini');
  call.hangUp();
}

{ // Her echo as it really comes back (measured on a Mac mini, external speakers, USB mic): a low level (RMS ~0.01) with
  // peaks of 0.05-0.065 lasting a few hundred ms, as loud words of hers come through. Those peaks never cut her off.
  const { s, call, speech } = await setup();
  s.server(her('AAAA'));
  for (let i = 0; i < 6; i++) {
    for (const f of frames(0.014, 25)) call.pcm(f); // ~0.01 RMS for half a second
    for (const f of frames(0.09, 12)) call.pcm(f); // a 250 ms peak at ~0.064 RMS
  }
  assert.ok(!speech().some((m) => m.stop), 'her echo peaks never stop her');
  for (const f of frames(0.3, 10)) call.pcm(f); // he talks over her at ~0.21 RMS (his cut-ins measured 0.16-0.23)
  assert.deepEqual(speech().at(-1), { kind: 'speech', stop: true }, 'he still can');
  call.hangUp();
}

{ // His voice rising gradually (each frame under 1.5x the last, as a soft onset does) never lifts the bar above loud
  // speech: the bar has a ceiling at CUT_IN.loud, so once he is loud he cuts in, however he got there.
  const { s, call, speech } = await setup();
  s.server(her('AAAA'));
  for (const f of frames(0.014, 25)) call.pcm(f); // her echo
  for (const rms of [0.03, 0.044, 0.065, 0.09, 0.13, 0.19, 0.21, 0.21, 0.21, 0.21, 0.21, 0.21, 0.21, 0.21, 0.21]) call.pcm(frame(rms * Math.SQRT2));
  assert.deepEqual(speech().at(-1), { kind: 'speech', stop: true }, 'a ramped onset still cuts in');
  call.hangUp();
}

{ // Gemini's own voice detection doesn't hear the echo either: while she talks, mic frames below the cut-in level reach
  // Gemini as silence. His voice over hers, and everything he says while she is quiet, reach it as they are.
  const { s, call, heard, silent, logs } = await setup();
  call.pcm(frame(0.3)); // he speaks; she isn't talking
  assert.ok(!silent(heard().at(-1)), 'his words while she is quiet go through');
  s.server(her('AAAA'));
  for (const f of frames(0.05, 30)) call.pcm(f); // echo while she talks (~0.035)
  assert.ok(heard().slice(-30).every(silent), 'her echo reaches Gemini as silence');
  assert.equal(Buffer.from(heard().at(-1), 'base64').length, Buffer.from(frame(0.05), 'base64').length, 'same length, so timing holds');
  for (const f of frames(0.45, 8)) call.pcm(f); // he talks over her
  assert.ok(heard().slice(-8).every((x) => !silent(x)), 'talking over her goes through');
  assert.ok(logs.some(([k, d]) => k === 'live_cut' && d.by === 'local' && d.rms > d.echo), 'the local cut is logged with the level and echo');
  s.server({ serverContent: { interrupted: true } });
  s.server(her('BBBB'));
  s.server({ serverContent: { interrupted: true } }); // Gemini cut her on its own
  assert.ok(logs.some(([k, d]) => k === 'live_cut' && d.by === 'server'), "Gemini's cut is logged too");
  call.hangUp();
}

{ // The mic level reaches the screen's voice bars while he talks (0 to 1, louder is higher, at most every 50 ms), and
  // not while she talks (her voice moves them then).
  const { s, call, uis } = await setup();
  const levels = () => uis.filter((m) => m.kind === 'live' && m.level != null).map((m) => m.level);
  for (const f of frames(0.01, 3)) call.pcm(f);
  for (const f of frames(0.3, 3)) call.pcm(f);
  const got = levels();
  assert.ok(got.length >= 2 && got.length <= 6, `throttled (${got.length})`);
  assert.ok(got.every((v) => v >= 0 && v <= 1), 'between 0 and 1');
  assert.ok(got.at(-1) > got[0], 'louder is higher');
  const n = levels().length;
  s.server(her('AAAA'));
  for (const f of frames(0.01, 10)) call.pcm(f);
  assert.equal(levels().length, n, 'none while she talks');
  call.hangUp();
}

{ // A provider that decides turns with its own server voice detection (cutIn null, e.g. Grok): no local cut and no echo
  // gating. Everything the mic hears reaches it as it is, and only its interruption stops her.
  const { s, call, speech, heard, silent, logs } = await setup({ cutIn: null });
  s.server(her('AAAA'));
  for (const f of frames(0.09, 30)) call.pcm(f); // what would be echo
  for (const f of frames(0.45, 12)) call.pcm(f); // loud speech over her
  assert.ok(!speech().some((m) => m.stop), 'no local stop');
  assert.ok(heard().slice(-42).every((x) => !silent(x)), 'nothing silenced');
  assert.ok(!logs.some(([k, d]) => k === 'live_cut' && d.by === 'local'), 'no local cut logged');
  s.server({ serverContent: { interrupted: true } });
  assert.deepEqual(speech().at(-1), { kind: 'speech', stop: true }, "the server's interruption stops her");
  call.hangUp();
}

console.log('live cut-in tests passed');
process.exit(0);

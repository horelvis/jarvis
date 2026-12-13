import assert from 'node:assert/strict';
import { nativeFetch } from '../../../ios/native-fetch.mjs';
import { speakable, speaker, wave, callClock, device, areaOf } from '../../../ios/logic.mjs';

// The iOS page (showcase/ios): its fetch goes through Rust (http_fetch / http_abort), and replies are read aloud.
const enc = (s) => [...new TextEncoder().encode(s)];
// A fake Tauri: invoke records each call; the test plays Rust's side on the request's channel.
function tauri() {
  const calls = [];
  class Channel { onmessage = () => {}; }
  const invoke = async (cmd, args) => { calls.push({ cmd, args }); if (cmd === 'http_fetch' && invoke.refuse) throw invoke.refuse; };
  return { calls, invoke, Channel };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const until = async (ok, ms = 3000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 5)); };

// ---------- a request and its streamed response ----------
{
  const t = tauri(), fetch = nativeFetch(t);
  const pending = fetch('https://api.anthropic.com/v1/sessions', {
    method: 'post', headers: new Headers({ 'Anthropic-Beta': 'managed-agents-2026-04-01', 'x-api-key': 'keychain' }), body: '{"a":1}',
  });
  await tick();
  const { cmd, args } = t.calls[0];
  assert.equal(cmd, 'http_fetch');
  assert.equal(args.method, 'POST', 'the method in capitals');
  assert.equal(args.url, 'https://api.anthropic.com/v1/sessions');
  assert.equal(args.headers['anthropic-beta'], 'managed-agents-2026-04-01', 'headers as a plain object');
  assert.equal(args.body, '{"a":1}');
  assert.match(args.id, /\S/);
  args.channel.onmessage({ t: 'head', status: 200, headers: { 'content-type': 'text/event-stream' } });
  const res = await pending;
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  // Chunks arrive as they're written; a character split across two chunks survives.
  const reader = res.body.getReader(), dec = new TextDecoder();
  const euro = enc('€');
  args.channel.onmessage({ t: 'chunk', bytes: [...enc('data: 5'), euro[0]] });
  args.channel.onmessage({ t: 'chunk', bytes: euro.slice(1) });
  args.channel.onmessage({ t: 'end' });
  let text = '';
  for (;;) { const { done, value } = await reader.read(); if (done) break; text += dec.decode(value, { stream: true }); }
  assert.equal(text, 'data: 5€');
}

// ---------- no body: GET sends null, 204 has no body ----------
{
  const t = tauri(), fetch = nativeFetch(t);
  const pending = fetch(new URL('https://api.anthropic.com/v1/agents/agent_1'));
  await tick();
  assert.equal(t.calls[0].args.method, 'GET');
  assert.equal(t.calls[0].args.body, null);
  t.calls[0].args.channel.onmessage({ t: 'head', status: 204, headers: {} });
  assert.equal((await pending).body, null);
}

// ---------- failures: Rust refused it, the network dropped, the caller gave up ----------
{
  const t = tauri(), fetch = nativeFetch(t);
  t.invoke.refuse = 'Jarvis only talks to api.anthropic.com';
  await assert.rejects(fetch('https://evil.example/'), (e) => e instanceof TypeError && /only talks to api\.anthropic\.com/.test(e.message));
}
{
  const t = tauri(), fetch = nativeFetch(t);
  const pending = fetch('https://api.anthropic.com/v1/sessions');
  await tick();
  t.calls[0].args.channel.onmessage({ t: 'error', message: 'connection reset' });
  await assert.rejects(pending, /connection reset/);
}
{
  // Dropped after the response began: the body read fails, it doesn't end as if complete.
  const t = tauri(), fetch = nativeFetch(t);
  const pending = fetch('https://api.anthropic.com/v1/sessions/s/events/stream');
  await tick();
  const ch = t.calls[0].args.channel;
  ch.onmessage({ t: 'head', status: 200, headers: {} });
  const reader = (await pending).body.getReader();
  ch.onmessage({ t: 'error', message: 'connection reset' });
  await assert.rejects(reader.read(), /connection reset/);
}
{
  const t = tauri(), fetch = nativeFetch(t), ac = new AbortController();
  const pending = fetch('https://api.anthropic.com/v1/sessions/s/events/stream', { signal: ac.signal });
  await tick();
  ac.abort();
  await assert.rejects(pending, (e) => e.name === 'AbortError');
  const abort = t.calls.find((c) => c.cmd === 'http_abort');
  assert.equal(abort.args.id, t.calls[0].args.id, 'Rust is told to drop that request');
  // Already aborted: nothing is sent.
  const before = t.calls.length;
  await assert.rejects(fetch('https://api.anthropic.com/v1/sessions', { signal: ac.signal }), (e) => e.name === 'AbortError');
  assert.equal(t.calls.length, before);
}
{
  // The reader stopped reading (the SDK closed the stream): Rust is told too.
  const t = tauri(), fetch = nativeFetch(t);
  const pending = fetch('https://api.anthropic.com/v1/sessions/s/events/stream');
  await tick();
  t.calls[0].args.channel.onmessage({ t: 'head', status: 200, headers: {} });
  await (await pending).body.cancel();
  assert.ok(t.calls.some((c) => c.cmd === 'http_abort'));
  t.calls[0].args.channel.onmessage({ t: 'chunk', bytes: [1] }); // late chunks are ignored, not thrown
}

// ---------- what's read aloud: the words, not the Markdown ----------
assert.equal(speakable('## Plan\n\n**Two** urgent `emails` from [Ana](https://x.y/z).'), 'Plan. Two urgent emails from Ana.');
assert.equal(speakable('- first\n- second\n\n1. third'), 'first. second. third');
assert.equal(speakable('```js\nconst a = 1;\n```\nDone.'), 'Done.');
assert.equal(speakable('See https://example.com/a/b?c=d for more'), 'See example.com for more');
assert.equal(speakable('   '), '');
// ---------- reading a reply aloud while it is still being written ----------
{
  const sp = speaker();
  // Nothing until a sentence is whole; then each whole sentence once.
  assert.deepEqual(sp.delta('m1', 'Sure, I can'), []);
  assert.deepEqual(sp.delta('m1', ' do that. The first'), ['Sure, I can do that.']);
  assert.deepEqual(sp.delta('m1', ' step is easy! And'), ['The first step is easy!']);
  // The message itself arrives: only what wasn't said yet.
  assert.deepEqual(sp.text('m1', 'Sure, I can do that. The first step is easy! And then we rest.'), ['And then we rest.']);
  // A very short opener waits for company instead of being a clipped utterance of its own.
  assert.deepEqual(sp.delta('m2', 'Yes. '), []);
  assert.deepEqual(sp.delta('m2', 'It is at nine tomorrow. '), ['Yes. It is at nine tomorrow.']);
  assert.deepEqual(sp.text('m2', 'Yes. It is at nine tomorrow. '), []);
  // No previews at all (they are best effort): the whole message.
  assert.deepEqual(sp.text('m3', 'All of it at once.'), ['All of it at once.']);
  // A preview that doesn't match what finally stands, with nothing said yet: the message wins.
  assert.deepEqual(sp.delta('m4', 'Hmm'), []);
  assert.deepEqual(sp.text('m4', 'Different words entirely.'), ['Different words entirely.']);
  // …and with part already said: nothing is said twice or contradicted aloud.
  assert.deepEqual(sp.delta('m5', 'The meeting is on Monday. Bring'), ['The meeting is on Monday.']);
  assert.deepEqual(sp.text('m5', 'Something else.'), []);
  // A line break ends a sentence too; decimals and abbreviations inside one don't.
  assert.deepEqual(sp.delta('m6', 'It costs 3.50 dollars in total\nNext'), ['It costs 3.50 dollars in total']);
  // What is on screen for a message so far.
  assert.equal(sp.shown('m6'), 'It costs 3.50 dollars in total\nNext');
  // A new turn forgets the last one.
  sp.reset();
  assert.equal(sp.shown('m6'), '');
  assert.deepEqual(sp.text('m1', 'Fresh.'), ['Fresh.']);
}

// ---------- her voice as a wave: what is drawn, and where, at any moment ----------
{
  const w = wave({ every: 100, speed: 50, grow: 200 });
  // Nothing said: nothing but the caller's middle line.
  assert.deepEqual(w.marks(0, 300), []);
  // A mark is the loudest level of each 100 ms, and it is born at the right edge with no height.
  w.push(0.04, 1000); w.push(0.25, 1040); w.push(0.09, 1100);
  assert.deepEqual(w.marks(1100, 300), [{ x: 300, h: 0 }]);
  // It grows to its height (the root of the level) while it travels left at an even pace.
  assert.deepEqual(w.marks(1200, 300), [{ x: 295, h: 0.25 }]);
  assert.deepEqual(w.marks(1300, 300), [{ x: 290, h: 0.5 }]);
  assert.deepEqual(w.marks(3100, 300), [{ x: 200, h: 0.5 }]);
  // Silence leaves a gap, not a mark; out of range is held to the top.
  w.push(0, 3150); w.push(0, 3200);
  w.push(7, 3250); w.push(0, 3300);
  assert.deepEqual(w.marks(3500, 300).map((m) => m.h), [0.5, 1]);
  // What has crossed the whole bar is gone.
  assert.deepEqual(w.marks(1100 + 6100, 300).map((m) => m.h), [1]);
  w.reset();
  assert.deepEqual(w.marks(9000, 300), []);
}

console.log('iosapp tests passed');

// How long a call has lasted, as the screen shows it.
assert.equal(callClock(0), '0:00');
assert.equal(callClock(59_999), '0:59');
assert.equal(callClock(61_000), '1:01');
assert.equal(callClock(3_725_000), '1:02:05', 'past an hour the hours lead');
assert.equal(callClock(-5), '0:00', 'never negative');

// ---------- a file on its way up: the SDK's upload leaves through Rust whole, as bytes ----------
{
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const t = tauri(), client = new Anthropic({ apiKey: 'keychain', fetch: nativeFetch(t), dangerouslyAllowBrowser: true, maxRetries: 0 });
  const bytes = new Uint8Array(70000).map((_, i) => i % 251); // not text, and longer than one piece of the encoding
  const pending = client.files.upload({ file: new File([bytes], 'cat.png', { type: 'image/png' }) });
  await until(() => t.calls.length);
  const { args } = t.calls[0];
  assert.equal(args.method, 'POST');
  assert.equal(args.url, 'https://api.anthropic.com/v1/files');
  assert.equal(args.body, null, 'not a string');
  assert.match(args.headers['content-type'], /^multipart\/form-data; boundary=\S+/, 'the form names its own boundary');
  const sent = Buffer.from(args.bytes, 'base64');
  assert.ok(sent.includes('filename="cat.png"') && sent.includes('image/png'), 'the form, with the file named');
  assert.ok(sent.includes(Buffer.from(bytes)), 'and every byte of it');
  args.channel.onmessage({ t: 'head', status: 200, headers: { 'content-type': 'application/json' } });
  args.channel.onmessage({ t: 'chunk', bytes: enc('{"id":"file_1","type":"file"}') });
  args.channel.onmessage({ t: 'end' });
  assert.equal((await pending).id, 'file_1');
  // A request with words for a body goes as before: no bytes.
  const u = tauri();
  nativeFetch(u)('https://api.anthropic.com/v1/sessions', { method: 'POST', body: '{"a":1}' }).catch(() => {});
  await tick();
  assert.equal(u.calls[0].args.body, '{"a":1}');
  assert.equal(u.calls[0].args.bytes, null);
}

// ---------- which device the page is on: the words it uses and what the agent is told ----------
{
  assert.equal(device({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15', maxTouchPoints: 5 }), 'iPhone');
  assert.equal(device({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15', maxTouchPoints: 5 }), 'iPad');
  // A large iPad may ask for desktop pages: it says it is a Mac, but a Mac has no touch screen.
  assert.equal(device({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', maxTouchPoints: 5 }), 'iPad');
  assert.equal(device({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', maxTouchPoints: 0 }), 'iPhone', 'the page opened on a Mac to look at it');
  assert.equal(device(undefined), 'iPhone', 'nothing to go by');
}

// ---------- the area circled on a picture: the box round the line, with a little room, inside the picture ----------
{
  const size = { width: 1000, height: 500 }, at = (x, y) => ({ x, y });
  assert.deepEqual(areaOf([at(0.2, 0.2), at(0.6, 0.2), at(0.6, 0.8), at(0.2, 0.8)], size), { x: 170, y: 70, w: 460, h: 360 });
  assert.deepEqual(areaOf([at(-0.2, 0), at(1.3, 1)], size), { x: 0, y: 0, w: 1000, h: 500 }, 'never past the edges');
  assert.deepEqual(areaOf([at(0.2, 0.5), at(0.6, 0.5)], size), { x: 170, y: 220, w: 460, h: 60 }, 'a line under something is an area too');
  assert.equal(areaOf([at(0.5, 0.5), at(0.51, 0.5)], size), null, 'a tap marks nothing');
  assert.equal(areaOf([], size), null);
}

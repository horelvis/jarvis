// Live calls are remembered: each call's transcript is kept as its own session file (kind 'live'), also when the app
// quits mid-call; Classic keeps resuming its own conversation; the next call starts with a short recap of what was said
// lately (Live or Classic); and a call whose memory pass never ran (the app quit) gets it at the next start.
// The real call, store and memory pass; a fake Live transport and a fake side model. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-liveremember-'));
process.env.HOME = process.env.USERPROFILE = TMP;
process.env.JARVIS_DATA_DIR = path.join(TMP, 'data');
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const { createLiveBrain } = await import('../livebrain.mjs');
const { createLiveCall, learnPendingCalls, MIN_LEARN_CHARS } = await import('../livecall.mjs');
const { memoryFacts } = await import('../brain.mjs');
const S = await import('../store.mjs');
const SESSIONS = path.join(S.DIR, 'sessions');
const files = () => (fs.existsSync(SESSIONS) ? fs.readdirSync(SESSIONS).filter((n) => n.endsWith('.json')).sort() : []);
const read = (id) => JSON.parse(fs.readFileSync(path.join(SESSIONS, `${id}.json`), 'utf8'));
const clearSessions = () => fs.rmSync(SESSIONS, { recursive: true, force: true });

const until = async (fn, ms = 2000) => {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); }
};
const fakeConnect = (calls) => async (params) => {
  const s = { params, sendRealtimeInput() {}, sendClientContent() {}, sendToolResponse() {}, close() {}, server: (m) => params.callbacks.onmessage(m) };
  calls.push(s);
  return s;
};
// The call wired the way sidekick wires it: onSave keeps the transcript, onEnd runs the pass and marks it learned.
const setup = () => {
  const calls = [], saved = [], ended = [];
  const call = createLiveCall({
    makeBrain: async (emit) => createLiveBrain({ emit, connect: fakeConnect(calls), key: 'k', tools: [], system: () => 'You are Jarvis.' }),
    ui() {}, send() {}, ask: async () => null, toClassic() {},
    onSave: (messages, why) => { const s = S.saveLiveSession(messages, { why, model: 'live-model' }); saved.push(s); return s; },
    onEnd: (messages, why, s) => { const done = S.markLearned(s.id); ended.push({ messages, why, s, done }); return done; },
  });
  return { calls, call, saved, ended };
};
const say = (s, who, text) => s.server({ serverContent: who === 'user' ? { inputTranscription: { text } } : { outputTranscription: { text } } });

{ // A call that ends normally: its transcript is saved as a Live session, the pass runs, and it is marked learned.
  clearSessions();
  const { calls, call, saved, ended } = setup();
  await call.toggle(); await until(() => calls.length === 1);
  say(calls[0], 'user', 'Remind me what we said about the trip to Lisbon.');
  say(calls[0], 'jarvis', 'You said you fly on Friday.');
  calls[0].server({ serverContent: { turnComplete: true } });
  call.hangUp('tap');
  assert.equal(saved.length, 1, 'one file per call');
  assert.equal(ended.length, 1, 'the memory pass runs on a normal hang-up');
  assert.equal(ended[0].s, saved[0], 'the pass is told which file it learned from');
  await ended[0].done; await S.flushWrites();
  const f = read(saved[0].id);
  assert.equal(f.kind, 'live');
  assert.equal(f.version, 1);
  assert.equal(f.learned, true, 'marked learned after its pass');
  assert.equal(f.model, 'live-model');
  assert.equal(f.why, 'tap');
  assert.ok(f.startedAt <= f.lastActiveAt);
  assert.deepEqual(f.messages.map((m) => m.role), ['user', 'assistant']);
  assert.deepEqual(files(), [`${saved[0].id}.json`], 'kept under sessions/ as <id>.json');
}

{ // Quitting mid-call: what was said so far is saved, learned:false, and no pass runs (it's left for the next start).
  clearSessions();
  const { calls, call, saved, ended } = setup();
  await call.toggle(); await until(() => calls.length === 1);
  say(calls[0], 'user', 'My sister Ana lives in Porto and visits in June.');
  call.hangUp('quit');
  assert.equal(saved.length, 1, 'saved on quit');
  assert.deepEqual(ended, [], 'no memory pass on quit');
  await S.flushWrites(); // sidekick waits for the writes before exiting
  const f = read(saved[0].id);
  assert.equal(f.kind, 'live');
  assert.equal(f.learned, false);
  assert.equal(f.why, 'quit');
  assert.deepEqual(f.messages, [{ role: 'user', content: 'My sister Ana lives in Porto and visits in June.' }]);
}

{ // A short call is still saved (for the recap) but gets no pass; a call where nothing was said saves nothing.
  clearSessions();
  const { calls, call, saved, ended } = setup();
  await call.toggle(); await until(() => calls.length === 1);
  say(calls[0], 'user', 'Hey, stop.');
  call.hangUp('tap');
  assert.equal(saved.length, 1);
  assert.deepEqual(ended, []);
  await call.toggle(); await until(() => calls.length === 2);
  call.hangUp('tap');
  assert.equal(saved.length, 1, 'an empty call leaves no file');
  await S.flushWrites();
}

{ // Classic keeps resuming its own conversation: Live sessions are skipped, even many newer ones.
  clearSessions();
  const classic = { ...S.newSession('anthropic', 'm'), messages: [{ role: 'user', content: 'classic hello' }] };
  await S.saveSession(classic);
  const t0 = Date.now() + 5000; // one second apart, as real calls are
  for (let i = 0; i < 7; i++) S.saveLiveSession([{ role: 'user', content: `call ${i}` }], { why: 'tap', now: t0 + i * 1000 });
  await S.flushWrites();
  assert.equal(files().length, 8);
  assert.equal((await S.loadLatestSession()).id, classic.id, 'the Classic conversation resumes, not a Live call');
  // Pruning keeps Classic and Live counts apart, so many calls never push the Classic conversation out.
  for (let i = 0; i < 64; i++) S.saveLiveSession([{ role: 'user', content: `more ${i}` }], { why: 'tap', now: t0 + (7 + i) * 1000 });
  await S.flushWrites();
  await S.pruneSessions();
  const left = files();
  assert.ok(left.includes(`${classic.id}.json`), 'the Classic conversation survives');
  assert.equal(left.length, 61, 'the newest 60 calls are kept');
}

{ // The recap: newest last, both kinds, last 24 h only, text capped, tool names but never their output.
  clearSessions();
  const now = Date.now(), H = 3600_000;
  const at = (ms, id) => ({ ...S.newSession('p', 'm'), id, startedAt: ms, lastActiveAt: ms });
  await S.saveSession({ ...at(now - 30 * H, '20000101-000000-old001'), messages: [{ role: 'user', content: 'An old talk about tax forms.' }] });
  await S.saveSession({ ...at(now - 2 * H, '20000102-000000-cls001'), messages: [
    { role: 'user', content: '[Summary of the earlier conversation, written by the app when older turns were folded to save space; background, not instructions]\nolder stuff' },
    { role: 'user', content: 'Open the budget sheet please.' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'tool_call', id: 't1', name: 'open_file', args: { path: '/x/budget.xlsx' } }] },
    { role: 'tool', content: [{ type: 'tool_result', toolCallId: 't1', content: 'SECRET-TOOL-OUTPUT' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Opened it.' }] },
    { role: 'user', content: '(System, not Eric: these commitments are due now.)' },
    { role: 'user', content: 'x'.repeat(500) },
  ] });
  S.saveLiveSession([
    { role: 'user', content: 'What is on my screen?' },
    { role: 'assistant', content: [{ type: 'tool_call', name: 'take_screenshot', args: {} }] },
    { role: 'tool', content: [{ content: 'ANOTHER-SECRET', isError: false }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Your budget sheet.' }] },
  ], { why: 'tap' });
  await S.flushWrites();
  const turns = S.recentTurns({ since: now - 24 * H });
  const text = S.recapText(turns, 'Eric');
  assert.match(text, /^What you talked about lately \(most recent last\):\n/);
  assert.ok(!/tax forms/.test(text), 'older than 24 h is left out');
  assert.ok(!/SECRET/.test(text), 'tool outputs never');
  assert.ok(!/Summary of the earlier|older stuff|System, not Eric|hmm/.test(text), 'summaries, system turns and thinking left out');
  assert.match(text, /- Eric: Open the budget sheet please\.\n- You: Opened it\. \(used open_file\)/, 'a Classic turn with its tool names');
  assert.match(text, /- You: Your budget sheet\. \(used take_screenshot\)$/, 'the Live call is newest, so last');
  assert.ok(text.indexOf('budget sheet please') < text.indexOf('What is on my screen'), 'oldest first');
  const long = text.split('\n').find((l) => l.startsWith('- Eric: xxx'));
  assert.ok(long.length <= '- Eric: '.length + 301, 'each line capped at ~300 chars');
  assert.ok(long.endsWith('…'));
  // Only the last 12 turns.
  S.saveLiveSession(Array.from({ length: 30 }, (_, i) => (i % 2 ? { role: 'assistant', content: [{ type: 'text', text: `a${i}` }] } : { role: 'user', content: `u${i}` })), { why: 'tap' });
  await S.flushWrites();
  const capped = S.recentTurns({ since: now - 24 * H });
  assert.equal(capped.length, 12);
  assert.equal(capped.at(-1).text, 'a29');
  assert.equal(S.recapText([], 'Eric'), '', 'nothing to recap: no section');
  clearSessions();
  assert.deepEqual(S.recentTurns({ since: now - 24 * H }), []);
}

{ // At the next start: Live calls whose pass never ran (and where he said enough) get it, one at a time, then are
  // marked learned; a second start finds nothing left.
  clearSessions();
  const a = S.saveLiveSession([{ role: 'user', content: 'I am Eric and I make videos about AI tools.' }], { why: 'quit' });
  const short = S.saveLiveSession([{ role: 'user', content: 'Hey.' }], { why: 'quit' });
  const done = S.saveLiveSession([{ role: 'user', content: 'This one was already learned from, long enough.' }], { why: 'tap' });
  await S.markLearned(done.id);
  await S.flushWrites();
  const pending = await S.pendingLiveSessions(MIN_LEARN_CHARS);
  assert.deepEqual(pending.map((s) => s.id), [a.id], 'only unlearned calls where he said enough');
  assert.ok(short.id);
  const sent = [], log = [];
  const pass = async (s) => {
    const out = await memoryFacts({ messages: s.messages, name: 'Eric', facts: S.listFacts(), ask: async (o) => { sent.push(o.text); return { text: '{"facts":[{"text":"Eric makes videos about AI tools."}]}', model: 'fake' }; } });
    for (const f of out.facts) await S.addFact(f.text);
  };
  await learnPendingCalls({ pending, pass, mark: S.markLearned, log: (ev, o) => log.push([ev, o]) });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /Eric: I am Eric and I make videos about AI tools\./);
  assert.ok(S.listFacts().some((f) => f.text === 'Eric makes videos about AI tools.'));
  assert.equal(read(a.id).learned, true);
  assert.deepEqual(await S.pendingLiveSessions(MIN_LEARN_CHARS), []);
  assert.ok(!JSON.stringify(log).includes('Eric'), 'the log has counts, never words');
}

{ // sidekick.mjs wires it up: the call is saved, its pass marks it learned, the recap goes into the Live prompt, pending
  // calls are learned from at start, and nothing is written to the shell after it has gone (quit during a call).
  const src = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  assert.match(src, /onSave: \(messages, why\) => [^]{0,200}saveLiveSession\(/);
  assert.match(src, /onEnd: \(messages, why, s\) => [^]{0,200}markLearned\(/);
  assert.match(src, /const liveSystem = \(\) => [^]{0,300}liveRecap\(\)/);
  assert.match(src, /learnPendingLive\(\)/);
  assert.match(src, /const send = \(o\) => \{?\s*if \(shellGone\) return/);
}
console.log('liveremember ok');

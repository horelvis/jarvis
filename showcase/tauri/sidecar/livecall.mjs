// A Live call as Jarvis runs it: the glue between the Live brain (livebrain.mjs) and the rest of the app. A tap of the
// talk chord opens or hangs up the call (toggle), the helper's mic frames go in (pcm), her voice goes to the overlay's
// player as speech chunks, cutting in stops it at once, captions become bubbles (yours in the listening bubble, hers
// as a reply in the agent stream, the same one Classic uses), and the tool tags show as in Classic. A failure hangs up
// and shows one card offering Classic. Overlay messages (through ui):
//   {kind:'live', state, hint}  connecting | listening | thinking | closed; hint: the listening bubble's words
//   {kind:'live', heard}        what they're saying, so far
//   {kind:'live', turn:true}    she's answering: the listening bubble makes way for her reply
// The helper hears {type:'live_capture', on} (through send) to start and stop the call's mic.
import { toolLog } from './safety.mjs';

const ERRORS = {
  key: 'Live mode needs a Gemini key. Add one on the Speaking page in Settings, or switch to Classic.',
  credit: 'Gemini has no credit left: top it up in AI Studio (ai.studio/projects), or switch to Grok Voice or Classic with another model.',
  quota: 'Gemini Live is out of quota for now. Switch to Classic to keep talking?',
  network: "I couldn't reach Gemini Live. Check the internet, or switch to Classic.",
  dropped: 'The Live call dropped. Switch to Classic to keep talking?',
  mic: "I can't use the microphone for the Live call. Switch to Classic?",
  mic_permission: "macOS isn't letting me use the microphone for the Live call. Turn on Jarvis in the Privacy settings I just opened, or switch to Classic.",
};
// Another provider (liveproviders.mjs card) names itself and where its key goes instead of Gemini.
const OTHER_ERRORS = {
  key: (p) => `Live mode with ${p.label} needs your ${p.keyFrom === 'xai' ? 'xAI' : p.keyFrom} key. Add it on the Model page in Settings, or switch to Classic.`,
  credit: (p) => `${p.label} has no credit left: top it up with ${p.keyFrom === 'xai' ? 'xAI' : p.keyFrom}, or switch to Classic.`,
  quota: (p) => `${p.label} is out of quota for now. Switch to Classic to keep talking?`,
  network: (p) => `I couldn't reach ${p.label}. Check the internet, or switch to Classic.`,
};
export const liveErrorText = (reason, provider = null) => (provider && provider.keyFrom !== 'gemini' && OTHER_ERRORS[reason]?.(provider)) || ERRORS[reason] || ERRORS.dropped;
export const SWITCH_TO_CLASSIC = 'Switch to Classic';
// ponytail: how long held draw marks wait for her voice before drawing anyway (a walkthrough step waiting for a click
// gets no voice until after it). A guess: needs a calibration pass on a real call, with a real mic and speakers.
export const DRAW_HOLD_MS = 5000;
// Cutting in on her locally (story 10): mic loudness (RMS, fraction of full scale) held `holdMs` while her reply plays
// stops it before Gemini's `interrupted` arrives. Her own voice comes back through the speakers (echo cancellation
// leaves some in): measured on a Mac mini with external speakers and a USB mic, a low level (~0.01) with peaks of
// 0.05-0.065 lasting up to ~250 ms, while his cut-ins measured 0.16-0.23. Level alone can't tell a peak of hers from him
// speaking softly; how long it lasts can. So `echo` follows the peaks of the mic under the bar while she talks
// (falling by `decay` a second) and the bar is `over` times that, never less than `rms`. Above the bar, `loud` speech
// cuts after `holdMs`; anything quieter has to last `slow` times as long. Frames above the bar wait (not sent to
// Gemini) until that's decided: his, they go through as they were; her echo, they go as silence.
export const CUT_IN = { rms: 0.04, holdMs: 150, slow: 3, over: 1.5, loud: 0.16, decay: 0.8 };
// After a hang-up the wake word waits until her voice sent so far has had time to play, plus this long, so her goodbye
// ("Very good, Jarvis signing off") can't open a new call.
export const WAKE_SETTLE_MS = 1000;
// A hung-up call gets a memory pass only when he said at least this many characters in it.
export const MIN_LEARN_CHARS = 20;

// RMS of a base64 16 kHz s16le mono frame, as a fraction of full scale, and its length in ms.
const frameLevel = (data) => {
  const b = Buffer.from(data, 'base64'), n = b.length >> 1;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2) / 32768; sum += v * v; }
  return { rms: n ? Math.sqrt(sum / n) : 0, ms: n / 16 };
};

/**
 * makeBrain(emit): a Live brain for one call (async: the key is looked up first). ask: the app's yes/no card.
 * toClassic: switches the voice mode to Classic. anim(name): a tool's tag, as Classic shows it. hangUpHint: how to hang
 * up, for the listening bubble (a value or a function). newTurn: each of their turns in the call starts a new request,
 * the way Classic starts one per message (per-turn Allows, freshness and the hold after send_agent). onEnd(messages,
 * why): at hang-up, what was said in the call as conversation messages (brain.mjs transcript's shape: his words, hers,
 * the tools and what they returned), for the memory pass Classic runs when a conversation ends; only when he said
 * enough (MIN_LEARN_CHARS), and never when the app quits. onSave(messages, why): at every hang-up where something was
 * said, quitting included, first, to keep the transcript; what it returns is onEnd's third argument (the saved session).
 */
export function createLiveCall({ makeBrain, ui, send, ask, toClassic, anim = () => null, hangUpHint = '', newTurn = () => {}, log = () => {}, inkStarted = () => {}, onSave = () => null, onEnd = () => {}, holdMs = DRAW_HOLD_MS, cutIn: cutInOpt = CUT_IN, provider = () => null, now = Date.now }) {
  // cutIn: CUT_IN, null (the provider decides turns itself), or a function giving either for the provider in use now.
  const cutInNow = () => (typeof cutInOpt === 'function' ? cutInOpt() : cutInOpt);
  let brain = null, call = 0, capturing = false, opening = false;
  let ready = false, pending = []; // ready: the call is up; pending: crops waiting for it
  let turn = null; // her reply on screen: { shown, speech }
  let request; // the request their turn started (newTurn's), for the log
  let speechId = null; // the reply audio playing now
  let playEnd = 0, wakeAfter = 0; // when her voice received so far ends playing; no wake opens a call before wakeAfter
  let cutId = null, loudMs = 0; // cutId: the reply he cut in on (its late audio is dropped); loudMs: how long he's been loud
  let echo = 0; // the peak of her voice on the mic in this call (see CUT_IN)
  let strongMs = 0, waiting = []; // how long he's been `loud`; frames above the bar not yet sent (see CUT_IN)
  const silence = (data) => Buffer.alloc(Buffer.from(data, 'base64').length).toString('base64');
  let barMs = 0, barPeak = 0; // the voice bars: the loudest frame of the last 50 ms of mic, sent while he talks
  // Mic loudness for the bars, as Classic's helper level: 0 at -50 dB (a quiet room) to 1 at -10 dB (speaking up close).
  const barLevel = (rms) => Math.round(Math.max(0, Math.min(1, (20 * Math.log10(Math.max(rms, 1e-6)) + 50) / 40)) * 100) / 100;
  // The bar never goes above `loud`: speech that rises gradually would otherwise be learned as echo frame by frame and
  // lift it out of his reach for the rest of her reply.
  const cutLevel = (cutIn) => Math.min(cutIn?.loud ?? Infinity, Math.max(cutIn?.rms ?? 0, echo * (cutIn?.over ?? 1.5)));
  // draw in the call: its lines are said by her after the tool answers, so its overlay segments are held here (by
  // tool call id) and released when her voice after that answer starts. answered: the answer went out.
  const held = new Map(); // id → { segs: [ui message], answered, timer }
  // The call's words, for the memory pass at hang-up. A caption is the whole turn so far; kept: how much of it is in
  // messages already (a tool call keeps his words up to it, so his turn comes before the tool it led to).
  let messages = [], words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } };
  const keep = (who) => {
    const w = words[who], t = w.text.slice(w.kept).trim();
    w.kept = w.text.length;
    if (t) messages.push(who === 'user' ? { role: 'user', content: t } : { role: 'assistant', content: [{ type: 'text', text: t }] });
  };
  const keepAll = () => { keep('user'); keep('jarvis'); };
  const turnDone = (who) => { keep(who); words[who] = { text: '', kept: 0 }; };
  const release = (id, voiced) => {
    const h = held.get(id);
    if (!h) return;
    held.delete(id); clearTimeout(h.timer);
    for (const m of h.segs) ui(voiced ? m : { ...m, e: { ...m.e, beats: m.e.beats.map((b) => ({ ...b, voiced: false })) } });
  };
  const flushDraws = () => { for (const id of [...held.keys()]) release(id, false); };
  const holdTimer = (id) => { const h = held.get(id); clearTimeout(h.timer); h.timer = setTimeout(() => release(id, false), holdMs); };

  const capture = (on) => { if (capturing !== on) { capturing = on; send({ type: 'live_capture', on }); } };
  const startTurn = () => {
    if (turn) return;
    turn = { shown: '', speech: speechId };
    ui({ kind: 'live', turn: true });
    ui({ kind: 'agent', e: { type: 'start' } });
  };
  const endTurn = () => {
    if (!turn) return;
    ui({ kind: 'agent', e: { type: 'done', speech: turn.speech ?? undefined } });
    turn = null;
  };
  const closed = () => {
    flushDraws();
    ready = false; pending = [];
    capture(false);
    ui({ kind: 'speech', stop: true });
    endTurn();
    speechId = null;
    ui({ kind: 'live', state: 'closed' });
  };

  function onEvent(me, e) {
    if (me !== call) return; // a call already hung up
    switch (e.type) {
      case 'turn':
        stats.turns++;
        request = newTurn();
        return;
      case 'state':
        if (e.state === 'closed') return; // closed() runs once, from hangUp or the error
        if (e.state !== 'connecting') { ready = true; for (const [d, m] of pending.splice(0)) brain?.pushImage(d, m); }
        if (e.state === 'listening') { capture(true); flushDraws(); if (turn && !speechId) endTurn(); }
        if (e.state !== 'speaking') ui({ kind: 'live', state: e.state, hint: e.state === 'listening' ? `Live · Listening… ${typeof hangUpHint === 'function' ? hangUpHint() : hangUpHint}`.trim() : undefined });
        return;
      case 'audio':
        stats.voice++;
        if (e.id === cutId) return;
        for (const [id, h] of [...held]) if (h.answered) release(id, true);
        speechId = e.id;
        playEnd = Math.max(playEnd, now()) + (Buffer.byteLength(e.pcm ?? '', 'base64') / 2 / (e.rate || 24000)) * 1000;
        if (turn) turn.speech ??= e.id;
        ui({ kind: 'speech', id: e.id, rate: e.rate, pcm: e.pcm });
        return;
      case 'audioEnd':
        flushDraws();
        ui({ kind: 'speech', id: e.id, end: true });
        if (speechId === e.id) speechId = null;
        return;
      case 'interrupted':
        // Gemini cut her (its own voice detection), not his cut-in here: logged to tell the two apart.
        if (speechId) log('live_cut', { by: 'server', echo: +echo.toFixed(4) });
        turnDone('jarvis'); // her half-said reply
        flushDraws();
        ui({ kind: 'speech', stop: true });
        speechId = null;
        endTurn();
        return;
      case 'caption':
        words[e.who === 'user' ? 'user' : 'jarvis'].text = e.text;
        if (e.done) turnDone(e.who === 'user' ? 'user' : 'jarvis');
        if (e.who === 'user') stats.heard = Math.max(stats.heard, e.text.length);
        if (e.who === 'user') { if (!e.done) ui({ kind: 'live', heard: e.text }); return; }
        startTurn();
        if (e.text.length > turn.shown.length && e.text.startsWith(turn.shown)) {
          ui({ kind: 'agent', e: { type: 'text', text: e.text.slice(turn.shown.length) } });
          turn.shown = e.text;
        }
        if (e.done) endTurn();
        return;
      case 'tool':
        log('tool', toolLog({ turn: request, id: e.id, name: e.name, args: e.args }));
        keepAll();
        messages.push({ role: 'assistant', content: [{ type: 'tool_call', name: e.name, args: e.args }] });
        startTurn();
        ui({ kind: 'agent', e: { type: 'tool', id: e.id, anim: anim(e.name) } });
        return;
      case 'toolEnd':
        messages.push({ role: 'tool', content: [{ content: String(e.output ?? ''), isError: !e.ok }] });
        // Cancelled or failed: what it held never draws (a cancelled drawing is taken off the overlay).
        if (held.has(e.id)) { if (e.ok) { held.get(e.id).answered = true; holdTimer(e.id); } else { clearTimeout(held.get(e.id).timer); held.delete(e.id); } }
        ui({ kind: 'agent', e: { type: 'tool_end', id: e.id, isError: !e.ok } });
        return;
      case 'error':
        fail(e.reason, e.message);
    }
  }

  // A call still being made: dropped before it opens (whatever it makes is stopped), and its crops with it.
  const dropOpening = () => { opening = false; call++; pending = []; ui({ kind: 'live', state: 'closed' }); };

  // What each call heard, for the log (no words, only counts and levels): mic seconds and level, Gemini's turns,
  // how many characters it transcribed from him, and how many chunks of her voice came back.
  const newStats = () => ({ ms: 0, sq: 0, peak: 0, turns: 0, heard: 0, voice: 0 });
  let stats = newStats();
  const callStats = () => ({ micSecs: +(stats.ms / 1000).toFixed(1), micRms: +(stats.ms ? Math.sqrt(stats.sq / stats.ms) : 0).toFixed(4),
    micPeak: +stats.peak.toFixed(4), turns: stats.turns, heardChars: stats.heard, voiceChunks: stats.voice });

  function hangUp(why = 'tap') {
    if (opening) { dropOpening(); return true; }
    if (!brain) return false;
    const b = brain;
    brain = null; call++;
    b.stop();
    wakeAfter = Math.max(now(), playEnd) + WAKE_SETTLE_MS;
    closed();
    log('live_end', { why, ...callStats() });
    keepAll();
    const said = messages; messages = [];
    // Kept first (on quit too, synchronously enough to land before exit), so the next call and the next start have it.
    let saved = null;
    if (said.length) try { saved = onSave(said, why); } catch (err) { console.error('[live] save', err?.message); }
    // Quitting cuts a pass off at exit (maybe after forgetting a fact, before adding its replacement): the next start
    // runs it from the saved call. A call where he said under ~20 characters ("Hey", "Stop") has nothing to learn.
    const heard = said.filter((m) => m.role === 'user').reduce((n, m) => n + m.content.length, 0);
    if (why !== 'quit' && heard >= MIN_LEARN_CHARS) {
      try { Promise.resolve(onEnd(said, why, saved)).catch((err) => console.error('[live] memory pass', err?.message)); } catch (err) { console.error('[live] memory pass', err?.message); }
    }
    return true;
  }

  async function fail(reason, message) {
    if (brain) { hangUp(reason); log('live_error', { reason, message: String(message ?? '').slice(0, 200) }); }
    const yes = await ask({ placeholder: liveErrorText(reason, provider()), choices: [SWITCH_TO_CLASSIC, 'Not now'] });
    if (yes) toClassic();
  }

  return {
    get open() { return !!brain || opening; },
    /** Whether a wake word may open a call now: none is open, and her last voice has had time to play out. */
    wakeOk() { return !brain && !opening && now() >= wakeAfter; },
    /** Opens the call, or hangs up the open one. */
    async toggle() {
      if (brain) return hangUp('tap');
      if (opening) return hangUp('tap');
      const me = ++call;
      opening = true;
      ui({ kind: 'live', state: 'connecting', hint: 'Live · Connecting…' });
      let b;
      try { b = await makeBrain((e) => onEvent(me, e)); } catch (err) {
        if (me !== call) return;
        dropOpening();
        return fail('network', err?.message);
      }
      if (me !== call) return b.stop(); // hung up (a mode switch, sleep) while it was being made
      opening = false;
      brain = b;
      stats = newStats();
      messages = []; words = { user: { text: '', kept: 0 }, jarvis: { text: '', kept: 0 } };
      log('live_start', {});
      await b.start();
    },
    hangUp,
    /** A problem outside the call itself (the helper's mic): hang up and show the card. */
    fail,
    pcm(data) {
      if (!brain) return;
      const { rms, ms } = frameLevel(data);
      const cutIn = cutInNow();
      stats.ms += ms; stats.sq += rms * rms * ms; stats.peak = Math.max(stats.peak, rms);
      // A provider that decides turns with its own server voice detection (its card's localCutIn is false): no cut-in
      // and no gating here, the mic goes as it is and its `interrupted` stops her. The bars move while she's quiet.
      if (!cutIn && speechId) { brain.pushAudio(data); return; }
      if (!speechId) {
        // Her reply ended while frames waited: they may be his first words, so they go through.
        for (const f of waiting.splice(0)) brain.pushAudio(f);
        loudMs = 0; strongMs = 0; brain.pushAudio(data);
        barPeak = Math.max(barPeak, rms); barMs += ms;
        if (barMs >= 50) { ui({ kind: 'live', level: barLevel(barPeak) }); barMs = 0; barPeak = 0; }
        return;
      }
      barMs = 0; barPeak = 0; // her voice moves the bars while she talks
      const level = cutLevel(cutIn);
      if (rms < level) {
        // Her echo, not him: learn its peak, and send Gemini silence (the frames that waited too) so its own voice
        // detection doesn't cut her either.
        echo = Math.min((cutIn.loud ?? Infinity) / (cutIn.over ?? 1.5), Math.max(rms, echo * Math.pow(cutIn.decay ?? 0.8, ms / 1000)));
        for (const f of waiting.splice(0)) brain.pushAudio(silence(f));
        loudMs = 0; strongMs = 0;
        brain.pushAudio(silence(data));
        return;
      }
      loudMs += ms; strongMs = rms >= (cutIn.loud ?? Infinity) ? strongMs + ms : 0;
      if (strongMs < cutIn.holdMs && loudMs < cutIn.holdMs * (cutIn.slow ?? 1)) { waiting.push(data); return; }
      // He's talking: what waited, then this, as they were.
      for (const f of waiting.splice(0)) brain.pushAudio(f);
      brain.pushAudio(data);
      // He's talking over her: stop her now; Gemini's `interrupted` follows and ends the turn.
      log('live_cut', { by: 'local', rms: +rms.toFixed(4), echo: +echo.toFixed(4), level: +level.toFixed(4) });
      loudMs = 0; strongMs = 0; cutId = speechId; speechId = null;
      ui({ kind: 'speech', stop: true });
    },
    pushImage(data, mimeType) { brain?.pushImage(data, mimeType); },
    /** A crop for the call: straight in when it is up, held until it is listening while it connects, and it opens a call when there is none. */
    async look(data, mimeType) {
      pending.push([data, mimeType]);
      if (!brain && !opening) await this.toggle();
      if (brain && ready) for (const [d, m] of pending.splice(0)) brain.pushImage(d, m);
    },
    /** draw's speak() while the call is open: the line is said by her after the tool answers ('later'). */
    say: () => (brain ? 'later' : false),
    /**
     * draw's overlay messages while the call is open: a segment is held until her voice for it (true: held). The tool
     * is told it started, so it answers and she can say the lines.
     */
    holdDraw(m) {
      if (!brain || m?.kind !== 'agent' || m.e?.type !== 'draw') return false;
      const { id, seg } = m.e;
      if (!held.has(id)) held.set(id, { segs: [], answered: false, timer: null });
      held.get(id).segs.push(m);
      holdTimer(id);
      setImmediate(() => inkStarted(id, seg)); // after draw starts waiting for it
      return true;
    },
    /** Busy: a call is open and something is going on in it (she's talking or thinking, or a tool runs). */
    busy: () => !!brain && !brain.quiet(),
    /** A background agent's news for the open call; false when there's no call to take it. */
    news(text) { if (!brain) return false; brain.news(text); return true; },
  };
}

/**
 * At start: the memory pass for Live calls the app quit during (pendingLiveSessions), one at a time, each marked learned
 * once its pass ran. pass(session) is sidekick's memoryPass (its queue keeps it from overlapping any other pass).
 */
export async function learnPendingCalls({ pending, pass, mark, log = () => {} }) {
  let done = 0;
  for (const s of pending) {
    try { await pass(s); await mark(s.id); done++; } catch (err) { console.error('[live] pending pass', err?.message); }
  }
  log('live_pending', { found: pending.length, learned: done });
  return done;
}

/**
 * Holding the highlight keys (⌃⌘) in Live (the voice helper's live_open): open the call right away, so she listens
 * while the circle is drawn. quiet runs first, to stop a Classic reply. An open call is left as it is (a hold never
 * hangs up). True: a call was opened.
 */
export async function openForHighlight(call, { quiet = () => {} } = {}) {
  if (call.open) { heldOpen.delete(call); return false; }
  heldOpen.add(call);
  quiet();
  await call.toggle();
  return true;
}

// The calls the latest highlight hold opened (openForHighlight), so a shortcut caught later hangs up only those.
const heldOpen = new WeakSet();

/**
 * The highlight hold was a shortcut after all (a slow ⌃⌘Q, a ⌃⌘-click; the voice helper's live_cancel): hang up the
 * call that hold opened, even while it's still connecting. A call that was already open is left alone. True: hung up.
 */
export function cancelHighlightOpen(call) {
  if (!heldOpen.has(call)) return false;
  heldOpen.delete(call);
  return call.hangUp('shortcut');
}

/**
 * A circle drawn with the highlight keys in a call (the voice helper's live_look): the circled shot goes in as a look, the
 * same as ⌃⌥A's crop, so it opens a call when there is none. prepare/read/remove: the file steps (sidekick passes
 * fitImage and node:fs); the file is the helper's temp shot and is removed either way. quiet: run before a call opens,
 * to stop a Classic reply still streaming or speaking. False: no area to look at.
 */
export async function lookAtArea(call, area, { prepare = async () => {}, read, remove = () => {}, quiet = () => {} }) {
  const file = area?.file;
  if (typeof file !== 'string' || !file) return false;
  try {
    if (!call.open) quiet(); // opening a call: stop a Classic reply first, the same as a tap of the talk chord
    await prepare(file);
    await call.look(await read(file), 'image/png');
    return true;
  } finally { remove(file); }
}

// A live voice call from the phone: speech to speech with a Live voice provider (today Grok Voice, by its card in
// the sidecar's livecards.mjs), over the same adapter the desktop uses (realtime.mjs). The adapter speaks the
// provider's protocol here in the page; the native plugin (LiveCall.swift) carries it: the socket, opened with the
// key from the Keychain, the microphone straight into it, and her voice out of the speaker. The provider decides
// when you've finished and when you cut in.
//   on(e): {t:'state', state}   connecting | listening | thinking | speaking | idle (the call is over)
//          {t:'caption', who, text, done}   who: you | jarvis; text is the whole turn so far
//          {t:'error', message}   why the call ended, in words for the screen
//          {t:'level', v}         how loud her voice is right now, 0 to 1
//          {t:'note', text}       something the provider complained about without ending the call
import { createRealtimeLive } from '../tauri/sidecar/realtime.mjs';

// The key never reaches the page: this stands in for it, and Rust signs the socket.
const KEY = 'keychain';
const WHY = {
  key: (card) => `${card.label} refused the key. Scan the setup code on your computer again.`,
  credit: (card) => `Your ${card.label} account is out of credit.`,
  quota: (card) => `${card.label} is over its limit for now. Try again in a moment.`,
  network: (card) => `Couldn't reach ${card.label}. Check the connection and try again.`,
  dropped: () => 'The call dropped. Tap Talk to call again.',
};

/** A WebSocket-shaped object over the plugin: what the adapter expects from connect(). feed() takes the plugin's
 *  {t:'live'} messages; ones that come before the adapter has set its handlers wait for them. */
export function nativeSocket(voice) {
  const waiting = [];
  const handlers = {};
  const deliver = () => {
    while (waiting.length && handlers[waiting[0][0]]) { const [name, arg] = waiting.shift(); handlers[name](arg); }
  };
  const socket = {
    send(text) { voice('live_send', { text }).catch(() => {}); },
    close() { voice('live_close').catch(() => {}); },
    feed(m) {
      if (m.e === 'open') waiting.push(['onopen']);
      else if (m.e === 'message') waiting.push(['onmessage', { data: m.data }]);
      else if (m.e === 'close') waiting.push(['onclose', { code: m.code, reason: m.reason }]);
      deliver();
    },
  };
  for (const name of ['onopen', 'onmessage', 'onerror', 'onclose']) {
    Object.defineProperty(socket, name, { get: () => handlers[name], set(f) { handlers[name] = f; deliver(); } });
  }
  return socket;
}

/**
 * voice(cmd, args): the plugin. card: the provider's card. instructions: what she is told about the call.
 * language: an optional BCP-47 tag for the transcription of what you say. tools: more for her to call besides the
 * card's own (the protocol's function declarations; a value or a function, read when the call is placed), and
 * onTool({ name, args }): what answers them, with text or { error } (it may take its time). Returns { start, stop, note, feed, on }:
 * feed(m) takes the plugin's {t:'live'} messages, note(text) hands her a typed line, `on` is whether a call is up.
 */
export function liveCall({ voice, card, instructions, language = null, tools = null, onTool = null, on }) {
  let socket = null, live = null, mic = false, playing = false, state = 'idle';
  let working = 0; // tools of hers being answered
  let queue = Promise.resolve(), cuts = 0; // her voice's pieces, in order; a cut-in or the end of the call drops the rest
  const show = (next) => { if (state !== next) { state = next; on({ t: 'state', state: next }); } };
  // The adapter is listening again as soon as the provider has sent the whole reply; the phone may still be saying it.
  // While something she asked for is being fetched, she is thinking, whatever the adapter says.
  const settle = () => show(!live || live.state === 'closed' ? 'idle' : live.state !== 'listening' ? live.state : playing ? 'speaking' : working ? 'thinking' : 'listening');
  function over() {
    const had = live;
    cuts++;
    live = null; socket = null; mic = false; playing = false; working = 0;
    had?.stop();
    voice('live_close').catch(() => {});
    show('idle');
  }
  function onLive(e) {
    if (!live) return;
    if (e.type === 'state') {
      // The session is set up: the microphone goes into the socket from now on, a piece at a time, and the speaker
      // is made ready for her voice's rate, so her first word doesn't wait for it.
      if (e.state === 'listening' && !mic) {
        mic = true;
        voice('live_mic', { rate: card.inRate, play: card.outRate, before: '{"type":"input_audio_buffer.append","audio":"', after: '"}' })
          .catch((err) => { on({ t: 'error', message: String(err?.message ?? err) }); over(); });
      }
      if (e.state !== 'closed') settle();
    } else if (e.type === 'audio') {
      playing = true;
      settle();
      // One after another: each piece is its own call into the phone, and calls sent together may land in any
      // order, which is heard as her voice stepping on itself. Pieces from before a cut-in are never sent.
      const mine = cuts;
      queue = queue.then(() => (mine === cuts ? voice('live_play', { pcm: e.pcm, rate: e.rate }) : null)).catch(() => {});
    } else if (e.type === 'interrupted') {
      playing = false;
      cuts++;
      queue = queue.then(() => voice('live_flush')).catch(() => {}); // after the piece on its way, so it's dropped too
      settle();
    } else if (e.type === 'caption') on({ t: 'caption', who: e.who === 'user' ? 'you' : 'jarvis', text: e.text, done: e.done });
    else if (e.type === 'toolCall') {
      // Each is answered, however long it takes, and the answers go back together for her to speak from. A call
      // that ended meanwhile gets nothing.
      const mine = live;
      working++;
      settle();
      const answer = (c) => Promise.resolve().then(() => (onTool ? onTool({ name: c.name, args: c.args ?? {} }) : { error: 'No such tool here.' }))
        .then((r) => (typeof r === 'string' ? { output: r } : r ?? { output: '' }), (err) => ({ error: String(err?.message ?? err) }));
      Promise.all(e.calls.map(async (c) => ({ id: c.id, name: c.name, response: await answer(c) }))).then((responses) => {
        if (live !== mine) return;
        working--;
        mine.respond(responses);
        settle();
      });
    } else if (e.type === 'error') {
      on({ t: 'error', message: (WHY[e.reason] ?? WHY.dropped)(card) });
      over();
    }
  }
  return {
    get on() { return !!live; },
    async start() {
      if (live) return;
      const mine = live = createRealtimeLive({
        emit: onLive, key: KEY, card, systemInstruction: instructions,
        log: (text) => on({ t: 'note', text }), // what the provider complains about, for History
        // What the provider can look up by itself (the web, X), and what the page answers for her.
        tools: () => { const all = [...(card.search ?? []), ...((typeof tools === 'function' ? tools() : tools) ?? [])]; return all.length ? all : null; },
        silenceMs: 900, // a breath or a thought mid-sentence isn't the end of your turn
        reasoning: 'none', // a phone call is small talk and quick questions: answering at once matters more than thinking first ...(language ? { languageHint: language } : {}),
        connect: async (url) => {
          const s = nativeSocket(voice);
          socket = s; // before the call is placed: its first messages may come at once
          await voice('live_open', { url });
          // Something to hear until she can hear you (the phone stops it then). Asked for after the call is placed:
          // placing a call first clears whatever audio the last one left, and would take the tone with it.
          voice('live_ring').catch(() => {});
          return s;
        },
      });
      // Said only now that the call exists: whoever hears it asks at once whether a call is on (the screen changes
      // with that answer).
      show('connecting');
      await mine.start();
    },
    stop() { if (live) over(); },
    note(text) { live?.pushNote(text); },
    feed(m) {
      if (m.e === 'level') return void (live && on({ t: 'level', v: m.v }));
      if (m.e === 'played') { playing = false; if (live) settle(); } else socket?.feed(m);
    },
  };
}

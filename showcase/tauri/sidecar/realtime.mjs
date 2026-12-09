// One Live call over the OpenAI Realtime protocol (today Grok Voice, per its card in liveproviders.mjs), speaking the
// same contract as live.mjs (its header lists the events), so livebrain.mjs and livecall.mjs don't know which one runs.
// One WebSocket to the card's endpoint with the user's key: mic audio goes in as PCM at the card's input rate, her
// voice comes back as PCM at its output rate, and the server's own voice detection (server_vad) decides when you've
// stopped and when you cut in. The socket is injected (connect(url, {headers}) returns a WebSocket-like object with
// send, close and onopen/onmessage/onerror/onclose), so tests drive a fake one; by default it's the `ws` package,
// because Node's own WebSocket can't send an Authorization header.
//
// How the server's events map onto the contract:
//   session.updated                          → listening (mic audio is only sent from then on)
//   response.created                         → thinking
//   response.output_audio.delta (+ legacy response.audio.delta)  → audio {id, rate, pcm}, speaking
//   response.output_audio.done (or response.done)                → audioEnd
//   conversation.item.input_audio_transcription.updated/completed → turn, caption user (cumulative / done)
//   response.output_audio_transcript.delta/done                  → caption jarvis
//   input_audio_buffer.speech_started while she has spoken       → interrupted (the rest of that reply is dropped)
//   response.function_call_arguments.done    → collected; toolCall with all of one reply's calls at its response.done
//   response.done with status cancelled      → toolCancel for that reply's calls instead
//   error event                              → logged only (the call goes on); a close is what ends a call
// Not done yet: resuming a dropped call (the protocol's conversation_id, kept 30 minutes); a drop ends the call.
// Nothing from Node here but the default socket (loaded only when used): the phone's page bundles this file
// and brings its own.
import { reasonFor, val } from './livecore.mjs';

// The real socket, loaded only when a call is made.
export const wsConnect = async (url, { headers }) => {
  const { default: WebSocket } = await import('ws');
  return new WebSocket(url, { headers });
};

const b64 = (x) => (typeof x === 'string' ? x : Buffer.from(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length).toString('base64'));
// A failure's reason: the key or quota by its words or HTTP status, else the network.
const failReason = (text) => reasonFor(text) ?? (/\b429\b/.test(String(text ?? '')) ? 'quota' : null);
const parseArgs = (s) => {
  if (s && typeof s === 'object') return s;
  try { return s ? JSON.parse(s) : {}; } catch { return {}; }
};

/**
 * card: the provider card (url, defaultModel, defaultVoice, inRate, outRate, label). key, systemInstruction and tools
 * may be values or functions (read on connect). tools come already in the protocol's flat shape (declarationsFor).
 * languageHint: an optional BCP-47 tag for the transcription of what they say. reasoning: 'none' turns off the
 * model's thinking before it answers (docs.x.ai speech-to-speech: on, 'high', unless said), for a quicker reply; left
 * out, the provider's own default stands. silenceMs: how long a pause ends their turn (the OpenAI Realtime field
 * silence_duration_ms; xAI's reference doesn't list it, so it may be ignored); left out, the provider decides. log: optional, for the server's
 * non-fatal error events.
 */
export function createRealtimeLive({ emit, key, card, model = card.defaultModel, voice = card.defaultVoice, systemInstruction = '', tools, languageHint, reasoning = null, silenceMs = null, connect = wsConnect, log = () => {} }) {
  let socket = null, gen = 0, stopped = true, configured = false;
  let turn = 0, heard = '', said = '', saidDone = false;
  let resp = null, audioOut = false, audioEnded = false, spoke = false;
  let calls = []; // the current reply's tool calls, sent together when it's done
  const cut = new Set(); // replies they cut in on: whatever still arrives from them is dropped
  let userTurn = true; // the next words heard start a new turn of theirs
  const live = { state: 'closed' };
  const setState = (s) => { if (live.state !== s) { live.state = s; emit({ type: 'state', state: s }); } };
  const hangUp = () => {
    stopped = true; gen++; configured = false;
    try { socket?.close(); } catch {}
    socket = null;
  };
  const fail = (reason, message) => {
    hangUp();
    emit({ type: 'error', reason, message: String(message || reason) });
    setState('closed');
  };
  const send = (m) => { if (socket && !stopped && configured) socket.send(JSON.stringify(m)); };
  const endAudio = () => {
    if (audioOut && !audioEnded) { audioEnded = true; emit({ type: 'audioEnd', id: `live-${turn}` }); }
  };
  // A new reply starts: its own audio id, caption and calls.
  const newReply = (id) => {
    if (resp !== null && resp !== id) turn++;
    resp = id; audioOut = audioEnded = false; said = ''; saidDone = false; calls = [];
  };
  const dropped = (e) => cut.has(e.response_id ?? resp);

  const config = () => {
    const transcription = { model: card.transcribeModel ?? 'grok-transcribe', ...(languageHint ? { language_hint: languageHint } : {}) };
    const t = val(tools);
    return {
      type: 'session.update',
      session: {
        instructions: val(systemInstruction) ?? '',
        voice,
        ...(reasoning ? { reasoning: { effort: reasoning } } : {}),
        turn_detection: { type: 'server_vad', ...(silenceMs ? { silence_duration_ms: silenceMs } : {}) },
        audio: {
          input: { format: { type: 'audio/pcm', rate: card.inRate }, transcription },
          output: { format: { type: 'audio/pcm', rate: card.outRate } },
        },
        ...(t ? { tools: t } : {}),
      },
    };
  };

  function userWords(text, done) {
    if (!text) return;
    if (userTurn) { userTurn = false; emit({ type: 'turn' }); }
    heard = text;
    emit({ type: 'caption', who: 'user', text, done });
    if (done) heard = '';
  }

  function onEvent(e) {
    switch (e.type) {
      case 'session.updated':
        configured = true;
        setState('listening');
        return;
      case 'response.created':
        newReply(e.response?.id ?? null);
        if (live.state === 'listening') setState('thinking');
        return;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (dropped(e) || !e.delta) return;
        audioOut = spoke = true;
        setState('speaking');
        emit({ type: 'audio', id: `live-${turn}`, rate: card.outRate, pcm: e.delta });
        return;
      case 'response.output_audio.done':
      case 'response.audio.done':
        if (!dropped(e)) endAudio();
        return;
      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta':
        if (dropped(e) || !e.delta) return;
        if (live.state === 'listening') setState('thinking');
        said += e.delta;
        emit({ type: 'caption', who: 'jarvis', text: said, done: false });
        return;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (dropped(e)) return;
        said = e.transcript ?? said;
        if (said) { saidDone = true; emit({ type: 'caption', who: 'jarvis', text: said, done: true }); }
        return;
      case 'conversation.item.input_audio_transcription.updated':
        return userWords(e.transcript, false);
      case 'conversation.item.input_audio_transcription.delta':
        return userWords(heard + (e.delta ?? ''), false);
      case 'conversation.item.input_audio_transcription.completed':
        return userWords(e.transcript ?? heard, true);
      case 'input_audio_buffer.speech_started':
        // They started talking: if she has spoken since they last did, stop her (playback may still be going even
        // when the server has sent all of it). The server cancels its own reply; anything late from it is dropped.
        if (!spoke) return;
        spoke = false;
        if (resp !== null) cut.add(resp);
        emit({ type: 'interrupted' });
        turn++; resp = null; audioOut = audioEnded = false; said = ''; calls = []; userTurn = true; // its calls never went out
        setState('listening');
        return;
      case 'response.function_call_arguments.done':
        if (dropped(e)) return;
        calls.push({ id: e.call_id, name: e.name, args: parseArgs(e.arguments) });
        if (live.state === 'listening') setState('thinking');
        return;
      case 'response.done': {
        const id = e.response?.id ?? resp;
        if (cut.has(id)) { cut.delete(id); return; }
        endAudio();
        if (said && !saidDone) emit({ type: 'caption', who: 'jarvis', text: said, done: true });
        const mine = calls; calls = [];
        if (mine.length) {
          if (e.response?.status === 'cancelled') emit({ type: 'toolCancel', ids: mine.map((c) => c.id) });
          else emit({ type: 'toolCall', calls: mine });
        }
        said = ''; saidDone = false; userTurn = true;
        setState('listening');
        return;
      }
      case 'error':
        log(`realtime error: ${e.error?.message ?? JSON.stringify(e.error ?? e)}`);
        return;
    }
  }

  async function open() {
    const g = ++gen;
    let opened = false, lastError = '';
    setState('connecting');
    const k = val(key);
    if (!k) return fail('key', `No ${card.label} key: add one on the keys card`);
    let s;
    try {
      s = await connect(`${card.url}?model=${encodeURIComponent(model)}`, { headers: { Authorization: `Bearer ${k}` } });
    } catch (err) {
      if (g === gen && !stopped) fail(failReason(err?.message) ?? 'network', err?.message);
      return;
    }
    if (g !== gen || stopped) { try { s.close(); } catch {} return; }
    socket = s;
    s.onopen = () => {
      if (g !== gen || stopped) return;
      opened = true;
      s.send(JSON.stringify(config()));
    };
    s.onmessage = (m) => {
      if (g !== gen || stopped) return;
      let e;
      try { e = JSON.parse(String(m?.data ?? '')); } catch { return; }
      onEvent(e);
    };
    s.onerror = (err) => { lastError = err?.message ?? err?.error?.message ?? ''; }; // a close always follows
    s.onclose = (c) => {
      if (g !== gen || stopped) return;
      const why = failReason(c?.reason) ?? failReason(lastError);
      if (why) return fail(why, c?.reason || lastError);
      if (!opened) return fail('network', lastError || `Couldn't reach ${card.label} (code ${c?.code ?? '?'})`);
      fail('dropped', c?.reason || lastError || `The Live call closed (code ${c?.code ?? '?'})`);
    };
  }

  return Object.assign(live, {
    async start() {
      if (!stopped) return;
      stopped = false; configured = false; userTurn = true; spoke = false; resp = null; calls = []; cut.clear();
      await open();
    },
    stop() {
      if (stopped) return;
      hangUp();
      setState('closed');
    },
    /** Mic audio: PCM16 mono at the card's input rate, as bytes or base64. Dropped until the session is configured. */
    pushAudio(pcm) { send({ type: 'input_audio_buffer.append', audio: b64(pcm) }); },
    /** This protocol takes no pictures: nothing is sent (livebrain tells her instead). */
    pushImage() {},
    /** A line of text for her to take in and answer (e.g. a background agent's news). */
    pushNote(text) {
      send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: String(text) }] } });
      send({ type: 'response.create' });
    },
    /** Tool results: [{id, name, response: {output} | {error}}] with the ids from toolCall, then one reply for all. */
    respond(functionResponses) {
      for (const { id, response = {} } of functionResponses) {
        const output = typeof response.output === 'string' ? response.output
          : JSON.stringify(response.error !== undefined ? { error: response.error } : response);
        send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output } });
      }
      if (functionResponses.length) send({ type: 'response.create' });
    },
  });
}

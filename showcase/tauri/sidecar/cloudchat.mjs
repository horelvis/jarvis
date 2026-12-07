// A conversation with the user's cloud agent (Claude Managed Agents): one session, and a turn for each thing the user
// says. It is what the phone's page talks through, so like cloudcore.mjs it must run in a webview: nothing from Node.
// It follows a session the way cloudRun (managedagents.mjs) does, without the agent folder and its file downloads.
//
// cloudChat(opts) → { say(text), answer(id, yes), stop(), close(), session }
//   opts: settings (what cloudSettings returns), client (an Anthropic SDK client; made from settings.apiKey and
//     clientOptions when left out), session (an id to carry on in; none: created on the first say), title, on(event),
//     system (what the agent should know about this conversation, say that it is spoken: sent as a system.message
//     with the first message of a session made here), log, retryMs (the waits between tries, for tests).
//   on: { t: 'session', id } (new: keep it), { t: 'state', state: 'connecting' | 'thinking' | 'idle' },
//       { t: 'delta', id, text } (a piece of what the agent is saying, while it is written: a preview, best effort),
//       { t: 'text', id, text } (each thing the agent said in this turn, whole: the one that stands), { t: 'tool', name },
//       { t: 'ask', id, question } (a tool call that waits for answer(id, yes)), { t: 'ask_cancel', id }
import { RETRY_MS, TOOL_NAMES, askQuestion, endError, makeClient, sessionParams, sessionState, short, textOf } from './cloudcore.mjs';

const KEY_REFUSED = 'The Anthropic API key was refused (check it in Settings)';

export function cloudChat(opts) {
  const { settings, title = '', on = () => {}, log = () => {}, retryMs = RETRY_MS } = opts;
  let client = opts.client, sid = opts.session ?? null, closed = false, state = null;
  // read: the session's earlier events are in (a session made here has none; one given is read before the first
  // message goes, so its old turns are never taken for the new one).
  let read = !sid, replaying = false, turn = null;
  // previews: the stream is asked for event deltas until the API refuses them. system: still to be told (a session
  // carried on from before was told when it began).
  let previews = true, system = sid ? null : (opts.system || null);
  const seen = new Set(), history = [], asked = new Set();
  const emit = (m) => { if (!closed) on(m); };
  const setState = (s) => { if (s !== state) { state = s; emit({ t: 'state', state: s }); } };
  const send = (events) => client.beta.sessions.events.send(sid, { events });
  const ask = (e) => { if (asked.has(e.id)) return; asked.add(e.id); emit({ t: 'ask', id: e.id, question: askQuestion(e) }); };

  // The turn is over: let go of its stream and any wait, and give say() its answer (once).
  function end(t, result) {
    if (t.over) return;
    t.over = true; turn = null;
    try { t.stream?.controller?.abort(); } catch {}
    t.wake?.();
    setState('idle');
    t.resolve(result);
  }

  // A paused tool call becomes a yes/no; a custom tool Jarvis can't run is answered so the session moves on.
  // While the history is read back (replaying), only the asks still open count, and they're asked once it's read.
  function handle(t, e) {
    history.push(e);
    if (e.type === 'user.message') { if (t.echo && textOf(e.content) === t.echo) t.echo = null; }
    else if (e.type === 'user.tool_confirmation') { if (asked.delete(e.tool_use_id) && !replaying) emit({ t: 'ask_cancel', id: e.tool_use_id }); }
    else if (e.type === 'agent.message') { const text = textOf(e.content); if (text && !t.echo && !t.interrupted) emit({ t: 'text', id: e.id, text }); } // only what follows this turn's own message, and nothing once it's stopped
    else if (e.type === 'agent.tool_use' || e.type === 'agent.mcp_tool_use') {
      emit({ t: 'tool', name: TOOL_NAMES[e.name] ?? (e.type === 'agent.mcp_tool_use' ? 'run_command' : e.name) });
      if (e.evaluated_permission === 'ask' && !replaying) ask(e);
    } else if (e.type === 'agent.custom_tool_use') {
      send([{ type: 'user.custom_tool_result', custom_tool_use_id: e.id, is_error: true, content: [{ type: 'text', text: "Jarvis can't run custom tools for a cloud agent. Carry on without it." }] }]).catch(() => {});
    }
  }
  // A preview of a message being written (event deltas): passed on as it comes, never kept. The agent.message that
  // follows is the record; a preview can stop short of it, or never be followed at all.
  function preview(t, e) {
    const c = e.delta?.content;
    if (e.type === 'event_delta' && c?.type === 'text' && c.text && !t.echo && !t.interrupted) emit({ t: 'delta', id: e.event_id, text: c.text });
  }
  const isPreview = (e) => e.type === 'event_start' || e.type === 'event_delta';
  async function open() {
    if (previews) {
      try { return await client.beta.sessions.events.stream(sid, { event_deltas: ['agent.message'] }); }
      catch (e) { if (e?.status !== 400) throw e; previews = false; } // an API without them: the whole messages will do
    }
    return client.beta.sessions.events.stream(sid);
  }
  // Done for this turn: idle (not waiting on a yes) or terminated.
  const over = (e) => e.type === 'session.status_terminated' || (e.type === 'session.status_idle' && e.stop_reason?.type !== 'requires_action');

  function settle(t) {
    const st = sessionState(history);
    if (t.interrupted) return end(t, { ok: false, error: 'Stopped' });
    const error = endError(st.end, settings.cap);
    end(t, error ? { ok: false, error } : { ok: true, text: st.text });
  }

  // Follow the session for one turn: open the stream first, send the message, read what already happened (lossless),
  // then tail the stream until the turn is over.
  async function follow(t) {
    let kickoff = async () => {
      const message = { type: 'user.message', content: [{ type: 'text', text: t.echo }] };
      if (system) {
        const told = system;
        try { await send([{ type: 'system.message', content: [{ type: 'text', text: told }] }, message]); system = null; return; }
        catch (e) { if (e?.status !== 400) throw e; system = null; } // a model that takes no system messages: the message goes alone
      }
      await send([message]);
    }, tries = 0, attempt = 0;
    const done = () => !t.echo || t.interrupted; // this turn's message is in, so an end is this turn's
    while (!t.over) {
      try {
        setState('connecting');
        const stream = t.stream = await open();
        if (t.over) { try { stream.controller?.abort(); } catch {} return; }
        if (!read) { // earlier turns: kept for what they left open (asks), never said or answered again
          for await (const e of client.beta.sessions.events.list(sid)) { if (!seen.has(e.id)) { seen.add(e.id); history.push(e); } }
          read = true;
        }
        if (t.over) return;
        if (kickoff) { await kickoff(); kickoff = null; } // sent once it went through; until then it's tried again
        if (t.over) return;
        setState('thinking');
        replaying = true;
        for await (const e of client.beta.sessions.events.list(sid)) { if (seen.has(e.id)) continue; seen.add(e.id); handle(t, e); }
        replaying = false;
        if (t.over) return;
        const st = sessionState(history);
        if (done()) for (const q of st.asks) ask(q);
        if (st.end && done()) return settle(t);
        for await (const e of stream) {
          if (t.over) return;
          attempt = 0;
          if (isPreview(e)) { preview(t, e); continue; } // no id of its own, and not part of the session's history
          const early = !done();
          if (!seen.has(e.id)) { seen.add(e.id); handle(t, e); }
          if (early && done()) for (const q of sessionState(history).asks) ask(q); // the message is in: what was left open is asked now
          if (over(e) && done()) return settle(t);
        }
        if (t.over) return;
      } catch (e) {
        replaying = false;
        try { t.stream?.controller?.abort(); } catch {}
        if (t.over) return;
        const status = e?.status;
        if (status === 401 || status === 403) return end(t, { ok: false, error: KEY_REFUSED });
        if (status === 404) return end(t, { ok: false, error: 'The cloud session is gone' });
        // The message itself was refused (a bad request): no use sending it again.
        if (kickoff && status >= 400 && status < 500 && status !== 408 && status !== 429) return end(t, { ok: false, error: `The cloud agent refused the task: ${short(e?.message ?? e, 100)}` });
        // Not sent yet after several tries: say so (once sent, a dropped connection is only followed again).
        if (kickoff && ++tries >= 8) return end(t, { ok: false, error: "Couldn't send the task to the cloud agent (no connection)" });
        log('cloud_stream', { error: String(e?.message ?? e), status: status ?? null });
      }
      // The connection dropped: try again, a little later each time (the session goes on meanwhile).
      setState('connecting');
      await new Promise((r) => { t.wake = r; setTimeout(r, retryMs[Math.min(attempt++, retryMs.length - 1)]); });
    }
  }

  async function run(t) {
    try {
      setState('connecting');
      if (!client) client = await makeClient(settings.apiKey, opts.clientOptions);
      if (!sid && !t.over) {
        const s = await client.beta.sessions.create(sessionParams(settings, title));
        sid = s.id; emit({ t: 'session', id: sid });
      }
      if (t.interrupted) return end(t, { ok: false, error: 'Stopped' }); // stopped before there was anything to interrupt
      if (!t.over) await follow(t);
    } catch (e) {
      const status = e?.status;
      end(t, { ok: false, error: status === 401 || status === 403 ? KEY_REFUSED
        : status === 404 ? 'The cloud agent or environment in Settings wasn\'t found'
        : `Couldn't reach the cloud agent: ${short(e?.message ?? e, 100)}` });
    }
  }

  return {
    /** One turn: what the user said goes to the agent. → { ok: true, text } or { ok: false, error }, once it ends. */
    say(text) {
      const said = String(text ?? '').trim();
      if (closed) return Promise.resolve({ ok: false, error: 'Closed' });
      if (!said) return Promise.resolve({ ok: false, error: 'Nothing to send' });
      if (turn) return Promise.resolve({ ok: false, error: 'Busy' });
      // echo: this turn's message, until the session shows it (an earlier turn's end isn't this one's).
      return new Promise((resolve) => { turn = { echo: said, resolve, interrupted: false, over: false, stream: null, wake: null }; run(turn); });
    },
    /** The user's yes or no for a tool call that waits. */
    answer(id, yes) {
      if (closed || !sid || !client) return;
      send([{ type: 'user.tool_confirmation', tool_use_id: id, result: yes ? 'allow' : 'deny', ...(yes ? {} : { deny_message: 'The user said no.' }) }]).catch((e) => log('cloud_send', { error: String(e.message) }));
    },
    /** Interrupt the running turn; its say() ends as 'Stopped' once the session has stopped. */
    stop() {
      const t = turn;
      if (closed || !t) return;
      t.interrupted = true;
      if (sid && client) send([{ type: 'user.interrupt' }]).catch(() => end(t, { ok: false, error: 'Stopped' }));
    },
    /** Stop following at once and leave the session as it is. Nothing is passed on or sent after this. */
    close() {
      if (closed) return;
      const t = turn;
      closed = true;
      if (t) end(t, { ok: false, error: 'Closed' });
    },
    get session() { return sid; },
  };
}

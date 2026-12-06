// Cloud agents: a background agent whose work runs in an Anthropic-hosted session (Claude Managed Agents, beta
// managed-agents-2026-04-01), on the agent, environment and vaults set in Settings. It keeps going while Jarvis is
// closed: the session id is kept in the agent's .agent.json and Jarvis attaches to it again on the next start.
//
// cloudRun() returns an object shaped like the child process agentrun.mjs runs in (send, kill, connected, 'message'
// and 'close' events), so agents.mjs drives it with the same code as every other agent:
//   out: { t: 'session', id } (new, cloud only), 'beat', 'tick', { t: 'tool', name }, { t: 'plan', text },
//        { t: 'ask', id, question }, { t: 'finish', result }, { t: 'end', ok, error }
//   in:  { t: 'reply', id, value } (a yes/no for a paused tool call), { t: 'steer', text } (another message)
//   kill('SIGTERM') interrupts the session; kill('SIGKILL') lets go at once; detach() lets go and leaves it running.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export const CLOUD_BETA = 'managed-agents-2026-04-01';
const BEAT_MS = 15_000, RETRY_MS = [2000, 5000, 10_000, 30_000], OUTPUT_MAX = 50 << 20, OUTPUTS = 20;

// The cloud agent's tools, shown with the glyphs the local ones use (agents.mjs GLYPH).
const TOOL_NAMES = { bash: 'run_command', write: 'write_file', edit: 'write_file', read: 'read_file', glob: 'list_files', grep: 'search_files', web_search: 'web_search', web_fetch: 'web_fetch' };

/** A spend cap as typed ("5", "$5", "5,50", "5 USD"): dollars rounded to cents, null for none (empty or 0), or why
 *  it can't be read. Never dropped quietly: an unreadable cap would run sessions with no limit. */
export function parseCap(raw) {
  if (typeof raw === 'number') raw = String(raw);
  const typed = String(raw ?? '').trim();
  if (!typed) return { cap: null };
  const t = typed.replace(/^(?:US)?\$\s*/i, '').replace(/\s*(?:US\$|\$|USD|dollars?)$/i, '').trim().replace(/^(\d+),(\d{1,2})$/, '$1.$2');
  const n = /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : NaN;
  if (!Number.isFinite(n)) return { error: `the spend cap "${typed}" isn't an amount in US dollars (write it like 5 or 5.50)` };
  if (n === 0) return { cap: null };
  const cap = Math.round(n * 100) / 100;
  if (cap < 0.01) return { error: 'the spend cap must be at least $0.01' };
  return { cap };
}

/** Settings → what a session needs, or why it can't start. ids: agent_…, env_…, vlt_… as the Console shows them. */
export function cloudSettings(s = {}, apiKey = '') {
  const agent = String(s.agent ?? '').trim(), environment = String(s.environment ?? '').trim();
  const vaults = (Array.isArray(s.vaults) ? s.vaults : String(s.vaults ?? '').split(/[\s,]+/)).map((v) => String(v).trim()).filter(Boolean);
  const cap = parseCap(s.cap);
  if (!apiKey) return { error: 'no Anthropic API key is saved for cloud agents (Settings → Agents → Cloud agent)' };
  if (!/^agent_[A-Za-z0-9]+$/.test(agent)) return { error: 'no cloud agent id is set (Settings → Agents → Cloud agent)' };
  if (!/^env_[A-Za-z0-9]+$/.test(environment)) return { error: 'no environment id is set for the cloud agent (Settings → Agents → Cloud agent)' };
  const bad = vaults.find((v) => !/^vlt_[A-Za-z0-9]+$/.test(v));
  if (bad) return { error: `"${bad}" isn't a vault id (they start with vlt_)` };
  if (cap.error) return { error: cap.error };
  return { apiKey, agent, environment, vaults, cap: cap.cap };
}

const makeClient = async (apiKey) => { const { default: Anthropic } = await import('@anthropic-ai/sdk'); return new Anthropic({ apiKey }); };

/** Settings checked before they're saved: the key works and the agent exists (no session, nothing billed).
 *  → { ok: true, name } or { error } */
export async function checkCloud(settings, { client } = {}) {
  try {
    const c = client ?? (await makeClient(settings.apiKey));
    const agent = await c.beta.agents.retrieve(settings.agent);
    return { ok: true, name: String(agent?.name || settings.agent) };
  } catch (e) {
    const status = e?.status;
    if (status === 401 || status === 403) return { error: 'Anthropic refused that API key. Copy it again from the Claude Console (platform.claude.com).' };
    if (status === 404) return { error: `There's no agent ${settings.agent} on that account. Copy its id from the Claude Console.` };
    return { error: `I couldn't reach Anthropic to check it (${short(e?.message ?? e, 80)}). Try again in a moment.` };
  }
}

/** The session to create: the user's agent, environment and vaults, and the spend cap (USD, in cents) when set. */
export function sessionParams({ agent, environment, vaults = [], cap = null }, title = '') {
  return {
    agent: { type: 'agent', id: agent }, environment_id: environment,
    ...(vaults.length ? { vault_ids: vaults } : {}),
    ...(title ? { title: String(title).slice(0, 120) } : {}),
    ...(cap ? { budget: { type: 'limit', max_list_cost: { amount: String(Math.round(cap * 100)), currency: 'USD' } } } : {}),
  };
}

const textOf = (content) => (Array.isArray(content) ? content : []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
const short = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The question shown for a tool call that waits for the user's yes. */
export function askQuestion(e) {
  const where = e.type === 'agent.mcp_tool_use' && e.mcp_server_name ? ` on ${e.mcp_server_name}` : '';
  const input = e.input && typeof e.input === 'object' ? JSON.stringify(e.input) : '';
  return short(`The cloud agent wants to use ${e.name ?? 'a tool'}${where}${input && input !== '{}' ? `: ${input}` : ''}. Allow it?`, 300);
}

/** A file name from the cloud, safe to save in a folder: no path, no control or reserved characters. The posix
 *  basename on every platform: Windows' own takes "c:" for a drive and drops it with the text before. */
export function safeName(name, taken = new Set()) {
  let base = path.posix.basename(String(name ?? '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 120) || 'output';
  const ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
  for (let i = 2; taken.has(base.toLowerCase()); i++) base = `${stem} ${i}${ext}`;
  taken.add(base.toLowerCase());
  return base;
}

/**
 * Where a session stands, from its events in order: the text the agent wrote since the last message it was sent,
 * the tool calls waiting for a yes, and how its last turn ended (null while it works).
 */
export function sessionState(events) {
  let texts = [], asks = new Map(), end = null;
  for (const e of events) {
    if (e.type === 'user.message') { texts = []; end = null; }
    else if (e.type === 'agent.message') { const t = textOf(e.content); if (t) texts.push(t); }
    else if ((e.type === 'agent.tool_use' || e.type === 'agent.mcp_tool_use') && e.evaluated_permission === 'ask') asks.set(e.id, e);
    else if (e.type === 'user.tool_confirmation') asks.delete(e.tool_use_id);
    else if (e.type === 'session.status_running') end = null;
    else if (e.type === 'session.status_idle' && e.stop_reason?.type !== 'requires_action') end = e.stop_reason?.type ?? 'end_turn';
    else if (e.type === 'session.status_terminated') end = 'terminated';
  }
  return { text: texts.join('\n\n'), asks: [...asks.values()], end };
}

/** Why a turn that ended this way isn't a result, or null when it is one. */
export function endError(end, cap) {
  if (end === 'end_turn') return null;
  if (end === 'budget_reached') return `Reached its spend cap${cap ? ` ($${cap})` : ''}`;
  if (end === 'retries_exhausted') return 'The cloud session failed (it ran out of retries)';
  if (end === 'terminated') return 'The cloud session ended';
  return `The cloud session stopped (${end})`;
}

/**
 * Run (or attach to) a cloud agent's session.
 * opts: settings (cloudSettings), dir (the agent's folder), title, text (the message to send; none when attaching),
 *   session (an existing session id: carry on in it, or attach), outputs (ids of files already saved),
 *   finish(text, files) → result (agents.mjs builds it with checkFinish), client (an Anthropic SDK client, made from
 *   the key when left out), log, timers (for tests).
 */
export function cloudRun(opts) {
  const { settings, dir, title = '', text = '', finish, log = () => {}, outputs = [] } = opts;
  const child = new EventEmitter();
  let client = opts.client, sid = opts.session ?? null, stream = null, closed = false, interrupted = false, attempt = 0, replaying = false;
  // echo: the message this run sent, until the session shows it (an earlier turn's end isn't this one's).
  let echo = text ? String(text).trim() : null;
  const seen = new Set(), history = [], saved = new Set(outputs), asked = new Set();
  const ask = (e) => { if (asked.has(e.id)) return; asked.add(e.id); emit({ t: 'ask', id: e.id, question: askQuestion(e) }); };
  const emit = (m) => { if (!closed) child.emit('message', m); };
  const beat = setInterval(() => emit({ t: 'beat' }), BEAT_MS); beat.unref?.();
  const close = () => {
    if (closed) return; closed = true; child.connected = false; clearInterval(beat);
    try { stream?.controller?.abort(); } catch {}
    setImmediate(() => child.emit('close', 0, null));
  };
  const fail = (error) => { emit({ t: 'end', ok: false, error }); close(); };
  const send = (events) => client.beta.sessions.events.send(sid, { events });
  child.connected = true;

  child.send = (m) => {
    if (closed || !sid) return;
    if (m?.t === 'reply') send([{ type: 'user.tool_confirmation', tool_use_id: m.id, result: m.value ? 'allow' : 'deny', ...(m.value ? {} : { deny_message: 'The user said no.' }) }]).catch((e) => log('cloud_send', { error: String(e.message) }));
    else if (m?.t === 'steer') send([{ type: 'user.message', content: [{ type: 'text', text: String(m.text) }] }]).catch((e) => log('cloud_send', { error: String(e.message) }));
  };
  child.kill = (signal = 'SIGTERM') => {
    if (closed) return true;
    if (signal === 'SIGKILL' || !sid) { close(); return true; }
    interrupted = true;
    send([{ type: 'user.interrupt' }]).catch(() => close());
    return true;
  };
  // Jarvis is closing: stop following, leave the session running in the cloud.
  child.detach = () => { closed = true; child.connected = false; clearInterval(beat); try { stream?.controller?.abort(); } catch {} };

  // A paused tool call becomes a yes/no on the agent's row; a custom tool Jarvis can't run is answered so it moves on.
  // While the history is read back (replaying), only the asks still open count, and they're asked once it's read.
  function handle(e) {
    history.push(e);
    if (e.type === 'user.message' && echo && textOf(e.content) === echo) echo = null;
    if (e.type === 'user.tool_confirmation') { if (asked.delete(e.tool_use_id) && !replaying) emit({ t: 'ask_cancel', id: e.tool_use_id }); }
    else if (e.type === 'agent.message') { const t = textOf(e.content); if (t) emit({ t: 'plan', text: short(t.split('\n')[0], 60) }); emit({ t: 'tick' }); }
    else if (e.type === 'agent.tool_use' || e.type === 'agent.mcp_tool_use') {
      emit({ t: 'tool', name: TOOL_NAMES[e.name] ?? (e.type === 'agent.mcp_tool_use' ? 'run_command' : e.name) });
      if (e.evaluated_permission === 'ask' && !replaying) ask(e);
    } else if (e.type === 'agent.custom_tool_use') {
      send([{ type: 'user.custom_tool_result', custom_tool_use_id: e.id, is_error: true, content: [{ type: 'text', text: "Jarvis can't run custom tools for a cloud agent. Carry on without it." }] }]).catch(() => {});
    } else emit({ t: 'tick' });
  }
  // Done for this turn: idle (not waiting on a yes) or terminated.
  const over = (e) => e.type === 'session.status_terminated' || (e.type === 'session.status_idle' && e.stop_reason?.type !== 'requires_action');

  async function settle() {
    const st = sessionState(history);
    if (interrupted) { emit({ t: 'end', ok: false, error: 'Stopped' }); close(); return; }
    const err = endError(st.end, settings.cap);
    if (err) return fail(err);
    const files = await download().catch((e) => { log('cloud_outputs', { error: String(e.message) }); return []; });
    emit({ t: 'finish', result: finish(st.text, files) });
    emit({ t: 'end', ok: true });
    close();
  }
  // Files the agent wrote to its outputs folder, saved in files/ (each once, across runs).
  async function download() {
    const list = async () => { const out = []; for await (const f of client.beta.files.list({ scope_id: sid, betas: [CLOUD_BETA] })) out.push(f); return out; };
    let files = await list();
    if (!files.length && opts.timers !== false) { await new Promise((r) => setTimeout(r, 2000)); files = await list(); } // they show up a moment after idle
    const into = path.join(dir, 'files'), taken = new Set(await fs.promises.readdir(into).then((n) => n.map((x) => x.toLowerCase()), () => [])), got = [];
    for (const f of files.filter((x) => !saved.has(x.id)).slice(0, OUTPUTS)) {
      if (Number(f.size_bytes) > OUTPUT_MAX) continue;
      const r = await client.beta.files.download(f.id, { betas: [CLOUD_BETA] });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > OUTPUT_MAX) continue;
      const name = safeName(f.filename, taken);
      await fs.promises.mkdir(into, { recursive: true });
      await fs.promises.writeFile(path.join(into, name), buf, { flag: 'wx' });
      saved.add(f.id); got.push({ id: f.id, rel: `files/${name}` });
    }
    return got;
  }

  // Follow the session: open the stream first, then read what already happened (lossless), then tail it.
  async function follow(kickoff) {
    let tries = 0;
    const done = () => !echo || interrupted; // this run's message is in, so an end is this run's
    while (!closed) {
      try {
        stream = await client.beta.sessions.events.stream(sid);
        if (kickoff) { await kickoff(); kickoff = null; } // sent once it went through; until then it's tried again
        replaying = true;
        for await (const e of client.beta.sessions.events.list(sid)) { if (seen.has(e.id)) continue; seen.add(e.id); handle(e); }
        replaying = false;
        const st = sessionState(history);
        if (done()) for (const q of st.asks) ask(q);
        if (st.end && done()) return settle();
        for await (const e of stream) {
          if (closed) return;
          attempt = 0;
          if (!seen.has(e.id)) { seen.add(e.id); handle(e); }
          if (over(e) && done()) return settle();
        }
        if (closed) return;
      } catch (e) {
        replaying = false;
        try { stream?.controller?.abort(); } catch {}
        if (closed) return;
        const status = e?.status;
        if (status === 401 || status === 403) return fail('The Anthropic API key was refused (check it in Settings → Agents → Cloud agent)');
        if (status === 404) return fail('The cloud session is gone');
        // The task itself was refused (a bad request): no use sending it again.
        if (kickoff && status >= 400 && status < 500 && status !== 408 && status !== 429) return fail(`The cloud agent refused the task: ${short(e?.message ?? e, 100)}`);
        // Not sent yet after several tries: say so (once sent, a dropped connection is only followed again).
        if (kickoff && ++tries >= 8) return fail("Couldn't send the task to the cloud agent (no connection)");
        log('cloud_stream', { error: String(e?.message ?? e), status: status ?? null });
      }
      // The connection dropped: try again, a little later each time (the session goes on meanwhile).
      await new Promise((r) => setTimeout(r, RETRY_MS[Math.min(attempt++, RETRY_MS.length - 1)]));
    }
  }

  (async () => {
    try {
      if (!client) client = await makeClient(settings.apiKey);
      const message = text ? () => send([{ type: 'user.message', content: [{ type: 'text', text }] }]) : null;
      if (!sid) {
        const s = await client.beta.sessions.create(sessionParams(settings, title));
        sid = s.id; emit({ t: 'session', id: sid });
      }
      await follow(message);
    } catch (e) {
      const status = e?.status;
      fail(status === 401 || status === 403 ? 'The Anthropic API key was refused (check it in Settings → Agents → Cloud agent)'
        : status === 404 ? 'The cloud agent or environment in Settings wasn\'t found'
        : `Couldn't reach the cloud agent: ${short(e?.message ?? e, 100)}`);
    }
  })();
  return child;
}

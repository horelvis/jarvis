// Claude Managed Agents (beta managed-agents-2026-04-01), the part that runs anywhere: settings, the session to
// create, and how a session's events read. The desktop's background cloud agents (managedagents.mjs) and the phone's
// voice conversation (cloudchat.mjs) both stand on it, so nothing here may need Node: no built-in modules, only the
// SDK and plain JS.

export const CLOUD_BETA = 'managed-agents-2026-04-01';
// How long to wait before following a session again after its connection dropped, a little longer each time.
export const RETRY_MS = [2000, 5000, 10_000, 30_000];

// The cloud agent's tools, shown with the glyphs the local ones use (agents.mjs GLYPH).
export const TOOL_NAMES = { bash: 'run_command', write: 'write_file', edit: 'write_file', read: 'read_file', glob: 'list_files', grep: 'search_files', web_search: 'web_search', web_fetch: 'web_fetch' };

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
  if (!apiKey) return { error: 'no Anthropic API key is saved for cloud agents (Settings → Model → Cloud & Docker)' };
  if (!/^agent_[A-Za-z0-9]+$/.test(agent)) return { error: 'no cloud agent id is set (Settings → Model → Cloud & Docker)' };
  if (!/^env_[A-Za-z0-9]+$/.test(environment)) return { error: 'no environment id is set for the cloud agent (Settings → Model → Cloud & Docker)' };
  const bad = vaults.find((v) => !/^vlt_[A-Za-z0-9]+$/.test(v));
  if (bad) return { error: `"${bad}" isn't a vault id (they start with vlt_)` };
  if (cap.error) return { error: cap.error };
  return { apiKey, agent, environment, vaults, cap: cap.cap };
}

/** An SDK client for the key. extra: more SDK options; the phone's webview passes { fetch, dangerouslyAllowBrowser }. */
export const makeClient = async (apiKey, extra = {}) => { const { default: Anthropic } = await import('@anthropic-ai/sdk'); return new Anthropic({ apiKey, ...extra }); };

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

/** The workspace's agents or environments (kind: 'agents' | 'environments'), to choose one by name: [{ id, name }]. */
export async function listNamed(client, kind, limit = 50) {
  const out = [];
  for await (const x of client.beta[kind].list({ limit })) { out.push({ id: x.id, name: x.name || x.id }); if (out.length >= limit) break; }
  return out;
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

export const textOf = (content) => (Array.isArray(content) ? content : []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
export const short = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The question shown for a tool call that waits for the user's yes. */
export function askQuestion(e) {
  const where = e.type === 'agent.mcp_tool_use' && e.mcp_server_name ? ` on ${e.mcp_server_name}` : '';
  const input = e.input && typeof e.input === 'object' ? JSON.stringify(e.input) : '';
  return short(`The cloud agent wants to use ${e.name ?? 'a tool'}${where}${input && input !== '{}' ? `: ${input}` : ''}. Allow it?`, 300);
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

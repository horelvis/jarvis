// The agent's conversations: every Managed Agents session of the user's agent, to list and to read back. Bundled into
// the iOS page like cloudchat.mjs, so nothing here may need Node.
import { short, textOf } from './cloudcore.mjs';

const sameVaults = (a = [], b = []) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * The agent's sessions, newest first: [{ id, title, at (when it last changed), working }]. Only those started with
 * these vaults: in a house that shares one agent, each person's code has their own vaults, and their conversations.
 */
export async function listTalks(client, { agent, vaults = [], limit = 30 }) {
  const out = [];
  let seen = 0;
  for await (const s of client.beta.sessions.list({ agent_id: agent, limit })) {
    if (sameVaults(s.vault_ids, vaults)) out.push({ id: s.id, title: s.title || '', at: s.updated_at || s.created_at, working: s.status === 'running' || s.status === 'rescheduling' });
    if (++seen >= limit) break; // one page of them is the list
  }
  return out;
}

/** What was said in a session's events, in order: [{ who: 'you' | 'jarvis', text }]. */
export function talkLines(events) {
  const out = [];
  for (const e of events) {
    const who = e.type === 'user.message' ? 'you' : e.type === 'agent.message' ? 'jarvis' : null, text = who && textOf(e.content);
    if (text) out.push({ who, text });
  }
  return out;
}

/** What was said in one session. */
export async function readTalk(client, id) {
  const events = [];
  for await (const e of client.beta.sessions.events.list(id)) events.push(e);
  return talkLines(events);
}

/** A conversation's name: how it began, in a few words. */
export const talkTitle = (text, fallback = '') => short(text, 60) || fallback;

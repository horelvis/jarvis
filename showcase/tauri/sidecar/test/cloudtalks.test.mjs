import assert from 'node:assert/strict';
import fs from 'node:fs';
import { listNamed } from '../cloudcore.mjs';
import { listTalks, readTalk, talkLines, talkTitle } from '../cloudtalks.mjs';

// The agent's conversations (cloudtalks.mjs): the list the iOS page shows, and what was said in one. It runs in the
// phone's webview, so it must not need Node.
assert.doesNotMatch(fs.readFileSync(new URL('../cloudtalks.mjs', import.meta.url), 'utf8'), /from 'node:|require\(/);

const pages = (items) => ({ async *[Symbol.asyncIterator]() { yield* items; } });
const session = (id, more = {}) => ({ id, type: 'session', title: null, status: 'idle', created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-02T10:00:00Z', vault_ids: [], ...more });
const fake = ({ sessions = [], events = {} } = {}) => {
  const asked = [];
  return { asked, beta: { sessions: {
    list: (p) => { asked.push(p); return pages(sessions); },
    events: { list: (id) => pages(events[id] ?? []) },
  } } };
};

{ // the list: this agent's sessions, newest first as the API gives them, each with what a row needs
  const client = fake({ sessions: [
    session('sesn_3', { title: 'Plan my week', status: 'running' }),
    session('sesn_2', { title: 'Jarvis on iPad', updated_at: '2026-12-03T09:00:00Z' }),
    session('sesn_1'),
  ] });
  assert.deepEqual(await listTalks(client, { agent: 'agent_1' }), [
    { id: 'sesn_3', title: 'Plan my week', at: '2026-12-02T10:00:00Z', working: true },
    { id: 'sesn_2', title: 'Jarvis on iPad', at: '2026-12-03T09:00:00Z', working: false },
    { id: 'sesn_1', title: '', at: '2026-12-02T10:00:00Z', working: false },
  ]);
  assert.deepEqual(client.asked, [{ agent_id: 'agent_1', limit: 30 }]);
}
{ // someone else's in the house (the same agent, their own vaults) are not this person's to see
  const client = fake({ sessions: [session('mine', { vault_ids: ['vlt_b', 'vlt_a'] }), session('ana', { vault_ids: ['vlt_ana'] }), session('nobody')] });
  assert.deepEqual((await listTalks(client, { agent: 'agent_1', vaults: ['vlt_a', 'vlt_b'] })).map((t) => t.id), ['mine']);
  assert.deepEqual((await listTalks(client, { agent: 'agent_1' })).map((t) => t.id), ['nobody']);
}
{ // no more than asked for, however many there are
  const client = fake({ sessions: Array.from({ length: 50 }, (_, i) => session(`s${i}`)) });
  assert.equal((await listTalks(client, { agent: 'agent_1', limit: 5 })).length, 5);
}

{ // what was said: the two of you, in order; nothing for tool calls, thinking or a message that is only a file
  const events = [
    { type: 'system.message', content: [{ type: 'text', text: 'You are on a phone.' }] },
    { type: 'user.message', content: [{ type: 'image', source: { type: 'file', file_id: 'file_1' } }, { type: 'text', text: 'What is this?' }] },
    { type: 'agent.thinking' },
    { type: 'agent.tool_use', name: 'bash' },
    { type: 'agent.message', content: [{ type: 'text', text: 'A cat.' }] },
    { type: 'user.message', content: [] },
    { type: 'session.status_idle', stop_reason: { type: 'end_turn' } },
  ];
  const want = [{ who: 'you', text: 'What is this?' }, { who: 'jarvis', text: 'A cat.' }];
  assert.deepEqual(talkLines(events), want);
  assert.deepEqual(await readTalk(fake({ events: { sesn_1: events } }), 'sesn_1'), want);
}

// A conversation is named by how it began.
assert.equal(talkTitle('  Plan my\nweek  ', 'Jarvis on iPad'), 'Plan my week');
assert.equal(talkTitle('', 'Jarvis on iPad'), 'Jarvis on iPad');
assert.ok(talkTitle('word '.repeat(40), 'x').length <= 60);

{ // the workspace's agents and environments, to choose one by name instead of typing its id
  const asked = [];
  const client = { beta: {
    agents: { list: (p) => { asked.push(['agents', p]); return pages([{ id: 'agent_2', name: 'Inbox' }, { id: 'agent_1', name: '' }]); } },
    environments: { list: (p) => { asked.push(['environments', p]); return pages(Array.from({ length: 80 }, (_, i) => ({ id: `env_${i}`, name: `Env ${i}` }))); } },
  } };
  assert.deepEqual(await listNamed(client, 'agents'), [{ id: 'agent_2', name: 'Inbox' }, { id: 'agent_1', name: 'agent_1' }], 'one with no name goes by its id');
  assert.equal((await listNamed(client, 'environments')).length, 50, 'a page of them');
  assert.deepEqual(asked, [['agents', { limit: 50 }], ['environments', { limit: 50 }]]);
}

console.log('cloudtalks: ok');

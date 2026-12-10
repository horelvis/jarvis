import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_TYPES, createAgents, steersAfterTurn } from '../agents.mjs';
import { askQuestion, checkCloud, cloudRun, cloudSettings, endError, safeName, sessionParams, sessionState } from '../managedagents.mjs';
import { checkLink, checkOpen, checkRead, checkWrite } from '../safety.mjs';

// Cloud agents (managedagents.mjs): a background agent whose work runs in a Claude Managed Agents session.
const until = async (ok, ms = 5000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 20)); };

// ---------- settings ----------
{
  const ok = cloudSettings({ agent: 'agent_013g98', environment: 'env_01Gt', vaults: 'vlt_011C, vlt_2', cap: '5' }, 'sk-ant-x');
  assert.deepEqual(ok, { apiKey: 'sk-ant-x', agent: 'agent_013g98', environment: 'env_01Gt', vaults: ['vlt_011C', 'vlt_2'], cap: 5 });
  assert.match(cloudSettings({ agent: 'agent_1', environment: 'env_1' }, '').error, /no Anthropic API key/);
  assert.match(cloudSettings({ environment: 'env_1' }, 'k').error, /no cloud agent id/);
  assert.match(cloudSettings({ agent: 'agent_1' }, 'k').error, /no environment id/);
  assert.match(cloudSettings({ agent: 'agent_1', environment: 'env_1', vaults: ['nope'] }, 'k').error, /"nope" isn't a vault id/);
  assert.equal(cloudSettings({ agent: 'agent_1', environment: 'env_1', cap: '0' }, 'k').cap, null, 'no cap: no budget');
  // A cap the way people type it is read; one that can't be read is refused, never dropped while saving.
  const capOf = (cap) => cloudSettings({ agent: 'agent_1', environment: 'env_1', cap }, 'k');
  for (const [typed, want] of [['$5', 5], ['5,50', 5.5], ['5 USD', 5], ['US$ 2.25', 2.25], ['7$', 7], ['3 dollars', 3], [12, 12], ['', null]]) assert.equal(capOf(typed).cap, want, `cap ${typed}`);
  for (const typed of ['five', '-3', '5..5', '1,000.50', '0.001']) assert.match(capOf(typed).error ?? '', /spend cap/, `refused: ${typed}`);
  assert.equal(capOf('five').error, 'the spend cap "five" isn\'t an amount in US dollars (write it like 5 or 5.50)');
  // The session: the user's ids as they pasted them (S2), and the cap as a budget in cents.
  assert.deepEqual(sessionParams(ok, 'Mail check'), {
    agent: { type: 'agent', id: 'agent_013g98' }, environment_id: 'env_01Gt', vault_ids: ['vlt_011C', 'vlt_2'], title: 'Mail check',
    budget: { type: 'limit', max_list_cost: { amount: '500', currency: 'USD' } },
  });
  assert.deepEqual(sessionParams({ agent: 'agent_1', environment: 'env_1' }), { agent: { type: 'agent', id: 'agent_1' }, environment_id: 'env_1' });
}

// ---------- pure helpers ----------
{
  const ev = [
    { id: 'e1', type: 'user.message' }, { id: 'e2', type: 'agent.message', content: [{ type: 'text', text: 'Old answer' }] },
    { id: 'e3', type: 'session.status_idle', stop_reason: { type: 'end_turn' } },
    { id: 'e4', type: 'user.message' }, { id: 'e5', type: 'session.status_running' },
    { id: 'e6', type: 'agent.message', content: [{ type: 'text', text: 'Two urgent emails.' }] },
    { id: 'e7', type: 'agent.mcp_tool_use', name: 'send_email', evaluated_permission: 'ask' },
  ];
  assert.deepEqual(sessionState(ev), { text: 'Two urgent emails.', asks: [ev[6]], end: null }, 'only what came after the last message; a pending yes');
  assert.equal(sessionState([...ev, { type: 'user.tool_confirmation', tool_use_id: 'e7' }]).asks.length, 0, 'answered');
  assert.equal(sessionState([...ev, { type: 'session.status_idle', stop_reason: { type: 'requires_action' } }]).end, null, 'waiting on a yes is not the end');
  assert.equal(sessionState([...ev, { type: 'session.status_idle', stop_reason: { type: 'end_turn' } }]).end, 'end_turn');
  assert.equal(sessionState([...ev, { type: 'session.status_terminated' }]).end, 'terminated');
  assert.equal(endError('end_turn'), null);
  assert.equal(endError('budget_reached', 5), 'Reached its spend cap ($5)');
  assert.match(endError('retries_exhausted'), /ran out of retries/);
  assert.equal(askQuestion({ type: 'agent.mcp_tool_use', name: 'send_email', mcp_server_name: 'gmail', input: { to: 'a@b.c' } }), 'The cloud agent wants to use send_email on gmail: {"to":"a@b.c"}. Allow it?');
  // Names from the cloud never leave the folder or clash.
  const taken = new Set();
  assert.equal(safeName('../../etc/passwd', taken), 'passwd');
  assert.equal(safeName('report.md', taken), 'report.md');
  assert.equal(safeName('REPORT.md', taken), 'REPORT 2.md');
  assert.equal(safeName('a:b?.txt', taken), 'a_b_.txt');
  assert.equal(safeName('...', taken), 'output');
  // The same on Windows, where path.basename takes "a:" for a drive: a name keeps everything but its path.
  assert.equal(safeName('c:report.txt', taken), 'c_report.txt');
  assert.equal(safeName('C:\\Users\\x\\notes.md', taken), 'notes.md');
  assert.equal(path.win32.basename(safeName('d:evil.txt', taken)), 'd_evil.txt', 'no drive left for Windows to read');
}

// ---------- a fake SDK client: sessions, events (list + stream), files ----------
function fakeClient({ history = [], files = [], fail = null, onSend = () => {}, failSend = () => null } = {}) {
  const c = { calls: [], created: [], sent: [], history: [...history], queue: [], wake: null, files };
  c.push = (...es) => { c.queue.push(...es); c.wake?.(); };
  c.beta = {
    sessions: {
      create: async (p) => { c.calls.push('create'); if (fail) throw fail; c.created.push(p); return { id: 'sesn_1' }; },
      events: {
        stream: async () => {
          c.calls.push('stream');
          const controller = new AbortController();
          return {
            controller,
            async *[Symbol.asyncIterator]() {
              for (;;) {
                while (c.queue.length) { const e = c.queue.shift(); c.history.push(e); yield e; }
                if (controller.signal.aborted) return;
                await new Promise((r) => { c.wake = r; controller.signal.addEventListener('abort', r, { once: true }); });
              }
            },
          };
        },
        list: () => { c.calls.push('list'); const snap = [...c.history]; return (async function* () { yield* snap; })(); },
        send: async (sid, { events }) => { c.calls.push('send'); const err = failSend(events, c); if (err) throw err; c.sid = sid; c.sent.push(...events); onSend(events, c); return {}; },
      },
    },
    files: {
      list: (p) => { c.listed = p; return (async function* () { yield* c.files; })(); },
      download: async (id) => ({ arrayBuffer: async () => Buffer.from(c.files.find((f) => f.id === id).body) }),
    },
  };
  return c;
}
const turn = (text, extra = []) => (events, c) => {
  if (events[0]?.type !== 'user.message') return;
  c.push({ id: `u${c.sent.length}`, type: 'user.message', content: events[0].content }, { id: `r${c.sent.length}`, type: 'session.status_running' },
    { id: `m${c.sent.length}`, type: 'agent.message', content: [{ type: 'text', text }] }, ...extra,
    { id: `i${c.sent.length}`, type: 'session.status_idle', stop_reason: { type: 'end_turn' } });
};
const settings = cloudSettings({ agent: 'agent_1', environment: 'env_1', vaults: ['vlt_1'], cap: 5 }, 'sk-test');
const tmp = (tag) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-cloud-${tag}-`)));
const collect = (child) => { const got = []; child.on('message', (m) => got.push(m)); child.closed = false; child.on('close', () => { child.closed = true; }); return got; };

// ---------- cloudRun: a run from start to finish ----------
{
  const dir = tmp('run'); fs.mkdirSync(path.join(dir, 'files'));
  const c = fakeClient({ onSend: turn('Urgent today: 2 emails\nThe bank wants a reply.', [{ id: 't1', type: 'agent.mcp_tool_use', name: 'search_email', mcp_server_name: 'gmail', evaluated_permission: 'allow' }]),
    files: [{ id: 'file_1', filename: '../summary.md', size_bytes: 5, body: 'hello' }] });
  const child = cloudRun({ settings, dir, title: 'Mail', text: 'Check my email', client: c, timers: false, finish: (text, files) => ({ text, files }) });
  const got = collect(child);
  await until(() => child.closed);
  assert.deepEqual(c.calls.slice(0, 4), ['create', 'stream', 'send', 'list'], 'the stream opens before the message goes, then the history is read');
  assert.deepEqual(c.created[0].agent, { type: 'agent', id: 'agent_1' });
  assert.deepEqual(c.sent[0], { type: 'user.message', content: [{ type: 'text', text: 'Check my email' }] });
  assert.deepEqual(got.find((m) => m.t === 'session'), { t: 'session', id: 'sesn_1' }, 'the session id goes back to be saved');
  assert.deepEqual(got.find((m) => m.t === 'plan'), { t: 'plan', text: 'Urgent today: 2 emails' });
  assert.deepEqual(got.find((m) => m.t === 'tool'), { t: 'tool', name: 'run_command' }, 'an MCP tool shows as work');
  const fin = got.find((m) => m.t === 'finish').result;
  assert.equal(fin.text, 'Urgent today: 2 emails\nThe bank wants a reply.');
  assert.deepEqual(fin.files, [{ id: 'file_1', rel: 'files/summary.md' }], 'its outputs are saved in files/, by name only');
  assert.equal(fs.readFileSync(path.join(dir, 'files', 'summary.md'), 'utf8'), 'hello');
  assert.deepEqual(c.listed, { scope_id: 'sesn_1', betas: ['managed-agents-2026-04-01'] });
  assert.deepEqual(got.at(-1), { t: 'end', ok: true });
  assert.equal(child.connected, false);
}

// A tool call waiting for a yes; the answer goes back as a tool confirmation. More words go as a message. Stopping
// interrupts the session.
{
  const dir = tmp('ask');
  const c = fakeClient({ onSend: (events, cl) => { if (events[0].type === 'user.message' && cl.sent.length === 1) cl.push({ id: 'k1', type: 'agent.mcp_tool_use', name: 'send_email', mcp_server_name: 'gmail', input: { to: 'boss' }, evaluated_permission: 'ask' }, { id: 'k2', type: 'session.status_idle', stop_reason: { type: 'requires_action' } }); } });
  const child = cloudRun({ settings, dir, text: 'Answer the boss', client: c, timers: false, finish: (t) => ({ t }) });
  const got = collect(child);
  await until(() => got.some((m) => m.t === 'ask'));
  assert.deepEqual(got.find((m) => m.t === 'ask'), { t: 'ask', id: 'k1', question: 'The cloud agent wants to use send_email on gmail: {"to":"boss"}. Allow it?' });
  assert.equal(child.closed, false, 'waiting on a yes is not the end');
  child.send({ t: 'reply', id: 'k1', value: false });
  child.send({ t: 'steer', text: 'Say it politely' });
  await until(() => c.sent.length >= 3);
  assert.deepEqual(c.sent[1], { type: 'user.tool_confirmation', tool_use_id: 'k1', result: 'deny', deny_message: 'The user said no.' });
  assert.deepEqual(c.sent[2], { type: 'user.message', content: [{ type: 'text', text: 'Say it politely' }] });
  child.kill('SIGTERM');
  await until(() => c.sent.length >= 4);
  assert.deepEqual(c.sent[3], { type: 'user.interrupt' });
  c.push({ id: 'k3', type: 'session.status_idle', stop_reason: { type: 'end_turn' } });
  await until(() => child.closed);
  assert.deepEqual(got.at(-1), { t: 'end', ok: false, error: 'Stopped' });
}

// Attaching to a session that finished while Jarvis was closed: no new session, no message, the result from history.
{
  const c = fakeClient({ history: [{ id: 'h1', type: 'user.message' }, { id: 'h2', type: 'agent.message', content: [{ type: 'text', text: 'All done.' }] }, { id: 'h3', type: 'session.status_idle', stop_reason: { type: 'end_turn' } }] });
  const child = cloudRun({ settings, dir: tmp('attach'), session: 'sesn_9', client: c, timers: false, finish: (text) => ({ text }) });
  const got = collect(child);
  await until(() => child.closed);
  assert.ok(!c.calls.includes('create') && !c.calls.includes('send'), 'it only reads');
  assert.equal(got.find((m) => m.t === 'finish').result.text, 'All done.');
}

// Detaching (Jarvis closing) leaves the session alone: no interrupt, no end.
{
  const c = fakeClient();
  const child = cloudRun({ settings, dir: tmp('detach'), text: 'Long job', client: c, timers: false, finish: () => ({}) });
  const got = collect(child);
  await until(() => c.calls.includes('list'));
  child.detach();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(child.closed, false);
  assert.ok(!c.sent.some((e) => e.type === 'user.interrupt'));
  assert.ok(!got.some((m) => m.t === 'end'));
}

// Failures say what to do; a spend cap reached is a failure; a custom tool Jarvis can't run gets an answer.
{
  const c = fakeClient({ fail: Object.assign(new Error('unauthorized'), { status: 401 }) });
  const child = cloudRun({ settings, dir: tmp('401'), text: 'x', client: c, timers: false, finish: () => ({}) });
  const got = collect(child);
  await until(() => child.closed);
  assert.deepEqual(got.at(-1), { t: 'end', ok: false, error: 'The Anthropic API key was refused (check it in Settings → Model → Cloud & Docker)' });

  const c2 = fakeClient({ onSend: (events, cl) => { if (events[0].type === 'user.message') cl.push({ id: 'bu', type: 'user.message', content: events[0].content }, { id: 'b0', type: 'agent.custom_tool_use', name: 'lint' }, { id: 'b1', type: 'session.status_idle', stop_reason: { type: 'budget_reached' } }); } });
  const child2 = cloudRun({ settings, dir: tmp('cap'), text: 'x', client: c2, timers: false, finish: () => ({}) });
  const got2 = collect(child2);
  await until(() => child2.closed);
  assert.equal(c2.sent[1].type, 'user.custom_tool_result');
  assert.equal(c2.sent[1].custom_tool_use_id, 'b0');
  assert.deepEqual(got2.at(-1), { t: 'end', ok: false, error: 'Reached its spend cap ($5)' });
}

// ---------- in the agent manager ----------
assert.ok(AGENT_TYPES.includes('cloud'));
assert.equal(steersAfterTurn('cloud'), true, 'a message to a working cloud agent is taken after its current turn');
{
  const home = tmp('mgr'), root = path.join(home, 'Jarvis');
  const forks = [], events = [];
  const fork = () => { const ch = new EventEmitter(); Object.assign(ch, { connected: true, send() {}, kill() {} }); forks.push(ch); return ch; };
  let client = fakeClient({ onSend: turn('Urgent: the bank wants a reply today.') });
  let cloudCfg = settings, allow = false;
  const config = { model: async () => ({ provider: 'anthropic', model: 'm1', route: 'api' }), allowActions: () => allow, cloud: () => cloudCfg, open: async () => {}, reveal: async () => {} };
  const mk = () => createAgents({ fork, ui: (m) => events.push(m.e), config, root, userName: 'Ken', runner: '/x/agentrun.mjs', safety: { checkRead, checkWrite, checkOpen, checkLink }, home,
    cloud: (o) => cloudRun({ ...o, client, timers: false }) });
  const mgr = mk();

  // It starts with no local process and with file edits off (it doesn't touch this Mac).
  const a = await mgr.start({ type: 'cloud', title: 'Mail check', brief: 'Check my email and tell me what is urgent today.' });
  assert.equal(forks.length, 0, 'no child process');
  assert.deepEqual(a.model, { provider: 'anthropic', model: 'agent_1', route: 'cloud' });
  assert.equal(a.returns, 'answer');
  await until(() => a.state === 'done');
  assert.equal(a.state, 'done');
  assert.equal(a.result.outcome, 'Urgent: the bank wants a reply today.');
  assert.equal(a.result.report, 'Urgent: the bank wants a reply today.');
  assert.match(client.sent[0].content[0].text, /Check my email and tell me what is urgent today\./);
  assert.equal(a.cloud.session, 'sesn_1', 'its session id is kept (on disk too: the restart below attaches to it)');
  assert.equal(mgr.news()[0]?.id, a.id, 'its answer is news for the chat');
  // The row hears of it once its record is written, which can take a moment on a slow disk (CI).
  await until(() => events.some((e) => e.type === 'done'));
  assert.equal(events.find((e) => e.type === 'done')?.agent.id, a.id);

  // Carrying on: the same session (it remembers), a new message.
  client.created.length = 0;
  await mgr.steer(a.id, 'And tomorrow?');
  await until(() => a.state === 'done' && a.runs === 2);
  assert.equal(client.created.length, 0, 'no new session');
  assert.match(client.sent.at(-1).content[0].text, /And tomorrow\?/);

  // Not set up: a plain reason, no agent.
  cloudCfg = { error: 'no cloud agent id is set (Settings → Model → Cloud & Docker)' };
  await assert.rejects(mgr.start({ type: 'cloud', title: 'X', brief: 'y' }), /Can't start a cloud agent: no cloud agent id is set \(Settings → Model → Cloud & Docker\)/);
  cloudCfg = settings;

  // Jarvis closes while one works: the session keeps going, the record stays working with its session.
  client = fakeClient({ onSend: () => {} });
  const b = await mgr.start({ type: 'cloud', title: 'Overnight report', brief: 'Prepare the weekly report.' });
  await until(() => client.calls.includes('list'));
  mgr.stopAll();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(b.state, 'working', 'not stopped: it goes on in the cloud (the restart below reads it from disk)');
  assert.equal(b.cloud.session, 'sesn_1');
  assert.ok(!client.sent.some((e) => e.type === 'user.interrupt'));

  // The next start attaches to it and picks up the result it finished meanwhile.
  client = fakeClient({ history: [{ id: 'x1', type: 'user.message' }, { id: 'x2', type: 'agent.message', content: [{ type: 'text', text: 'The weekly report is ready.' }] }, { id: 'x3', type: 'session.status_idle', stop_reason: { type: 'end_turn' } }] });
  const mgr2 = mk();
  await mgr2.loaded;
  await until(() => mgr2.get(b.id)?.state === 'done');
  const b2 = mgr2.get(b.id);
  assert.equal(b2.state, 'done');
  assert.equal(b2.result.outcome, 'The weekly report is ready.');
  assert.ok(!client.calls.includes('create') && !client.calls.includes('send'));
  assert.ok(mgr2.news().some((n) => n.id === b.id), 'and tells the chat');
  mgr2.stopAll();

  // The other types are as before: a process of their own, and file edits needed.
  allow = false;
  await assert.rejects(mgr.start({ type: 'maker', title: 'Page', brief: 'Make a page' }), /File edits and commands are switched off/);
  allow = true;
  await mgr.start({ type: 'maker', title: 'Page', brief: 'Make a page' });
  assert.equal(forks.length, 1);
  mgr.stopAll();
}

// A long answer: the report is cut, and the whole answer is saved as a file.
{
  const home = tmp('long'), root = path.join(home, 'Jarvis');
  const long = `Summary first.\n${'x'.repeat(2000)}`;
  const client = fakeClient({ onSend: turn(long) });
  const mgr = createAgents({ fork: () => { throw new Error('no fork'); }, ui: () => {}, config: { model: async () => ({}), allowActions: () => true, cloud: () => settings }, root, userName: 'Ken', runner: '/x', safety: { checkRead, checkWrite, checkOpen, checkLink }, home,
    cloud: (o) => cloudRun({ ...o, client, timers: false }) });
  const a = await mgr.start({ type: 'cloud', title: 'Long', brief: 'Write a lot' });
  await until(() => a.state === 'done');
  assert.ok(a.result.report.length <= 1200, 'the report fits');
  assert.match(a.result.report, /the full answer is in files\/answer\.md/);
  assert.equal(fs.readFileSync(path.join(a.dir, 'files', 'answer.md'), 'utf8'), long);
  assert.deepEqual(a.result.files.map((f) => f.rel), ['files/answer.md']);
  mgr.stopAll();
}

// ---------- settings: checked before saving, the key in the secret store ----------
{
  const ok = await checkCloud(settings, { client: { beta: { agents: { retrieve: async (id) => ({ id, name: 'Jarvis mail' }) } } } });
  assert.deepEqual(ok, { ok: true, name: 'Jarvis mail' });
  const refused = await checkCloud(settings, { client: { beta: { agents: { retrieve: async () => { throw Object.assign(new Error('x'), { status: 401 }); } } } } });
  assert.match(refused.error, /Anthropic refused that API key/);
  const missing = await checkCloud(settings, { client: { beta: { agents: { retrieve: async () => { throw Object.assign(new Error('x'), { status: 404 }); } } } } });
  assert.equal(missing.error, "There's no agent agent_1 on that account. Copy its id from the Claude Console.");

  // Line endings as git checks them out on Windows (CRLF) don't change what the source says.
  const src = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const side = src('../sidekick.mjs'), panel = src('../../../panel/panel.js'), rust = src('../../src-tauri/src/main.rs');
  // The key goes to the OS secret store under its own name, never into settings.json; the ids and the cap do.
  assert.match(side, /const CLOUD_SECRET = 'anthropic-cloud';/);
  assert.match(side, /await secrets\.set\(CLOUD_SECRET, key\); config\.cloudKeySaved = true;/);
  assert.match(side, /config\.cloudAgent = \{ agent: s\.agent, environment: s\.environment, vaults: s\.vaults, cap: s\.cap \};/);
  assert.ok(!/config\.cloudAgent = \{[^}]*apiKey/.test(side), 'no key in the settings');
  assert.match(side, /const r = await checkCloud\(s\);\n\s*if \(!r\.ok\) return panelNote\(r\.error, true\);/, 'checked before anything is saved');
  assert.match(side, /m\.type === 'panel_cloudagent'/);
  assert.match(side, /id === 'cloudkey_remove'\) cloudKeyRemove\(\)/);
  assert.match(side, /cloud: cloudNow,/, 'the agents read it');
  assert.match(side, /cloudAgent: \{ \.\.\.\(config\.cloudAgent \?\? \{\}\), key: !!config\.cloudKeySaved \}/, 'the panel sees whether a key is saved, never the key');
  // The panel's form, and the page message allowed through the shell.
  assert.match(panel, /send\(\{ type: 'panel_cloudagent', key: f\.key\.trim\(\), agent: f\.agent\.trim\(\), environment: f\.environment\.trim\(\), vaults: f\.vaults\.trim\(\), cap: f\.cap\.trim\(\) \}\)/);
  assert.match(panel, /type: 'password'/);
  assert.match(panel, /cloudGroup\(\)/);
  // Its ids are copied one at a time from the Console, and the panel closes each time it loses focus: the form and
  // what's typed in it must still be there when the panel comes back.
  assert.match(panel, /__panelShut = \(\) => \{\n(?:\s*\/\/.*\n)*\s*disarm\(\); if \(ui\.key !== CLOUD\) ui\.key = null;/, 'closing the panel keeps the cloud agent form open');
  assert.match(rust, /"panel_cloudagent"/);
  // Saved: the sidecar says so and the form closes (it no longer closes with the panel), showing the row again.
  assert.match(side, /panelNote\(`Saved\. The cloud agent[^\n]*\n\s*if \(panelOpen\) send\(\{ type: 'panel', msg: \{ kind: 'cloudsaved' \} \}\);/, 'a save that worked is announced');
  assert.match(panel, /m\.kind === 'cloudsaved'\) \{ if \(ui\.key === CLOUD\) closeKey\(\); \}/, 'and closes the form');
}

// ---------- regressions found by the verifier ----------
// An ask already answered isn't asked again when the history is read back (after a restart, or a new run).
{
  const c = fakeClient({ history: [{ id: 'q1', type: 'user.message' }, { id: 'q2', type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' }, { id: 'q3', type: 'session.status_idle', stop_reason: { type: 'requires_action' } }, { id: 'q4', type: 'user.tool_confirmation', tool_use_id: 'q2', result: 'allow' }, { id: 'q5', type: 'session.status_running' }] });
  const child = cloudRun({ settings, dir: tmp('answered'), session: 'sesn_9', client: c, timers: false, finish: (text) => ({ text }) });
  const got = collect(child);
  await until(() => c.calls.includes('list'));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!got.some((m) => m.t === 'ask'), 'no stale question');
  c.push({ id: 'q6', type: 'agent.message', content: [{ type: 'text', text: 'Ran it.' }] }, { id: 'q7', type: 'session.status_idle', stop_reason: { type: 'end_turn' } });
  await until(() => child.closed);
  assert.equal(got.find((m) => m.t === 'finish').result.text, 'Ran it.');
  // Still open after a restart: asked once; answered somewhere else meanwhile: the question goes away.
  const c2 = fakeClient({ history: [{ id: 'w1', type: 'user.message' }, { id: 'w2', type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' }, { id: 'w3', type: 'session.status_idle', stop_reason: { type: 'requires_action' } }] });
  const child2 = cloudRun({ settings, dir: tmp('open'), session: 'sesn_9', client: c2, timers: false, finish: () => ({}) });
  const got2 = collect(child2);
  await until(() => got2.some((m) => m.t === 'ask'));
  assert.deepEqual(got2.filter((m) => m.t === 'ask').map((m) => m.id), ['w2']);
  c2.push({ id: 'w4', type: 'user.tool_confirmation', tool_use_id: 'w2', result: 'allow' });
  await until(() => got2.some((m) => m.t === 'ask_cancel'));
  assert.deepEqual(got2.find((m) => m.t === 'ask_cancel'), { t: 'ask_cancel', id: 'w2' });
  child2.detach();
}
// Carrying on in a session: the earlier turn's end isn't taken as this one's.
{
  const c = fakeClient({ history: [{ id: 'o1', type: 'user.message', content: [{ type: 'text', text: 'First' }] }, { id: 'o2', type: 'agent.message', content: [{ type: 'text', text: 'Old answer' }] }, { id: 'o3', type: 'session.status_idle', stop_reason: { type: 'end_turn' } }],
    onSend: turn('New answer') });
  const child = cloudRun({ settings, dir: tmp('again'), session: 'sesn_9', text: 'And now?', client: c, timers: false, finish: (text) => ({ text }) });
  const got = collect(child);
  await until(() => child.closed);
  assert.equal(got.find((m) => m.t === 'finish').result.text, 'New answer');
}
// The task not sent yet: a dropped connection sends it again (once); a refused one fails with the reason.
{
  let n = 0;
  const c = fakeClient({ onSend: turn('Done.'), failSend: (events) => (events[0].type === 'user.message' && n++ === 0 ? Object.assign(new Error('overloaded'), { status: 529 }) : null) });
  const child = cloudRun({ settings, dir: tmp('resend'), text: 'Do it', client: c, timers: false, finish: (text) => ({ text }) });
  const got = collect(child);
  await until(() => child.closed, 8000);
  assert.equal(c.sent.filter((e) => e.type === 'user.message').length, 1, 'sent once it went through');
  assert.equal(got.find((m) => m.t === 'finish')?.result.text, 'Done.');
  const c2 = fakeClient({ failSend: () => Object.assign(new Error('messages: text too long'), { status: 400 }) });
  const child2 = cloudRun({ settings, dir: tmp('refused'), text: 'Do it', client: c2, timers: false, finish: () => ({}) });
  const got2 = collect(child2);
  await until(() => child2.closed);
  assert.deepEqual(got2.at(-1), { t: 'end', ok: false, error: 'The cloud agent refused the task: messages: text too long' });
}
// In the manager: a long answer never replaces a file the cloud agent made with the same name; a waiting cloud agent
// takes an answer before more words.
{
  const home = tmp('regr'), root = path.join(home, 'Jarvis');
  let client = fakeClient({ onSend: turn(`Top line.\n${'y'.repeat(1500)}`), files: [{ id: 'f9', filename: 'answer.md', size_bytes: 9, body: 'CLOUDFILE' }] });
  const mgr = createAgents({ fork: () => { throw new Error('no fork'); }, ui: () => {}, config: { model: async () => ({}), allowActions: () => true, cloud: async () => settings }, root, userName: 'Ken', runner: '/x', safety: { checkRead, checkWrite, checkOpen, checkLink }, home,
    cloud: (o) => cloudRun({ ...o, client, timers: false }) });
  const a = await mgr.start({ type: 'cloud', title: 'Answer file', brief: 'Write it up' });
  await until(() => a.state === 'done');
  assert.equal(fs.readFileSync(path.join(a.dir, 'files', 'answer.md'), 'utf8'), 'CLOUDFILE', 'its own file is kept');
  assert.match(fs.readFileSync(path.join(a.dir, 'files', 'answer 2.md'), 'utf8'), /^Top line\./);
  assert.deepEqual(a.result.files.map((f) => f.rel).sort(), ['files/answer 2.md', 'files/answer.md']);
  assert.match(a.result.report, /files\/answer 2\.md\)$/);

  client = fakeClient({ onSend: (events, cl) => { if (events[0].type === 'user.message' && cl.sent.length === 1) cl.push({ id: 'z1', type: 'agent.tool_use', name: 'bash', evaluated_permission: 'ask' }, { id: 'z2', type: 'session.status_idle', stop_reason: { type: 'requires_action' } }); } });
  const b = await mgr.start({ type: 'cloud', title: 'Waits', brief: 'Clean up' });
  await until(() => b.state === 'waiting');
  await assert.rejects(mgr.steer(b.id, 'also do X'), /is waiting for Ken's yes on "The cloud agent wants to use bash\. Allow it\?": answer that first/);
  assert.equal(client.sent.filter((e) => e.type === 'user.message').length, 1, 'nothing sent that it would refuse');
  mgr.answer(b.id, true);
  await until(() => client.sent.some((e) => e.type === 'user.tool_confirmation'));
  assert.equal(b.state, 'working');
  mgr.stopAll();
}

console.log('cloud agents tests: passed');

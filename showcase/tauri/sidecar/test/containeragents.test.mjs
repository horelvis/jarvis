// Container agents in the agent manager (agents.mjs): the type, its settings, its result, continuing its Claude Code
// session, and the other types unchanged. With containerRun on a fake docker and spawn: no Docker needed. Run: npm test
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { AGENT_TYPES, DEFAULT_RETURNS, createAgents, toolsFor } from '../agents.mjs';
import { containerRun } from '../containerrun.mjs';
import { checkLink, checkOpen, checkRead, checkWrite } from '../safety.mjs';

// Claude Code keeps a session in .claude/projects/<cwd>/<id>.jsonl; the fakes write it there as the real one does.
const agentDirOf = (args) => args.find((v) => v.endsWith(':/agent:ro')).slice(0, -':/agent:ro'.length);
const writeSession = (args) => {
  const id = args[args.indexOf('--session-id') + 1] ?? args[args.indexOf('--resume') + 1];
  const d = path.join(agentDirOf(args), '.claude', 'projects', '-agent-work');
  fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${id}.jsonl`), '{}\n');
};
const until = async (ok, ms = 5000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 10)); };
assert.ok(AGENT_TYPES.includes('container'));
assert.equal(DEFAULT_RETURNS.container, 'answer');
assert.deepEqual(toolsFor('container', [{ name: 'run_command' }, { name: 'write_file' }]), [], "it runs Claude Code's own tools in its container, none of Jarvis's");

// A fake `docker run` that answers each turn with a message (and, when asked, writes a file in files/), and records
// every turn's arguments and brief. hold: the turn keeps running until finished by hand.
const turns = [];
let reply = 'Done.', write = null, hold = false;
const spawn = (bin, args) => {
  const p = new EventEmitter();
  Object.assign(p, { args, input: '', stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
  p.stdin.on('data', (c) => { p.input += c; });
  p.finish = () => { p.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply })}\n`); p.stdout.end(); p.stderr.end(); setImmediate(() => p.emit('close', 0)); };
  turns.push(p);
  setImmediate(() => {
    writeSession(args);
    p.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working on it' }] } })}\n`);
    if (write) fs.writeFileSync(path.join(agentDirOf(args), write), 'made');
    if (!hold) p.finish();
  });
  return p;
};
const dockerCalls = [];
const docker = async (args) => { dockerCalls.push(args); return args[0] === 'version' ? { code: 0, stdout: '27\n', stderr: '' } : { code: 0, stdout: '', stderr: '' }; };
const host = { ensureFor: async () => 'jarvis-agent:test' };

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-containeragents-')));
const root = path.join(home, 'Jarvis');
let ready = { host, docker, proxy: { secret: 'k' } }, allow = false;
const forks = [], events = [];
const fork = () => { const c = new EventEmitter(); Object.assign(c, { connected: true, sent: [], send(m) { c.sent.push(m); }, kill() { setImmediate(() => c.emit('close', null, 'SIGTERM')); } }); forks.push(c); return c; };
const config = { model: async () => ({ provider: 'anthropic', model: 'm1', route: 'api' }), allowActions: () => allow, container: async () => ready, image: () => null, open: async () => {}, reveal: async () => {} };
const mgr = createAgents({ fork, ui: (m) => events.push(m.e), config, root, userName: 'Ken', runner: '/x/agentrun.mjs', safety: { checkRead, checkWrite, checkOpen, checkLink }, home,
  container: (o) => containerRun({ ...o, spawn }) });

// It starts with no local process and with file edits off (it only touches its own folder); what it gets goes in inputs/.
fs.writeFileSync(path.join(home, 'sales.csv'), 'q1,10');
write = 'files/report.md'; reply = 'Sales grew 10% in Q1.\nThe report is in files/report.md.';
const a = await mgr.start({ type: 'container', title: 'Sales report', brief: 'Write the Q1 sales report.', inputs: ['~/sales.csv'] });
assert.equal(forks.length, 0, 'no agent process');
assert.deepEqual(a.model, { provider: 'anthropic', model: 'claude-code', route: 'container' });
await until(() => a.state === 'done');
assert.equal(a.state, 'done');
assert.ok(fs.existsSync(path.join(a.dir, 'inputs', 'sales.csv')), 'its inputs are copied in');
const t1 = turns[0];
assert.match(t1.input, /Write the Q1 sales report\.[^]*They sent: inputs\/sales\.csv/);
assert.equal(t1.args[t1.args.indexOf('--session-id') + 1], a.container.session, 'a session of its own');
assert.match(a.container.session, /^[0-9a-f-]{36}$/);
assert.equal(a.result.outcome, 'Sales grew 10% in Q1.');
assert.match(a.result.report, /^Sales grew 10% in Q1\.\nThe report is in files\/report\.md\.$/);
assert.deepEqual(a.result.files.map((f) => f.rel), ['files/report.md'], 'what it made in files/ is its result');
assert.ok(mgr.news().some((n) => n.id === a.id), 'news for the chat');

// Carrying on: the same Claude Code session, resumed, with only the new words.
write = null; reply = 'Added the Q2 forecast.';
await mgr.steer(a.id, 'Add a Q2 forecast');
await until(() => a.state === 'done' && a.runs === 2);
const t2 = turns.at(-1);
assert.equal(t2.args[t2.args.indexOf('--resume') + 1], a.container.session);
assert.ok(!t2.args.includes('--session-id'));
assert.match(t2.input, /Add a Q2 forecast/);
assert.doesNotMatch(t2.input, /Earlier runs/, 'its session remembers; no history pasted in');

// Mid-turn words can't reach it: a plain reason, nothing lost silently.
hold = true;
const b = await mgr.start({ type: 'container', title: 'Long job', brief: 'Tidy the data.' });
await until(() => turns.length === 3);
await assert.rejects(mgr.steer(b.id, 'also chart it'), /is still working in its container and can't take more words mid-turn/);
// Its own cap: 2 at once, apart from the other agents.
const c = await mgr.start({ type: 'container', title: 'Second', brief: 'Something else.' });
await assert.rejects(mgr.start({ type: 'container', title: 'Third', brief: 'One more.' }), /2 container agents are already working, and 2 at once is the most/);
// Jarvis closing stops them, and their containers are removed.
mgr.stopAll();
await until(() => b.state === 'stopped' && c.state === 'stopped');
for (const x of [b, c]) {
  const p = turns.find((t) => t.input.includes(x === b ? 'Tidy the data.' : 'Something else.'));
  assert.ok(dockerCalls.some((d) => d.join(' ') === `rm -f ${p.args[p.args.indexOf('--name') + 1]}`), `${x.title}'s container removed`);
}
hold = false;

// Not set up (no token, or Docker down): a plain reason, and no agent.
ready = { error: "no Claude token is saved for container agents (Settings → Agents → Container agents: run `claude setup-token` and paste it)" };
const mgr2 = createAgents({ fork, ui: () => {}, config, root, userName: 'Ken', runner: '/x', safety: { checkRead, checkWrite, checkOpen, checkLink }, home, container: (o) => containerRun({ ...o, spawn }) });
await assert.rejects(mgr2.start({ type: 'container', title: 'X', brief: 'y' }), /Can't start a container agent: no Claude token is saved for container agents[^]*Tell Ken\./);

// The other types are as before: a process of their own, and file edits needed.
await assert.rejects(mgr2.start({ type: 'maker', title: 'Page', brief: 'Make a page' }), /File edits and commands are switched off/);
allow = true;
await mgr2.start({ type: 'maker', title: 'Page', brief: 'Make a page' });
assert.equal(forks.length, 1);
mgr2.stopAll();

// The wiring: the token in the secret store under its own name (never in settings), the proxy on 127.0.0.1 only, the
// panel's form, and its page message allowed through the shell.
{
  const src = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const side = src('../sidekick.mjs'), panel = src('../../../panel/panel.js'), rust = src('../../src-tauri/src/main.rs');
  assert.match(side, /const CONTAINER_SECRET = 'claude-container';/);
  assert.match(side, /await secrets\.set\(CONTAINER_SECRET, key\); config\.containerKeySaved = true;/);
  assert.match(side, /\^sk-ant-oat01-/, 'only a token that looks like one');
  assert.match(side, /await proxy\.listen\('127\.0\.0\.1'\)/, 'the proxy listens on this computer only');
  assert.match(side, /const secret = randomBytes\(32\)\.toString\('hex'\);/, 'a fresh key for the placeholders each start');
  assert.match(side, /container: containerNow,/);
  assert.match(side, /containerAgent: \{ key: !!config\.containerKeySaved \}/, 'the panel only learns whether one is saved');
  assert.match(side, /id === 'containerkey_remove'\) containerKeyRemove\(\)/);
  assert.match(side, /m\.type === 'panel_containerkey'\) containerKeySave\(m\)/);
  assert.match(panel, /send\(\{ type: 'panel_containerkey', key: v \}\)/);
  assert.match(panel, /containerGroup\(\)/);
  assert.match(rust, /"panel_containerkey"/);
}

// Regressions from the verifier.
// B1: a follow-up resumes the session only once Claude Code has written it: a first turn stopped before then (the
// file comes up to half a second after it starts) starts the same id fresh, and once the file is there it's resumed.
// Either way, never the call Claude Code refuses ("already in use", or "No conversation found").
{
  let writes = false, done = false;
  const turns2 = [];
  const spawn2 = (bin, args) => {
    const p = new EventEmitter();
    Object.assign(p, { args, input: '', stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    p.stdin.on('data', (c) => { p.input += c; });
    p.finish = () => { if (done) p.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done.' })}\n`); p.stdout.end(); p.stderr.end(); setImmediate(() => p.emit('close', done ? 0 : 137)); };
    turns2.push(p);
    setImmediate(() => { p.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'x' })}\n`); if (writes) writeSession(args); if (done) p.finish(); });
    return p;
  };
  ready = { host, docker, proxy: { secret: 'k' } };
  const mgr3 = createAgents({ fork, ui: () => {}, config, root, userName: 'Ken', runner: '/x', safety: { checkRead, checkWrite, checkOpen, checkLink }, home, container: (o) => containerRun({ ...o, spawn: spawn2 }) });
  // Stopped once Claude Code's init line was read (50 ms after it starts), as the verifier did.
  const cut = async (d) => { await until(() => turns2.length && turns2.at(-1).args); await new Promise((r) => setTimeout(r, 50)); mgr3.stop(d.id); turns2.at(-1).finish(); await until(() => d.state === 'stopped'); };
  // Stopped before its session was written: the next turn starts the same id fresh.
  const d = await mgr3.start({ type: 'container', title: 'Cut short', brief: 'Start something' });
  await cut(d);
  await mgr3.start({ type: 'container', title: 'Cut short', brief: 'Try again', continue: d.id });
  await cut(d);
  let t = turns2.at(-1);
  assert.equal(t.args[t.args.indexOf('--session-id') + 1], d.container.session, 'no session file yet: the same id, fresh');
  assert.ok(!t.args.includes('--resume'));
  // Stopped once it was written (continued with the wrong type by mistake: its own type wins): resumed.
  writes = true;
  await mgr3.start({ type: 'container', title: 'Cut short', brief: 'Once more', continue: d.id });
  await cut(d);
  writes = false; done = true;
  await mgr3.start({ type: 'maker', title: 'Cut short', brief: 'Carry on', continue: d.id });
  await until(() => d.state === 'done');
  t = turns2.at(-1);
  assert.equal(t.args[t.args.indexOf('--resume') + 1], d.container.session, 'its session file is there: resumed');
  assert.ok(!t.args.includes('--session-id'));
  mgr3.stopAll();
}
console.log('container agents tests: passed');

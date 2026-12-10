// The panel's Agents tab (Abilities): the list the sidecar sends (working and waiting first, then the rest, newest
// first, removed ones left out), Remove (off the list, folder kept), the menu ids the tab sends and what they call,
// and the tab itself in the real panel (linkedom + node:vm, the browser preview's sample data). Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { AGENT_STATE_LABELS, createAgents, panelAgents } from '../agents.mjs';

// ---- the list: shape and order
const H = 3600_000;
const list = [
  { id: 'a01', title: 'Old page', type: 'maker', state: 'done', started: 1 * H, ended: 2 * H, brief: 'secret brief text' },
  { id: 'a02', title: 'Flights', type: 'researcher', state: 'working', started: 5 * H, subLabel: 'Scout' },
  { id: 'a03', title: 'Tidy', type: 'organizer', state: 'waiting', started: 7 * H, ask: { question: 'Move 4 files?' } },
  { id: 'a04', title: 'Broken', type: 'maker', state: 'failed', started: 3 * H, ended: 6 * H, reason: 'It crashed' },
  { id: 'a05', title: 'Gone', type: 'maker', state: 'done', started: 8 * H, ended: 9 * H, hidden: true },
  { id: 'a06', title: 'Halted', type: 'maker', state: 'stopped', started: 4 * H, ended: 4.5 * H },
];
const rows = panelAgents(list);
assert.deepEqual(rows.map((r) => r.id), ['a03', 'a02', 'a04', 'a06', 'a01'], 'working/waiting first (newest first), then the rest by when they ended, removed ones left out');
assert.deepEqual(rows[1], { id: 'a02', title: 'Flights', state: 'working', label: 'Working', started: 5 * H, sub: 'Scout', live: true });
assert.equal(rows[0].label, 'Waiting for your yes');
assert.equal(rows[0].live, true);
assert.deepEqual(rows.map((r) => r.label).slice(2), ['Failed', 'Stopped', 'Done']);
assert.equal(rows[4].sub, null, 'no specialist when it was not a subagent');
assert.ok(!JSON.stringify(rows).includes('secret brief'), 'never the brief');
assert.deepEqual(AGENT_STATE_LABELS, { working: 'Working', waiting: 'Waiting for your yes', done: 'Done', failed: 'Failed', stopped: 'Stopped' });

// ---- Remove: off the panel's list (kept off after a restart), its folder and files stay; a working one can't be removed
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-panelagents-'));
  const root = path.join(home, 'Jarvis'), dir = path.join(root, 'Agents', '2026-11-13 Woof page');
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'files', 'index.html'), '<h1>Woof</h1>');
  fs.writeFileSync(path.join(dir, '.agent.json'), JSON.stringify({ id: 'a7x', title: 'Woof page', type: 'maker', state: 'done', started: 1, ended: 2, workMs: 0, runs: 1 }));
  const mk = () => createAgents({ fork: () => { throw new Error('no runs here'); }, ui: () => {}, config: { allowActions: () => true }, root, runner: '/x/agentrun.mjs', safety: {}, home, now: () => 3 });
  const mgr = mk();
  await mgr.loaded;
  assert.deepEqual(mgr.panelList().map((a) => a.id), ['a7x']);
  assert.equal(await mgr.remove('a7x'), true);
  assert.deepEqual(mgr.panelList(), [], 'gone from the list');
  assert.ok(fs.existsSync(path.join(dir, 'files', 'index.html')), 'its folder and files are kept');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.agent.json'), 'utf8')).hidden, true, 'remembered');
  const again = mk();
  await again.loaded;
  assert.deepEqual(again.panelList(), [], 'still off the list after a restart');
  assert.ok(again.get('a7x'), 'but still known (follow-ups, agent_report)');
  assert.equal(await mgr.remove('nope'), false);
  mgr.stopAll(); again.stopAll();
  // Asked to carry on (send_agent's continue), a removed agent is back on the list: it's working again.
  const child = { on() { return child; }, once() { return child; }, send() {}, kill() {}, connected: true, pid: 1 };
  const live = createAgents({ fork: () => child, ui: () => {}, config: { allowActions: () => true, model: async () => ({ provider: 'anthropic', model: 'm' }), userWords: () => '' }, root, runner: '/x/agentrun.mjs', safety: {}, home, now: () => 4 });
  await live.loaded;
  assert.deepEqual(live.panelList(), [], 'removed before it carries on');
  await live.start({ type: 'maker', brief: 'Make the logo bigger.', continue: 'a7x' });
  assert.deepEqual(live.panelList().map((a) => a.id), ['a7x'], 'carrying on brings it back to the list');
  live.stopAll();
  fs.rmSync(home, { recursive: true, force: true });
}

// ---- the sidecar: panel state and the tab's menu ids
// Line endings as git checks them out on Windows (CRLF) don't change what the source says.
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const side = read('../sidekick.mjs');
assert.match(side, /agents: agents\.panelList\(\)/, 'the panel state carries the agents list');
const handler = side.match(/else if \(\/\^agent:\(folder\|report\|stop\|remove\):[^\n]*\n([^]*?)\n  \}\n/);
assert.ok(handler, 'a menu id handler for agent:folder|report|stop|remove:<id>');
const body = handler[0];
assert.match(body, /agents\.openFolder\(\w+, \{ files: true \}\)/, 'Open folder opens its own folder');
assert.match(body, /agents\.report\(\w+\)/, 'Report reads agent_report');
assert.match(body, /kind: 'agent_report'/, 'and sends it to the panel');
assert.match(body, /agents\.stop\(\w+\)/, 'Stop stops it');
assert.match(body, /agents\.remove\(\w+\)/, 'Remove takes it off the list');
assert.match(side, /id === 'askagent'\) await typeToAsk\(\{ value: 'Send an agent to ' \}\)/, 'New agent opens the ask field prefilled');
// The tab stays live: the agents' own events refresh the panel when one changes state.
assert.match(side, /ui: agentsUi/, 'agents get a ui that refreshes the panel');
assert.match(side, /const agentsUi = [^\n]*panel\(\)/);

// ---- the tab in the real panel
const ROOT = new URL('../../../panel/', import.meta.url);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const html = fs.readFileSync(new URL('index.html', ROOT), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const w = parseHTML(html);
const noop = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : noop), apply: () => noop, construct: () => noop });
// Jarvis.t as the page helper (jarvis/i18n.js) has it, in English: the text with its {placeholders} filled. The rest of
// Jarvis is a no-op.
const enT = (s, v) => (v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? String(v[k]) : m)) : String(s));
const jarvis = new Proxy(noop, { get: (o, k) => (k === 't' ? enT : noop) });
const sent = [];
const capture = (...a) => { const s = a.map(String).join(' '); const m = s.match(/^\[preview\] would send (.*)$/); if (m) sent.push(JSON.parse(m[1])); };
const page = {
  matchMedia: () => ({ matches: true, addEventListener() {} }), innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, Jarvis: jarvis,
  requestAnimationFrame: () => 0, cancelAnimationFrame() {}, performance, Date, Math, JSON, Promise, Map, Set, setTimeout, clearTimeout, setInterval, clearInterval, URLSearchParams,
  location: { search: '?tab=abilities&atab=agents' }, navigator: { platform: 'MacIntel', userAgent: 'Macintosh' },
  console: { log: capture, info() {}, warn() {}, error() {}, debug() {} },
  fetch: () => Promise.resolve({ json: () => ({ updates: [] }) }), CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
  getComputedStyle: () => ({ rowGap: '0', getPropertyValue: () => '' }),
  document: w.document,
};
for (const k of ['Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'Node', 'HTMLElement']) if (k in w.window) page[k] = w.window[k];
page.window = page; page.self = page;
page.addEventListener = () => {}; page.removeEventListener = () => {};
w.window.HTMLCanvasElement.prototype.getContext = () => noop;
w.window.HTMLElement.prototype.focus = function () {};
w.window.HTMLElement.prototype.getClientRects = () => [];
w.window.HTMLElement.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, width: 10, height: 10, right: 10, bottom: 10 });
w.window.HTMLElement.prototype.animate = () => ({ finished: Promise.resolve(), cancel() {} });
vm.runInContext(fs.readFileSync(new URL('panel.js', ROOT), 'utf8'), vm.createContext(page));
// The preview's sample state goes out on a timer: keep a copy, to send it again with changes.
let sample = null;
const real = page.__panel;
page.__panel = (m) => { if (m.kind === 'state' && !sample) sample = JSON.parse(JSON.stringify(m.state)); return real(m); };
const stateOf = () => JSON.parse(JSON.stringify(sample));
await tick(20);
const $ = (q) => w.document.querySelector(q);
const click = (q) => { const n = $(q); assert.ok(n, `${q} is there`); n.dispatchEvent(new page.Event('click')); };
const pane = () => $('#pane-abilities');

assert.ok($('#tab-agents'), 'an Agents tab in Abilities');
assert.equal($('#tab-agents').getAttribute('aria-selected'), 'true', 'open');
const txt = pane().textContent;
assert.match(txt, /Waiting for your yes/);
assert.match(txt, /Scout/, 'the specialist that did it');
assert.ok($('[data-k="agent:folder:a1b"]') && $('[data-k="agent:report:a1b"]') && $('[data-k="agent:remove:a1b"]'), 'Open folder, Report and Remove on a finished one');
assert.ok(!$('[data-k="agent:stop:a1b"]'), 'no Stop on a finished one');
assert.ok($('[data-k="agent:stop:a2c"]'), 'Stop on a working one');
assert.ok(!$('[data-k="agent:remove:a2c"]'), 'no Remove while it works');
// The Agents tab is the list alone, fitted to the page; New agent and a link to where the cloud agent and container
// agents are set up (Model, Cloud & Docker) sit in its footer.
assert.ok(pane().classList.contains('paged'), 'the list fills the page, a page at a time');
assert.ok(!/Cloud agent|Container agents/.test(pane().textContent), 'their setup is not on this page');
assert.ok($('.pfoot [data-k="askagent"]') && $('.pfoot [data-k="agents-runners"]'), 'New agent and the link in the footer');
click('[data-k="agents-runners"]');
await tick(5);
assert.equal($('#tab-runners')?.getAttribute('aria-selected'), 'true', 'the link opens Model on Cloud & Docker');
assert.match($('#pane-model').textContent, /Cloud agent/);
assert.match($('#pane-model').textContent, /Container agents/);
click('.navi[data-page="abilities"]');
await tick(5);
// Allow file edits & commands is off in the preview: the notice, with a link to General.
assert.match(txt, /Agents need Allow file edits & commands/);
click('[data-k="agents-general"]');
await tick(5);
assert.equal($('#pane-general').hidden, false, 'the link opens the General page');
assert.equal(pane().hidden, true);

// Back to the tab: New agent prefills the ask field; Report asks for it, and shows it under the row.
page.__panel({ kind: 'state', state: { ...stateOf(), tab: 'agents' } });
await tick(5);
click('[data-k="askagent"]');
assert.deepEqual(sent.at(-1), { type: 'menu', id: 'askagent' });
click('[data-k="agent:report:a1b"]');
assert.deepEqual(sent.at(-1), { type: 'menu', id: 'agent:report:a1b' });
page.__panel({ kind: 'agent_report', id: 'a1b', text: 'a1b "Woof page" (maker): done.\nAsked: a dog page\nFiles:\nfiles/index.html' });
await tick(5);
assert.match($('.agent-report')?.textContent ?? '', /Asked: a dog page[^]*files\/index\.html/, 'the report shows under its row');
click('[data-k="agent:report:a1b"]');
await tick(5);
assert.ok(!$('.agent-report'), 'Report again folds it away');
// Open folder goes straight out; Remove asks first.
click('[data-k="agent:folder:a1b"]');
assert.deepEqual(sent.at(-1), { type: 'menu', id: 'agent:folder:a1b' });
click('[data-k="agent:remove:a1b"]');
assert.notDeepEqual(sent.at(-1), { type: 'menu', id: 'agent:remove:a1b' }, 'Remove asks first');
click('[data-k="agent:remove:a1b"]');
await tick(260);
assert.deepEqual(sent.at(-1), { type: 'menu', id: 'agent:remove:a1b' }, 'Confirm removes it');
// With file edits on, no notice.
page.__panel({ kind: 'state', state: { ...stateOf(), actions: true, tab: 'agents' } });
await tick(5);
assert.doesNotMatch(pane().textContent, /Agents need Allow/);
// None yet.
page.__panel({ kind: 'state', state: { ...stateOf(), agents: [], actions: true, tab: 'agents' } });
await tick(5);
assert.match(pane().textContent, /No agents yet/);
console.log('panel agents tests: passed');
process.exit(0); // the page's own timers would keep it running


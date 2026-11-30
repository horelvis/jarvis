// Protected apps (hands-off: terminals, editors with a terminal, password managers) at the level the user picked:
// Strict never acts in them, Confirm asks (once, this session, always, or no), Free lets the hands in. The fake
// helper refuses like the real ones unless the act plan's allow list names the app. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GRANT_CHOICES, allowList, grantFrom } from '../handsgate.mjs';

// What the answer chips mean, and which apps each level lets the helper act in.
assert.deepEqual(GRANT_CHOICES('Terminal'), ['Allow once', 'This session', 'Always for Terminal', "Don't allow"]);
assert.equal(grantFrom('yes'), 'once');
assert.equal(grantFrom('choice:1'), 'session');
assert.equal(grantFrom('choice:2'), 'always');
for (const no of [null, undefined, '', 'no', 'choice:3', 'choice:9']) assert.equal(grantFrom(no), null, `${no} denies`);
assert.deepEqual(allowList({ level: 'strict', session: ['a'], always: ['b'] }), []);
assert.deepEqual(allowList({ level: 'confirm', session: ['a', 'b'], always: ['b', 'c'] }), ['a', 'b', 'c']);
assert.deepEqual(allowList({ level: 'free' }), ['*']);
assert.deepEqual(allowList({}), [], 'no level is Strict');
assert.deepEqual(allowList({ level: 'nonsense', always: ['a'] }), [], 'an unknown level is Strict');

if (!['darwin', 'win32'].includes(process.platform)) { console.log('hands gate tests: passed (pure part; tools need macOS or Windows)'); process.exit(0); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-handsgate-test-'));
const log = path.join(dir, 'calls.jsonl'), fake = path.join(dir, 'hands.mjs');
fs.writeFileSync(fake, `import fs from 'node:fs'; const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
const win = { id: 7, app: 'Terminal', title: 'zsh', bounds: [0, 0, 800, 600] };
let o = { ok: true, window: win };
if (a[0] === 'act') {
  const p = JSON.parse(a[1]), ok = (p.allow ?? []).some((x) => x === '*' || x === 'com.apple.Terminal');
  const handsOff = { id: 'com.apple.Terminal', name: 'Terminal' };
  // OcrApp: the helper finds no "Foo" (a canvas page); the click read off the screen then lands on Terminal.
  if (p.app === 'OcrApp' && p.steps.some((s) => s.do === 'click_text')) o = { ok: false, error: 'Step 2: no visible text "Foo" in the window.', done: ['type'] };
  else if (ok) o = { ok: true, done: p.steps.map((s) => s.do), window: win };
  else if (p.steps[0]?.do === 'click_at') o = { ok: false, error: 'Blocked for safety: that spot is on Terminal, and I never click in it.', done: [], handsOff };
  else if (p.app === 'MidTerm') o = { ok: false, error: 'Blocked for safety: Terminal came to the front, and I never type or click in it.', done: ['click'], handsOff };
  else o = { ok: false, error: 'Blocked for safety: I can point at things in Terminal, but I never type or click in it. Show the user where to click instead.', handsOff };
}
if (a[0] === 'ocr-find') o = { ok: true, matches: [{ text: 'Foo', bounds: [10, 10, 20, 10] }] };
console.log(JSON.stringify(o));
`);
process.env.JARVIS_HANDS = fake;
const { createTools } = await import('../tools.mjs');
const noop = async () => {};
const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c[0] === 'act').map((c) => JSON.parse(c[1]));
const ctx = { toolCallId: 't1' };
// A tools set at a level, with the user's answers queued; returns what it asked and what it granted.
function setup(level, answers = [], { skip = false, session = [], always = [] } = {}) {
  const asked = [], granted = [];
  const pol = { level, session: [...session], always: [...always] };
  const { tools } = createTools({
    allowActions: () => true, skipAllow: () => skip, ui: () => {}, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test',
    ask: async (o) => { asked.push(o); return answers.shift() ?? null; },
    handsPolicy: () => pol,
    onGrant: (id, name, scope) => { granted.push([id, name, scope]); if (scope === 'session') pol.session.push(id); if (scope === 'always') pol.always.push(id); },
  });
  const act = (app = 'Terminal') => tools.find((t) => t.name === 'act_in_app').execute({ target: app, steps: [{ do: 'type', text: 'ls' }] }, ctx);
  return { act, asked, granted };
}
const reset = () => fs.writeFileSync(log, '');

// Strict (the default): refused as before, nothing asked, no allow list sent.
{
  reset();
  const s = setup('strict');
  await assert.rejects(s.act(), /Blocked for safety: I can point at things in Terminal/);
  assert.equal(s.asked.length, 0, 'Strict never asks');
  assert.equal(calls().length, 1);
  assert.equal(calls()[0].allow, undefined, 'Strict sends no allow list, so the helper acts as before');
}
// Confirm: one ask with four choices naming the app; Allow once runs it now and asks again next time.
{
  reset();
  const s = setup('confirm', ['yes', 'yes']);
  assert.match(await s.act(), /In Terminal: type/);
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.asked[0].choices, GRANT_CHOICES('Terminal'));
  assert.match(s.asked[0].placeholder, /Terminal/);
  assert.deepEqual(calls().map((p) => p.allow ?? []), [[], ['com.apple.Terminal']], 'refused, then run with the app allowed');
  assert.deepEqual(s.granted, [], 'once is not remembered');
  await s.act();
  assert.equal(s.asked.length, 2, 'once asks again the next time');
}
// This session: remembered, so the next plan carries the app and nothing is asked.
{
  reset();
  const s = setup('confirm', ['choice:1']);
  await s.act();
  assert.deepEqual(s.granted, [['com.apple.Terminal', 'Terminal', 'session']]);
  await s.act();
  assert.equal(s.asked.length, 1, 'no second ask in the same session');
  assert.deepEqual(calls().at(-1).allow, ['com.apple.Terminal']);
}
// Always: handed to the sidecar to keep.
{
  reset();
  const s = setup('confirm', ['choice:2']);
  await s.act();
  assert.deepEqual(s.granted, [['com.apple.Terminal', 'Terminal', 'always']]);
}
// Don't allow, or no answer: refused as in Strict.
for (const answer of [null, 'choice:3']) {
  reset();
  const s = setup('confirm', [answer]);
  await assert.rejects(s.act(), /Blocked for safety/);
  assert.equal(calls().length, 1, 'not run again');
  assert.deepEqual(s.granted, []);
}
// A protected app that came up partway: allowed for next time, but the plan isn't run again (steps already ran).
{
  reset();
  const s = setup('confirm', ['choice:1']);
  await assert.rejects(s.act('MidTerm'), (e) => /Terminal/.test(e.message) && /allowed/.test(e.message) && /click/.test(e.message) && e.partial === true);
  assert.equal(calls().length, 1, 'steps that ran are not repeated');
  assert.deepEqual(s.granted, [['com.apple.Terminal', 'Terminal', 'session']]);
}
// Allow once partway: the model is told to run the rest, and that next plan has the app allowed, without a second ask.
{
  reset();
  const s = setup('confirm', ['yes']);
  await assert.rejects(s.act('MidTerm'), /just this once/);
  assert.match(await s.act(), /In Terminal/);
  assert.equal(s.asked.length, 1, 'the once answer covers the follow-up plan');
  assert.deepEqual(calls().map((p) => p.allow ?? []), [[], ['com.apple.Terminal']]);
  await assert.rejects(s.act(), /Blocked for safety/, 'and only that plan');
  assert.equal(s.asked.length, 2);
}
// A refusal in the click read off the screen (OCR fallback), after steps ran: never runs the plan again whole.
{
  reset();
  const s = setup('confirm', ['yes']);
  const { tools } = createTools({ allowActions: () => true, skipAllow: () => false, ui: () => {}, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', ask: async () => 'yes', handsPolicy: () => ({ level: 'confirm' }) });
  await assert.rejects(tools.find((t) => t.name === 'act_in_app').execute({ target: 'OcrApp', steps: [{ do: 'type', text: 'rm' }, { do: 'click_text', text: 'Foo' }] }, ctx), (e) => e.partial === true && /Run only the remaining steps/.test(e.message));
  assert.equal(calls().filter((p) => p.steps.some((x) => x.do === 'type')).length, 1, '"rm" typed once, not again');
  void s;
}
// A "*" kept in the session or always list by hand never turns Ask first into Allowed.
assert.deepEqual(allowList({ level: 'confirm', session: ['*'], always: ['*', 'com.apple.Terminal'] }), ['com.apple.Terminal']);
// Skip Allow prompts (on with file edits and commands): allowed once without asking, as other confirmations are.
{
  reset();
  const s = setup('confirm', [], { skip: true });
  assert.match(await s.act(), /In Terminal/);
  assert.equal(s.asked.length, 0);
}
// Always-allowed apps go in every plan at Confirm, and Free sends "*" and never asks.
{
  reset();
  await setup('confirm', [], { always: ['com.apple.Terminal'] }).act();
  assert.deepEqual(calls()[0].allow, ['com.apple.Terminal']);
  reset();
  const f = setup('free');
  await f.act();
  assert.deepEqual(calls()[0].allow, ['*']);
  assert.equal(f.asked.length, 0, 'Free never asks about apps');
}
// Without a policy (older callers): Strict.
{
  reset();
  const { tools } = createTools({ allowActions: () => true, ui: () => {}, ask: async () => 'yes', openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test' });
  await assert.rejects(tools.find((t) => t.name === 'act_in_app').execute({ target: 'Terminal', steps: [{ do: 'type', text: 'ls' }] }, ctx), /Blocked for safety/);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log('hands gate tests: passed');

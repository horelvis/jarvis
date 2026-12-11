import assert from 'node:assert/strict';
import { openPanel } from './panelharness.mjs';

// The panel's Connect an iPhone (Model, Cloud & Docker, Cloud agent): it asks whose iPhone first, and the sidecar gets what was typed.
let last = null; // the state the page last got, to send it one again
const ready = (s) => (last = { ...s, cloudAgent: { key: true, agent: 'agent_1', environment: 'env_1', vaults: ['vlt_me'], cap: null } });
const QR = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')}`;
const p = await openPanel({ search: '?tab=model&modeltab=runners', state: ready });
p.w.window.HTMLElement.prototype.scrollIntoView = () => {}; // the harness's DOM has none
const button = (text) => p.$$('button, a').find((n) => n.textContent === text);
const type = (id, value) => { const input = p.$(`#${id}`); input.value = value; input.dispatchEvent(new p.page.Event('input')); };
const links = () => p.sent.filter((m) => m.type === 'panel_cloudlink');

// Nothing is asked of the sidecar (and no key leaves the Keychain) until Show code.
p.click(button('Connect an iPhone'));
await p.tick();
assert.deepEqual(links(), []);
assert.ok(p.$('#cloud-agent-for-name') && p.$('#cloud-agent-for-vaults'), 'whose iPhone: a name and their vaults');
assert.equal(p.$('.cloudlink img'), null, 'no code yet');

// Both left empty: your own code, as before.
p.click(button('Show code'));
assert.deepEqual(links().at(-1), { type: 'panel_cloudlink', name: '', vaults: '' });

// Someone else in the house: their name and vault go along, for the code and for its copy as text.
type('cloud-agent-for-name', ' Ana ');
type('cloud-agent-for-vaults', 'vlt_ana');
p.click(button('Show code'));
assert.deepEqual(links().at(-1), { type: 'panel_cloudlink', name: 'Ana', vaults: 'vlt_ana' });
p.page.__panel({ kind: 'cloudlink', image: QR });
await p.tick();
assert.ok(p.$('.cloudlink img'), 'the code is shown');
assert.match(p.$('.cloudlink small').textContent, /^For Ana\. /, 'and says whose it is');
p.click(button('Copy as text'));
assert.deepEqual(links().at(-1), { type: 'panel_cloudlink', name: 'Ana', vaults: 'vlt_ana', copy: true }, 'the copy is the same person\'s code');

// Hiding it forgets who it was for: the next code starts empty.
p.click(button('Hide code'));
await p.tick();
p.click(button('Connect an iPhone'));
await p.tick();
assert.equal(p.$('#cloud-agent-for-name').value, '');
assert.equal(p.$('.cloudlink img'), null);

// Cancelled while the code was being made: the late picture is not shown (its Copy as text would be your own code).
type('cloud-agent-for-name', 'Ana');
p.click(button('Show code'));
p.click(button('Cancel'));
await p.tick();
p.page.__panel({ kind: 'cloudlink', image: QR });
await p.tick();
assert.equal(p.$('.cloudlink img'), null);
assert.ok(button('Connect an iPhone'));

// The Keychain asked before giving the key: its window took the panel's focus and the panel closed, forgetting who the
// code was for. The sidecar held the code and opened the panel again: it is shown, for the person it was asked for.
p.click(button('Connect an iPhone'));
await p.tick();
type('cloud-agent-for-name', 'Ana');
type('cloud-agent-for-vaults', 'vlt_ana');
p.click(button('Show code'));
p.page.__panelShut();
p.page.__panelOpen();
await p.tick();
assert.equal(p.$('.cloudlink img'), null, 'a closed panel keeps no code of its own');
p.page.__panel({ kind: 'state', state: { ...last, tab: 'model' } }); // as the sidecar opens it: on the page it was asked from
await p.tick();
p.page.__panel({ kind: 'cloudlink', image: QR, held: true, name: 'Ana', vaults: 'vlt_ana' });
await p.tick();
assert.ok(p.$('.cloudlink img'), 'the held code is shown');
assert.match(p.$('.cloudlink small').textContent, /^For Ana\. /);
p.click(button('Copy as text'));
assert.deepEqual(links().at(-1), { type: 'panel_cloudlink', name: 'Ana', vaults: 'vlt_ana', copy: true });
// One that was not held is still dropped after a close: nobody is waiting for it.
p.page.__panelShut();
p.page.__panelOpen();
await p.tick();
p.page.__panel({ kind: 'cloudlink', image: QR });
await p.tick();
assert.equal(p.$('.cloudlink img'), null);

console.log('cloudlink panel tests passed');
process.exit(0); // the page's own timers would keep it running

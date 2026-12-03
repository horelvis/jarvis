// The panel's Home page starts with status cards (the approved canvas): the model and the voice, each opening its
// page, and a warning card only when something needs you (not signed in, an update, a voice download), with its
// action. Run: npm test
import assert from 'node:assert/strict';
import { openPanel } from './panelharness.mjs';

const card = (p, k) => p.$(`.card[data-k="${k}"]`);
{ // Signed in, Classic with spoken replies, nothing pending: two cards, no warning.
  const p = await openPanel({ state: (s) => ({ ...s, model: { name: 'Claude Sonnet 5.5', providerLabel: 'Claude' }, status: { state: 'ready', text: 'Ready' },
    voiceMode: 'classic', replies: 'voice', update: { ...s.update, available: null }, voice: { ...s.voice, download: null } }) });
  assert.match(card(p, 'card-model')?.textContent ?? '', /Model.*Claude Sonnet 5\.5.*Claude/, 'the model card: the model and its account');
  assert.match(card(p, 'card-voice')?.textContent ?? '', /Voice.*Spoken replies/, 'the voice card: how it answers');
  assert.equal(card(p, 'card-warn'), null, 'nothing needs you: no warning card');
  p.click(card(p, 'card-model'));
  await p.tick(20);
  assert.equal(p.$('#pane-model').hidden, false, 'the model card opens Model');
}
{ // Live with Grok: the voice card says so.
  const p = await openPanel({ state: (s) => ({ ...s, voiceMode: 'live', liveProvider: 'grok', liveProviders: [{ id: 'grok', label: 'Grok' }, { id: 'gemini', label: 'Gemini' }] }) });
  assert.match(card(p, 'card-voice').textContent, /Live.*Grok/);
  p.click(card(p, 'card-voice'));
  await p.tick(20);
  assert.equal(p.$('#pane-speaking').hidden, false, 'the voice card opens Speaking');
}
{ // Not signed in: the model card says so, and the warning card's action opens Model.
  const p = await openPanel({ state: (s) => ({ ...s, model: null, status: { state: 'off', text: 'Not signed in' } }) });
  assert.match(card(p, 'card-model').textContent, /Not signed in/);
  const warn = card(p, 'card-warn');
  assert.match(warn?.textContent ?? '', /Sign in/, 'a warning to sign in');
  p.click(warn.querySelector('button, .link') ?? warn);
  await p.tick(20);
  assert.equal(p.$('#pane-model').hidden, false, 'its action opens Model');
}
{ // An update: the warning installs it.
  const p = await openPanel({ state: (s) => ({ ...s, update: { ...s.update, available: '0.9.1', page: false } }) });
  const warn = card(p, 'card-warn');
  assert.match(warn?.textContent ?? '', /0\.9\.1/, 'the warning names the update');
  p.click(warn.querySelector('button, .link') ?? warn);
  await p.tick(20);
  assert.ok(p.sent.some((m) => m.type === 'menu' && m.id === 'install_update'), 'and installs it');
}
console.log('home cards: model, voice and warnings ok');
process.exit(0);

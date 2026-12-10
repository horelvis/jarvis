// The panel's words go through t(), so they show in the interface language. i18n.test.mjs checks that every t()
// string has a translation; this checks the other half, that the panel's own words are t() strings at all. The panel
// is drawn with a t() that marks what it translates (⟦…⟧), and the places that once showed English in Spanish are
// read for unmarked words: the Agents tab, Model's Cloud & Docker (the cloud and container agents, Connect an iPhone and
// the setup form),
// the agents' state, the size choices, and the hybrid jobs and the crew's hints.
// Run: npm test
import assert from 'node:assert/strict';
import { openPanel, tick } from './panelharness.mjs';

const mark = (s, v) => `⟦${v ? String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? String(v[k]) : m)) : String(s)}⟧`;
const p = await openPanel({
  search: '?tab=abilities&atab=agents',
  t: mark,
  state: (s) => ({ ...s, cloudAgent: { key: true, agent: 'agent_X', environment: 'env_X', vaults: [], cap: 5 }, containerAgent: { key: true } }),
});

// Every piece of text and every label in a part of the page that didn't go through t(). Data is left out by the
// caller: an agent's title, an id, a model's name.
function unmarked(root, data = []) {
  const out = new Set();
  const note = (s) => { s = s.replace(/\s+/g, ' ').trim(); if (s && /[A-Za-z]{2,}/.test(s) && !s.includes('⟦') && !data.includes(s)) out.add(s); };
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) note(c.textContent);
      else if (c.nodeType === 1) { for (const a of ['aria-label', 'placeholder', 'title', 'alt']) if (c.getAttribute(a)) note(c.getAttribute(a)); walk(c); }
    }
  };
  walk(root);
  return [...out];
}
const pane = (page) => p.$(`#pane-${page}`);
const open = async (page) => { p.click(p.$(`.navi[data-page="${page}"]`)); await tick(5); };

// The Agents tab: the list of agents (their titles and the crew names are theirs) and its footer.
const AGENT_DATA = ['Tidy Downloads', 'Flights to Tokyo', 'Pitch slides', 'Woof page', 'Scout', 'Writer'];
assert.deepEqual(unmarked(pane('abilities'), AGENT_DATA), [], 'the Agents tab is all in the interface language');
assert.match(pane('abilities').textContent, /⟦Waiting for your yes⟧/, "an agent's state too");
// Model, Cloud & Docker: the cloud agent and container agents.
p.click(p.$('[data-k="agents-runners"]')); await tick(5);
assert.ok(p.$('#tab-runners'), 'Model is open on Cloud & Docker');
assert.deepEqual(unmarked(pane('model')), [], 'the cloud and container agents are all in the interface language');
assert.match(pane('model').textContent, /⟦Up to \$5 per task\.⟧/, 'and the spend cap, with its amount');
// Connect an iPhone's form.
p.click(p.$('[data-k="cloudlink"]')); await tick(5);
assert.ok(p.$('#cloud-agent-for-name'), 'the form is open');
assert.deepEqual(unmarked(pane('model')), [], 'and so is the form for whose iPhone it is');
p.click(p.$('[data-k="cloudlink"]')); await tick(5); // Cancel
// The cloud agent's setup form (the ids' own placeholders, agent_… and env_…, are not words).
p.click(p.$('[data-k="addkey:cloud-agent"]')); await tick(5);
assert.ok(p.$('#cloud-agent-agent'), 'the setup form is open');
assert.deepEqual(unmarked(pane('model'), ['agent_…', 'env_…']), [], 'and the setup form');
p.click(p.$('[data-k="addkey:cloud-agent"]')); await tick(5); // Cancel

// Appearance: the sizes (the sidecar names them in English).
await open('appearance');
const looks = [];
for (const b of [...pane('appearance').querySelectorAll('[role="tab"]')]) { p.click(b); await tick(5); looks.push(pane('appearance').textContent); }
for (const s of ['Default', 'Small', 'Cursor']) assert.ok(looks.join('\n').includes(`⟦${s}⟧`), `the size "${s}" is translated`);
// Model: the hybrid jobs and the crew's hints (named by id in the sidecar, in English).
await open('model');
const tabs = [...pane('model').querySelectorAll('[role="tab"]')].map((b) => b.id);
const seen = [];
for (const id of tabs) { p.click(p.$(`#${id}`)); await tick(5); seen.push(pane('model').textContent); }
const all = seen.join('\n');
for (const s of ['Coding and commands', 'Computer use', 'Web research', 'Background agents', 'Web research.']) {
  assert.ok(all.includes(`⟦${s}⟧`), `"${s}" is translated`);
}

console.log('panel i18n tests: passed');
process.exit(0); // the page's own timers would keep it running

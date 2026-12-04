// The panel's Liquid Glass layout (the approved canvas, fitted to the 560 px panel): the side menu in three groups
// (Use: Home, Memory, Abilities; Character: Appearance, Speaking, Listening; System: Model, Shortcuts, General, Second
// brain, What's new), and the header as a capsule toolbar with a language chip that opens General, where the
// interface language is picked. Run: npm test
import assert from 'node:assert/strict';
import { openPanel } from './panelharness.mjs';

const p = await openPanel();
// The groups, in order, each heading its pages.
const items = p.$$('.nav > li').map((li) => (li.classList.contains('ngroup') ? `# ${li.textContent.trim()}` : li.querySelector('.navi')?.dataset.page));
assert.deepEqual(items, ['# Use', 'home', 'memory', 'abilities', '# Character', 'appearance', 'speaking', 'listening',
  '# System', 'model', 'shortcuts', 'general', 'secondbrain', 'whatsnew'], 'three groups, Model under System');
// A group heading is no button and no page: arrow keys and clicks only reach pages.
for (const g of p.$$('.nav > li.ngroup')) assert.equal(g.querySelector('button'), null);
// The header's language chip: the language in use, and a click opens General.
const chip = p.$('#head-lang');
assert.ok(chip, 'the header has a language chip');
assert.equal(chip.textContent.trim(), 'EN', 'it shows the language in use');
assert.match(chip.getAttribute('aria-label') ?? '', /Interface language/, 'and says what it is');
p.click(chip);
await p.tick(20);
assert.equal(p.$('#pane-general').hidden, false, 'a click opens General');
assert.equal(p.$('#nav-general').getAttribute('aria-current'), 'page');
console.log('panel layout: groups and the language chip ok');
process.exit(0); // the page's own timers (the Home page's clock) would keep it running

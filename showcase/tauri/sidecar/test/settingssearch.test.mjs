// The panel's settings search (the approved canvas's "Buscar en ajustes"), at the top of the side menu: it finds a
// setting by its name or hint on any page and any tab (read from the pages themselves), ignoring case and accents;
// picking a result opens its page and tab and points at the setting; Escape clears it. Run: npm test
import assert from 'node:assert/strict';
import { openPanel } from './panelharness.mjs';

const p = await openPanel();
const field = p.$('#find-settings');
assert.ok(field, 'a settings search at the top of the side menu');
assert.ok(field.closest('.side'), 'in the side menu');
const type = async (q) => { field.value = q; field.dispatchEvent(new p.page.Event('input')); await p.tick(10); };
const results = () => p.$$('#search-results .found-row').map((r) => r.textContent);

// A setting on a tab that isn't showing (Listening › Hands-free), found by its name in any case.
await type('AUTO-LISTEN');
assert.equal(p.$('#search-results').hidden, false, 'the results take the page');
assert.equal(p.$('#pane-home').hidden, true, 'the page underneath is hidden');
assert.ok(results().some((r) => /Auto-listen/.test(r) && /Listening/.test(r) && /Hands-free/.test(r)), 'the setting, with its page and tab');
// By a word of its hint, accents and case ignored.
await type('aUtOmÁtic');
assert.ok(results().some((r) => /Interface language/.test(r) && /General/.test(r)), 'found by its hint, accents ignored');
// Nothing matches: says so.
await type('zzzz');
assert.equal(results().length, 0);
assert.match(p.$('#search-results').textContent, /No settings match/);
// Picking a result opens its page on its tab and points at the setting; the search is cleared.
await type('auto-listen');
p.click(p.$$('#search-results .found-row').find((r) => /Auto-listen/.test(r.textContent)));
await p.tick(20);
assert.equal(p.$('#search-results').hidden, true, 'the results go');
assert.equal(field.value, '', 'the search is cleared');
assert.equal(p.$('#pane-listening').hidden, false, 'its page opens');
assert.equal(p.$('#tab-handsfree')?.getAttribute('aria-selected'), 'true', 'on its tab');
const row = p.$$('#pane-listening .setting').find((r) => r.textContent.startsWith('Auto-listen'));
assert.ok(row?.classList.contains('found'), 'the setting is pointed at');
// Escape clears a search and brings the page back.
await type('wake');
const esc = new p.page.Event('keydown'); esc.key = 'Escape'; // linkedom has no KeyboardEvent
field.dispatchEvent(esc);
await p.tick(10);
assert.equal(field.value, '');
assert.equal(p.$('#search-results').hidden, true);
assert.equal(p.$('#pane-listening').hidden, false, 'the page is back');
console.log('settings search: any page and tab, accents ignored, opens the setting ok');
process.exit(0);

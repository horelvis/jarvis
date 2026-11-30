// Downloads come from this fork's releases (horelvis/jarvis), never upstream's: the one-line installers' default,
// the Linux "open the releases page" button and the update check all name the same repository. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const REPO = 'horelvis/jarvis';
assert.match(read('../../../../get.sh'), /JARVIS_REPO:-horelvis\/jarvis\}/, 'get.sh default');
assert.match(read('../../../../get.sh'), /raw\.githubusercontent\.com\/horelvis\/jarvis\/main\/get\.sh/, 'get.sh one-liner');
assert.match(read('../../../../get.ps1'), /else \{ 'horelvis\/jarvis' \}/, 'get.ps1 default');
assert.match(read('../../../../get.ps1'), /raw\.githubusercontent\.com\/horelvis\/jarvis\/main\/get\.ps1/, 'get.ps1 one-liner');
assert.match(read('../../src-tauri/src/linux.rs'), new RegExp(`https://github\\.com/${REPO}/releases/latest`), 'Linux releases page');
assert.match(read('../sidekick.mjs'), new RegExp(`const UPDATE_REPO = '${REPO}'`), 'update check');
// The README's one-line install commands run this fork's installers.
assert.match(read('../../../../README.md'), /raw\.githubusercontent\.com\/horelvis\/jarvis\/main\/get\.sh \| bash/, 'README macOS/Linux one-liner');
assert.match(read('../../../../README.md'), /raw\.githubusercontent\.com\/horelvis\/jarvis\/main\/get\.ps1 \|/, 'README Windows one-liner');
// README keeps upstream's clone and issue links (only downloads moved): just its install lines are checked above.
for (const f of ['../../../../get.sh', '../../../../get.ps1', '../../src-tauri/src/linux.rs']) assert.ok(!/EricTechPro\/jarvis/.test(read(f)), `${f} names no upstream download`);
console.log('release repo tests: passed');

// The webviews' Content-Security-Policy (src-tauri/tauri.conf.json): scripts only from the app's own files, no eval,
// images from the app or data: URLs (photos and favicons arrive as data URLs from the sidecar), and Tauri's IPC.
// Styles keep 'unsafe-inline' (pages make <style> elements at runtime), so Tauri must not add hashes to style-src
// (a hash there switches 'unsafe-inline' off). Every page's scripts are files, never inline. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const conf = JSON.parse(read('../../src-tauri/tauri.conf.json'));
const sec = conf.app.security, csp = sec.csp;
assert.equal(typeof csp, 'object', 'a CSP is set');
assert.equal(csp['default-src'], "'self'");
assert.equal(csp['script-src'], "'self'", 'scripts only from the app, no inline or eval');
assert.ok(!/unsafe-eval/.test(JSON.stringify(csp)), 'no eval anywhere');
assert.match(csp['img-src'], /^'self' data:$/);
assert.match(csp['connect-src'], /ipc: http:\/\/ipc\.localhost/, "Tauri's IPC");
for (const d of ['object-src', 'base-uri', 'form-action', 'frame-src']) assert.equal(csp[d], "'none'", d);
assert.deepEqual(sec.dangerousDisableAssetCspModification, ['style-src'], 'no hashes added to style-src');

for (const page of ['../../../desktop.html', '../../../panel/index.html', '../../../onboarding/index.html']) {
  const html = read(page);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), `${page}: no inline <script>`);
  assert.ok(!/\son[a-z]+\s*=/.test(html.replace(/<script[^>]*><\/script>/g, '')), `${page}: no inline event handlers`);
  assert.ok(!/(src|href)=["']https?:/.test(html), `${page}: nothing loaded from the web`);
}
// What the inline scripts did is still done, from files.
assert.match(read('../../../desktop.html'), /<script src="jarvis\/boot-desktop\.js"><\/script>/);
assert.match(read('../../../jarvis/boot-desktop.js'), /Jarvis\.bootDesktop\(document\.getElementById\('stage'\)\)/);
assert.match(read('../../../onboarding/index.html'), /<script src="autosound\.js"><\/script>\s*<script src="\.\.\/jarvis\/core\.js">/, 'sound flag set before core.js');
assert.match(read('../../../onboarding/autosound.js'), /window\.JARVIS_AUTOSOUND = true/);
// No page script builds code from strings.
for (const d of ['jarvis', 'panel', 'onboarding']) {
  for (const f of fs.readdirSync(new URL(`../../../${d}/`, import.meta.url)).filter((x) => x.endsWith('.js'))) {
    const src = read(`../../../${d}/${f}`);
    assert.ok(!/\beval\(|new Function\(|set(Timeout|Interval)\(\s*['"`]/.test(src), `${d}/${f}: no eval or code strings`);
  }
}
console.log('CSP tests: passed');

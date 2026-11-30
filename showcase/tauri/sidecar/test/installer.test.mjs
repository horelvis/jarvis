// The one-line installers (get.sh on macOS and Linux, get.ps1 on Windows) check the download's SHA-256 against the
// <file>.sha256 published beside it (release.yml) before installing anything: no checksum file, or one that doesn't
// match, stops the install. Run against a local file in a scratch home, so nothing real is touched. Run: npm test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const win = process.platform === 'win32';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-installer-test-'));
const file = path.join(dir, win ? 'Jarvis-windows-x64-setup.exe' : 'Jarvis-test.bin');
fs.writeFileSync(file, Buffer.alloc(win ? 2 * 1024 * 1024 : 4096, 7)); // get.ps1 refuses a download under 1 MB
const sum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const home = path.join(dir, 'home');
fs.mkdirSync(home);
const run = () => win
  ? spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'get.ps1')], { encoding: 'utf8', env: { ...process.env, JARVIS_URL: pathToFileURL(file).href, JARVIS_NO_OPEN: '1' } })
  : spawnSync('bash', [path.join(root, 'get.sh'), '--no-open'], { encoding: 'utf8', env: { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, 'share'), JARVIS_URL: pathToFileURL(file).href, JARVIS_APP_DIR: path.join(home, 'apps') } });
const out = (r) => `${r.stdout}\n${r.stderr}`;

// No checksum published: stops before installing.
{
  const r = run();
  assert.notEqual(r.status, 0, out(r));
  assert.match(out(r), /checksum/i, out(r));
  assert.doesNotMatch(out(r), /-> installing/, 'nothing installed');
}
// A checksum that doesn't match: stops before installing.
{
  fs.writeFileSync(`${file}.sha256`, `${'0'.repeat(64)}  ${path.basename(file)}\n`);
  const r = run();
  assert.notEqual(r.status, 0, out(r));
  assert.match(out(r), /doesn't match/i, out(r));
  assert.doesNotMatch(out(r), /-> installing/, 'nothing installed');
}
// The right checksum (any letter case): it goes on to install.
{
  fs.writeFileSync(`${file}.sha256`, `${sum.toUpperCase()}  ${path.basename(file)}\n`);
  const r = run();
  assert.match(out(r), /checksum OK/, out(r));
  assert.doesNotMatch(out(r), /doesn't match|no checksum/i, out(r));
}
fs.rmSync(dir, { recursive: true, force: true });
console.log('installer checksum tests: passed');

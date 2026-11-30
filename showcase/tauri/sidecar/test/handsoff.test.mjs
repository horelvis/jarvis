// The hands helpers' hands-off lists (hands/main.swift for macOS, hands-win/src/logic.rs for Windows) name the same
// apps: an app that runs commands or holds passwords on one platform is off limits on the other too. Run: npm test
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri');
const swift = fs.readFileSync(path.join(root, 'hands/main.swift'), 'utf8');
const rust = fs.readFileSync(path.join(root, 'hands-win/src/logic.rs'), 'utf8');

// macOS: "bundle.id": "Name" pairs inside HANDS_OFF, plus names given to whole bundle-id families (com.jetbrains.*).
const swiftList = swift.slice(swift.indexOf('let HANDS_OFF'), swift.indexOf('// ---------- permission guide'));
const macNames = new Set([...swiftList.matchAll(/"[^"]+":\s*"([^"]+)"/g), ...swiftList.matchAll(/(?:return|name:) "([^"]+)"/g)].map((m) => m[1]));
// Windows: the names hands_off returns.
const rustFn = rust.slice(rust.indexOf('pub fn hands_off'), rust.indexOf('// ---------- UI Automation'));
const winNames = new Set([...rustFn.matchAll(/=>\s*"([^"]+)"/g)].map((m) => m[1]));

// Apps on both platforms: editors with a built-in terminal, terminals, launchers that run scripts, password managers.
const BOTH = [
  'Visual Studio Code', 'Cursor', 'Windsurf', 'Zed', 'VSCodium', 'JetBrains IDE', 'Android Studio',
  'Alacritty', 'WezTerm', 'Hyper', 'Tabby', 'Warp',
  '1Password', 'Bitwarden', 'KeePassXC', 'Enpass', 'LastPass',
];
const failures = [];
for (const name of BOTH) {
  if (!macNames.has(name)) failures.push(`macOS HANDS_OFF misses ${name}`);
  if (!winNames.has(name)) failures.push(`Windows hands_off misses ${name}`);
}
// macOS only: launchers and the system's own password prompt.
for (const name of ['Shortcuts', 'Raycast', 'Alfred', 'Password prompt']) if (!macNames.has(name)) failures.push(`macOS HANDS_OFF misses ${name}`);
// The Mac helper refuses an app it can't identify instead of letting it through.
if (/bundleIdentifier else \{ return nil \}/.test(swift)) failures.push('macOS handsOff lets an app without a bundle id through');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('hands-off list tests: passed');

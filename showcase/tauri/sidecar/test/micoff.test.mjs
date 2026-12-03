// Mic off: one switch that closes the microphone for every way Jarvis listens, until it is switched back on. The real
// sidecar runs in a temp home: the tray menu's item flips it, voice_config tells the voice helper (which closes the
// mic), it's saved and survives a restart, the menu says so, and nothing the sidecar starts listens while it's off
// (`jarvis --talk`, Live). The talk keys pressed while it's off only get a reminder. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-micoff-'));
const data = path.join(home, 'data');
const SETTINGS = path.join(data, 'Jarvis', 'Data', 'settings.json');
// Set up already, so no guide opens and Jarvis's words go to the overlay.
fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
fs.writeFileSync(SETTINGS, JSON.stringify({ onboarded: true, setupVersion: 99, introDone: true, voice: true }));

function start() {
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [], waiters = [];
  let buf = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      out.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
    }
  });
  return {
    out,
    send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
    next(pred, what, from = 0, ms = 15000) {
      const seen = out.slice(from).find(pred);
      if (seen) return Promise.resolve(seen);
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`timed out waiting for ${what}\nstderr:\n${err.slice(-2000)}`)), ms);
        waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
      });
    },
    async stop() { child.stdin.end(); child.kill(); await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r))); },
  };
}
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const config = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const isVoice = (m) => m.type === 'voice_config';
const isMenu = (m) => m.type === 'menu' && Array.isArray(m.items);
const item = (menu, id) => menu.items.find((x) => x.id === id);
const said = (m) => (m.type === 'ui' || m.type === 'onboard') && m.msg?.kind === 'say';
const REMINDER = /mic(rophone)? is off/i;

try {
  const s = start();
  const first = await s.next(isVoice, 'voice_config at start');
  assert.equal(first.micOff, false, 'the mic is on by default');
  const menu0 = await s.next(isMenu, 'the tray menu');
  assert.equal(item(menu0, 'micoff')?.label, 'Turn Microphone Off', 'the menu offers to turn the mic off');

  // Off from the tray menu: the helper is told, it's saved, and the menu says so.
  let from = s.out.length;
  s.send({ type: 'menu', id: 'micoff' });
  const off = await s.next((m) => isVoice(m) && m.micOff === true, 'voice_config with micOff', from);
  assert.equal(off.micOff, true);
  const menu1 = await s.next((m) => isMenu(m) && item(m, 'micoff')?.label === 'Turn Microphone On', 'the menu after turning it off', from);
  assert.equal(menu1.items[0].label, 'Microphone off', 'the status line says the mic is off');
  assert.equal(menu1.items[0].enabled, false, 'as a status line, not an action');
  await settle();
  assert.equal(config().micOff, true, 'saved as micOff');
  // The panel's Listening page shows it.
  from = s.out.length;
  s.send({ type: 'panel_open' });
  const ps = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state', 'the panel state', from);
  assert.equal(ps.msg.state.voice?.micOff, true, 'the panel state says the mic is off');

  // The talk keys pressed while it's off: only a reminder, nothing listens.
  from = s.out.length;
  s.send({ type: 'mic_off_pressed' });
  const r1 = await s.next(said, 'the reminder', from);
  assert.match(r1.msg.text, REMINDER, 'Jarvis says the mic is off');
  assert.match(r1.msg.text, /menu|panel/i, 'and where to turn it back on');

  // `jarvis --talk` (Wayland's talk shortcut): the same reminder, and no take starts.
  from = s.out.length;
  s.send({ type: 'cli', action: 'talk' });
  await settle(600);
  assert.ok(!s.out.slice(from).some((m) => m.type === 'talk_toggle' || m.type === 'listen'), 'no take starts');
  // Live: a tap of the talk keys gets the reminder instead of a call; the wake word and the highlight keys open none.
  from = s.out.length;
  s.send({ type: 'live_toggle' });
  const r2 = await s.next(said, 'the reminder for a Live tap', from);
  assert.match(r2.msg.text, REMINDER);
  for (const type of ['live_wake', 'live_open']) s.send({ type });
  await settle(600);
  assert.ok(!s.out.slice(from).some((m) => m.type === 'live_capture' && m.on === true), 'no Live call opens the mic');
  await s.stop();

  // A restart keeps it off.
  const again = start();
  const back = await again.next(isVoice, 'voice_config after a restart');
  assert.equal(back.micOff, true, 'still off after a restart');
  const menu2 = await again.next(isMenu, 'the menu after a restart');
  assert.equal(item(menu2, 'micoff')?.label, 'Turn Microphone On');

  // On again: the helper is told and the menu goes back.
  from = again.out.length;
  again.send({ type: 'menu', id: 'micoff' });
  await again.next((m) => isVoice(m) && m.micOff === false, 'voice_config with the mic back on', from);
  const menu3 = await again.next((m) => isMenu(m) && item(m, 'micoff')?.label === 'Turn Microphone Off', 'the menu after turning it on', from);
  assert.notEqual(menu3.items[0].label, 'Microphone off');
  await settle();
  assert.equal(config().micOff, false, 'saved back on');
  await again.stop();
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
// The macOS helper (no Swift test target): the same rules, read from its source.
const swift = fs.readFileSync(new URL('../../src-tauri/voice/main.swift', import.meta.url), 'utf8');
assert.match(swift, /case "mic_off": let on = msg\["on"\] as\? Bool == true; DispatchQueue\.main\.async \{ voice\.setMicOff\(on\) \}/, 'Swift: the mic_off command');
assert.match(swift, /if started != nil && micOff \{ emit\(\["type": "mic_off_pressed"\]\) \}\s*else if let c = started \{ arm/, 'Swift: the talk keys only remind while it is off');
assert.match(swift, /!micOff && wakeOn && !wakeHold/, 'Swift: no wake listening while it is off');
assert.match(swift, /func listenNow\(wait: Double\? = nil\) \{\s*guard !micOff else/, 'Swift: listen refused while it is off');
assert.match(swift, /func setLiveCapture[^]{0,400}guard !micOff else \{ liveWanted = false;/, 'Swift: no Live mic while it is off');
assert.match(swift, /func setMicOff\(_ on: Bool\) \{[^]{0,500}stopWake\(\)[^]{0,200}cancel\(\)[^]{0,120}liveMic\.stop\(\)[^]{0,80}stopAudio\(close: true\)/, 'Swift: turning it off closes every open mic');
// A take finishing when it's switched off: the engine kept open for the wake word between takes is closed too.
assert.match(swift, /if !close, wakeOn, !micOff, LiveTest\.url == nil/, 'Swift: the mic is never kept open between takes while it is off');
// Live's area snap would open a call (and she'd answer aloud): while it's off it goes the Classic way, typed.
const src = fs.readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const snapFn = src.slice(src.indexOf('async function areaSnap()'), src.indexOf('let snapping = false'));
assert.match(snapFn, /if \(voiceModeOf\(config\) === 'live' && !config\.micOff\) \{/, 'Live area snap: no call while it is off');
// The shell passes it on, before the wake word.
const rs = fs.readFileSync(new URL('../../src-tauri/src/main.rs', import.meta.url), 'utf8');
assert.match(rs, /to_voice\(app, &json!\(\{ "cmd": "mic_off", "on": mic_off \}\)\);[^]{0,800}"cmd": "wake"/, 'main.rs: mic_off goes to the helper before wake');
console.log('mic off tests: passed');

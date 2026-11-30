// The voice helper (src-tauri/voice) never taps an input that has no microphone behind it. On a Mac without a mic
// (a Mac mini, a monitor's empty input) the input node's hardware side is 0 channels at 0 Hz while its output still
// reads 2 ch 44.1 kHz; installing a tap there throws an Objective-C exception Swift can't catch (or segfaults), and
// the helper died as soon as Live or listening started. Every installTap must follow an InputDevice.canTap check.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const dir = new URL('../../src-tauri/voice/', import.meta.url);
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.swift'));
let taps = 0;
for (const f of files) {
  const lines = fs.readFileSync(new URL(f, dir), 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (!/\.installTap\(/.test(line)) return;
    taps++;
    const before = lines.slice(Math.max(0, i - 6), i + 1).join('\n');
    assert.match(before, /InputDevice\.canTap\(input\)/, `${f}:${i + 1} taps the mic without checking there is one`);
  });
}
assert.ok(taps >= 3, `found the mic taps (${taps})`);
const main = fs.readFileSync(new URL('main.swift', dir), 'utf8');
assert.match(main, /static func canTap\(_ input: AVAudioInputNode\) -> Bool \{[^}]*inputFormat\(forBus: 0\)[^}]*channelCount > 0[^}]*sampleRate > 0/, 'canTap checks the hardware side');
console.log('voice mic tap tests: passed');

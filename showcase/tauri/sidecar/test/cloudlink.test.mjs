import assert from 'node:assert/strict';
import { linkText, readLink } from '../cloudlink.mjs';
import { qrImage, qrSvg } from '../cloudqr.mjs';

// The setup code the desktop shows as a QR code and the phone reads (cloudlink.mjs), and its picture (cloudqr.mjs).
const KEY = `sk-ant-api03-${'aB3_-'.repeat(19)}AA`;
const full = { apiKey: KEY, agent: 'agent_01AbC', environment: 'env_01XyZ', vaults: ['vlt_1', 'vlt_2'], cap: 5.5 };

// ---------- what the desktop writes, the phone reads back ----------
{
  const text = linkText(full);
  assert.match(text, /^jarvis-cloud:1:/);
  assert.deepEqual(readLink(text), { ok: true, key: KEY, agent: 'agent_01AbC', environment: 'env_01XyZ', vaults: 'vlt_1, vlt_2', cap: '5.5', xai: '' });
  // Spaces and line breaks around a pasted code don't matter.
  assert.equal(readLink(`  ${text}\n`).ok, true);
  // No vaults, no cap.
  assert.deepEqual(readLink(linkText({ apiKey: KEY, agent: 'agent_1', environment: 'env_1', vaults: [], cap: null })),
    { ok: true, key: KEY, agent: 'agent_1', environment: 'env_1', vaults: '', cap: '', xai: '' });
  // The key for live voice goes along when the desktop has one, and only then.
  const XAI = `xai-${'Zy9'.repeat(20)}`;
  assert.equal(readLink(linkText(full, { xai: XAI })).xai, XAI);
  assert.doesNotMatch(linkText(full, { xai: null }), /"x"/);
  // A damaged one spoils the whole code: half a setup would leave the phone silently without its voice.
  for (const x of ['short', 7, `xai-${'a'.repeat(20)} with spaces`, null])
    assert.equal(readLink(`jarvis-cloud:1:${JSON.stringify({ k: KEY, a: 'agent_1', e: 'env_1', x })}`).ok, false, `x: ${JSON.stringify(x)}`);
}

// ---------- the desktop doesn't write a code it couldn't use itself ----------
{
  assert.throws(() => linkText({ error: 'no cloud agent id is set' }), /no cloud agent id is set/);
  assert.throws(() => linkText({ ...full, apiKey: '' }), /key/i);
}

// ---------- the phone refuses anything that isn't a whole setup code ----------
{
  const make = (o) => `jarvis-cloud:1:${JSON.stringify(o)}`;
  const good = { k: KEY, a: 'agent_1', e: 'env_1' };
  assert.equal(readLink(make(good)).ok, true);
  for (const [text, why] of [
    ['', /isn't a Jarvis setup code/],
    ['https://example.com/', /isn't a Jarvis setup code/],
    [KEY, /isn't a Jarvis setup code/],
    ['jarvis-cloud:2:{}', /newer version/],
    ['jarvis-cloud:1:{not json', /damaged/],
    ['jarvis-cloud:1:[]', /damaged/],
    [make({ ...good, k: '' }), /damaged/],
    [make({ ...good, k: 'has a space in it, which no key has' }), /damaged/],
    [make({ ...good, k: 'short' }), /damaged/],
    [make({ ...good, a: 'env_1' }), /damaged/],
    [make({ ...good, e: 'https://evil.example' }), /damaged/],
    [make({ ...good, v: ['vlt_1', 'nope'] }), /damaged/],
    [make({ ...good, v: 'vlt_1' }), /damaged/],
    [make({ ...good, c: 'lots' }), /damaged/],
    [make({ ...good, c: -1 }), /damaged/],
    [`jarvis-cloud:1:${'x'.repeat(5000)}`, /isn't a Jarvis setup code/],
  ]) {
    const r = readLink(text);
    assert.equal(r.ok, false, `${text.slice(0, 40)} must be refused`);
    assert.match(r.error, why, text.slice(0, 40));
    assert.ok(!r.error.includes(KEY), 'an error never repeats the key');
  }
}

// ---------- the picture: a square of dark modules with a quiet border, as an image the panel's CSP allows ----------
{
  const text = linkText(full), svg = qrSvg(text);
  const size = Number(svg.match(/viewBox="0 0 (\d+) \1"/)?.[1]);
  assert.ok(size >= 29 && size <= 120, `a QR code with its border (${size} modules across)`);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<rect width="100%" height="100%" fill="#fff"\/>/, 'white behind it, whatever the theme');
  assert.ok(!svg.includes(KEY) && !svg.includes('agent_01AbC'), 'the picture carries the code only as modules');
  // The three finder patterns: a 7-module dark run starts each corner, 4 modules in from the edge.
  const row = (y) => [...svg.matchAll(new RegExp(`M(\\d+) ${y}h(\\d+)`, 'g'))].map((m) => [Number(m[1]), Number(m[2])]);
  assert.deepEqual(row(4)[0], [4, 7]);
  assert.deepEqual(row(4).at(-1), [size - 11, 7]);
  assert.deepEqual(row(size - 5)[0], [4, 7]);
  assert.equal(qrSvg(text), svg, 'the same code draws the same picture');
  assert.notEqual(qrSvg(linkText({ ...full, agent: 'agent_02' })), svg);
  const image = qrImage(text);
  assert.match(image, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/);
  assert.equal(atob(image.split(',')[1]), svg);
}

console.log('cloudlink tests passed');

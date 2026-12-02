// Engram as Jarvis's memory mirror (engram.mjs): facts saved and forgotten in Jarvis's own Engram project, and
// notes recalled from Engram for a request. Every call goes to a fake runner that records it and answers like the
// engram 3.6 CLI; the real binary never runs here. Run: npm test (or node test/engram.test.mjs)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-engram-'));
const { PROJECT, createEngram, findEngram, keywords, parseSaved, parseSearch, recallText } = await import('../engram.mjs');

const BANNER = 'Update available: 3.6.2 -> 3.7.2\nTo update:\n  brew update && brew upgrade engram\n\n';
const block = (n, id, type, title, text, project, scope = 'project') => `[${n}] #${id} (${type}) — ${title}\n    ${text}\n    2026-11-30 18:19:22 | project: ${project} | scope: ${scope}\n`;
const found = (...items) => `${BANNER}Found ${items.length} memories:\n\n${items.join('\n')}\n`;

// A fake engram: save hands out ids (the same one again for a topic it has seen, as --topic upserts), delete knows
// which ids exist, search answers from `searches` (keyword → stdout) or with nothing found.
function fakeEngram({ searches = {}, fail = null, slow = null } = {}) {
  const calls = [], topics = new Map(), live = new Set();
  let next = 1;
  const run = async (bin, args, opts) => {
    calls.push({ bin, args, opts });
    if (fail && fail(args)) return { err: Object.assign(new Error('Command failed'), { code: 1 }), stdout: '', stderr: 'engram: something broke' };
    if (slow && slow(args)) { await new Promise((r) => setTimeout(r, opts.timeout + 50)); return { err: Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }), stdout: '', stderr: '' }; }
    if (args[0] === 'save') {
      const topic = args[args.indexOf('--topic') + 1];
      const id = topics.get(topic) ?? next++;
      topics.set(topic, id); live.add(id);
      return { err: null, stdout: `${BANNER}Memory saved: #${id} "${args[1]}" (preference)\n`, stderr: '' };
    }
    if (args[0] === 'delete') {
      const id = Number(args[1]);
      if (!live.delete(id)) return { err: Object.assign(new Error('Command failed'), { code: 1 }), stdout: '', stderr: 'engram: observation not found\n' };
      return { err: null, stdout: `${BANNER}Observation #${id} soft-deleted\n`, stderr: '' };
    }
    if (args[0] === 'search') return { err: null, stdout: searches[args[1].trim()] ?? `${BANNER}No memories found for: "${args[1]}"\n`, stderr: '' };
    return { err: new Error('unknown'), stdout: '', stderr: '' };
  };
  return { run, calls, live };
}
let n = 0;
const make = (fake, extra = {}) => {
  const logs = [];
  const e = createEngram({ bin: '/fake/engram', run: fake.run, file: path.join(tmp, `map-${++n}.json`), log: (d) => logs.push(d), ...extra });
  return { e, logs };
};
const fact = (id, text) => ({ id, text, createdAt: 1 });

// ---- the CLI's output ----
assert.equal(parseSaved(`${BANNER}Memory saved: #42 "Jarvis: Likes tea" (preference)\n`), 42, 'the id after the update banner');
assert.equal(parseSaved('engram: unknown save flag'), null);
const parsed = parseSearch(found(
  block(1, 1, 'preference', 'Jarvis: Prefers dark roast coffee', 'Prefers dark roast coffee, black', 'jarvis-assistant', 'personal'),
  block(2, 2, 'decision', 'Auth uses JWT', 'The coffee shop app auth uses JWT tokens', 'shopapp'),
));
assert.deepEqual(parsed, [
  { id: 1, type: 'preference', title: 'Jarvis: Prefers dark roast coffee', text: 'Prefers dark roast coffee, black', project: 'jarvis-assistant', scope: 'personal' },
  { id: 2, type: 'decision', title: 'Auth uses JWT', text: 'The coffee shop app auth uses JWT tokens', project: 'shopapp', scope: 'project' },
]);
assert.deepEqual(parseSearch(`${BANNER}No memories found for: "zzz"\n`), [], 'nothing found');
assert.deepEqual(parseSearch(''), []);
// Content shown over several lines is joined.
assert.equal(parseSearch(`Found 1 memories:\n\n[1] #3 (manual) — Long one\n    word word\n    more words\n    2026-11-30 18:19:28 | project: shopapp | scope: project\n`)[0].text, 'word word more words');

// ---- keywords: the search matches every word, so a sentence is cut down to its telling words ----
assert.deepEqual(keywords('How does the shop app handle auth?'), ['handle', 'shop', 'auth']);
assert.deepEqual(keywords('what coffee do I like'), ['coffee']);
assert.deepEqual(keywords('a an the'), []);
assert.ok(keywords('one two three four five six seven eight elephants').length <= 3, 'a few words at most');
assert.deepEqual(keywords('¿Qué café me gusta por la mañana?'), ['mañana', 'gusta', 'café'], 'Spanish words, accents kept, small words dropped');

// ---- mirroring a fact ----
{
  const fake = fakeEngram(), { e } = make(fake);
  const id = await e.mirrorFact(fact('fa1b2c3', 'Prefers dark roast coffee, black'));
  assert.equal(id, 1);
  const c = fake.calls[0];
  assert.equal(c.bin, '/fake/engram');
  assert.deepEqual(c.args, ['save', 'Jarvis: Prefers dark roast coffee, black', 'Prefers dark roast coffee, black', '--type', 'preference', '--project', PROJECT, '--scope', 'personal', '--topic', 'jarvis/fact/fa1b2c3']);
  assert.equal(PROJECT, 'jarvis-assistant');
  assert.ok(c.opts.timeout > 0, 'every call has a timeout');
  // Saved again (same topic): the same Engram id, still one entry.
  assert.equal(await e.mirrorFact(fact('fa1b2c3', 'Prefers dark roast coffee, black, no sugar')), 1, 'upsert by topic');
  const map = JSON.parse(fs.readFileSync(e.file, 'utf8'));
  assert.deepEqual(Object.keys(map.facts), ['fa1b2c3']);
  assert.equal(map.facts.fa1b2c3.obs, 1);
  // Text that looks like a flag can't be read as one: it's an argument, with a space in front.
  await e.mirrorFact(fact('fdd0001', '--scope project hello'));
  assert.equal(fake.calls.at(-1).args[2], ' --scope project hello');
  // A long fact gets a short title.
  await e.mirrorFact(fact('fdd0002', 'Works as a backend engineer at a fintech startup in Madrid and mostly writes Go and some Rust these days'));
  const title = fake.calls.at(-1).args[1];
  assert.ok(title.startsWith('Jarvis: Works as a backend') && title.length <= 70, title);
  // An id that isn't a fact id is never put into a topic.
  assert.equal(await e.mirrorFact(fact('../x y', 'odd')), null);
  assert.equal(fake.calls.length, 4);
}

// ---- forgetting ----
{
  const fake = fakeEngram(), { e } = make(fake);
  await e.mirrorFact(fact('f000001', 'Likes tea'));
  await e.mirrorFact(fact('f000002', 'Lives in Madrid'));
  assert.equal(await e.forgetFact('f000001'), true);
  assert.deepEqual(fake.calls.at(-1).args, ['delete', '1']);
  assert.ok(!fake.live.has(1));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(e.file, 'utf8')).facts), ['f000002'], 'dropped from the map');
  assert.equal(await e.forgetFact('f000001'), false, 'not mirrored: nothing to delete');
  assert.equal(fake.calls.filter((c) => c.args[0] === 'delete').length, 1);
  // Forget everything: every mirrored one.
  await e.mirrorFact(fact('f000003', 'Has a dog called Rex'));
  assert.equal(await e.forgetAll(), 2);
  assert.equal(fake.live.size, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(e.file, 'utf8')).facts, {});
  // Already gone from Engram (deleted by hand): it still leaves the map.
  await e.mirrorFact(fact('f000004', 'Drinks oat milk'));
  fake.live.clear();
  assert.equal(await e.forgetFact('f000004'), true);
}

// ---- backfill and reconcile ----
{
  const fake = fakeEngram(), { e } = make(fake);
  const facts = [fact('f100001', 'Likes tea'), fact('f100002', 'Lives in Madrid')];
  const r = await e.backfill(facts);
  assert.equal(r.saved, 2);
  assert.equal(fake.calls.length, 2);
  assert.equal((await e.backfill(facts)).skipped, true, 'only once');
  assert.equal(fake.calls.length, 2);
  // Reconcile: a fact forgotten in Jarvis (any way: the panel, the tool, sync) is deleted; a new one saved; the
  // rest left alone.
  const r2 = await e.reconcile([fact('f100002', 'Lives in Madrid'), fact('f100003', 'Plays the guitar')]);
  assert.deepEqual({ saved: r2.saved, deleted: r2.deleted }, { saved: 1, deleted: 1 });
  assert.deepEqual(fake.calls.slice(2).map((c) => c.args[0]), ['delete', 'save']);
  // Nothing changed: no calls at all.
  const before = fake.calls.length;
  await e.reconcile([fact('f100002', 'Lives in Madrid'), fact('f100003', 'Plays the guitar')]);
  assert.equal(fake.calls.length, before);
  // A replaced fact (the old one forgotten, a new one added): old topic deleted, new one saved.
  await e.reconcile([fact('f100002', 'Lives in Madrid'), fact('f100004', 'Plays the electric guitar')]);
  assert.deepEqual(fake.calls.slice(before).map((c) => c.args.slice(0, 2)), [['delete', '3'], ['save', 'Jarvis: Plays the electric guitar']]);
  // The map survives a restart: a new mirror reading the same file has nothing to do.
  const e2 = createEngram({ bin: '/fake/engram', run: fake.run, file: e.file, log: () => {} });
  const n0 = fake.calls.length;
  assert.equal((await e2.backfill([fact('f100002', 'Lives in Madrid'), fact('f100004', 'Plays the electric guitar')])).skipped, true);
  await e2.reconcile([fact('f100002', 'Lives in Madrid'), fact('f100004', 'Plays the electric guitar')]);
  assert.equal(fake.calls.length, n0);
}
// Passes asked for while one runs are folded into one more pass, with the facts as they are then.
{
  const fake = fakeEngram(), { e } = make(fake);
  let facts = [fact('f200001', 'A')];
  const a = e.sync(() => facts), b = e.sync(() => facts);
  facts = [fact('f200001', 'A'), fact('f200002', 'B')];
  const c = e.sync(() => facts);
  await Promise.all([a, b, c]);
  assert.deepEqual(fake.calls.map((x) => x.args.at(-1)), ['jarvis/fact/f200001', 'jarvis/fact/f200002'], 'each fact saved once');
}
// Engram failing: the pass stops, logs once, and waits before trying again; the map keeps what's left to do.
{
  let broken = true;
  const fake = fakeEngram({ fail: () => broken }), { e, logs } = make(fake);
  const r = await e.reconcile([fact('f300001', 'A'), fact('f300002', 'B')]);
  assert.equal(r.failed, true);
  assert.equal(fake.calls.length, 1, 'stops at the first failure');
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify(logs).includes('something broke'), 'stderr (which can carry the text) is never logged');
  assert.equal((await e.reconcile([fact('f300001', 'A')])).skipped, 'backoff');
  assert.equal(fake.calls.length, 1);
  broken = false;
  const e2 = createEngram({ bin: '/fake/engram', run: fake.run, file: e.file, log: () => {} });
  assert.equal((await e2.reconcile([fact('f300001', 'A'), fact('f300002', 'B')])).saved, 2, 'a later pass catches up');
}

// ---- recall ----
{
  const searches = {
    coffee: found(
      block(1, 1, 'preference', 'Jarvis: Prefers dark roast coffee', 'Prefers dark roast coffee, black', 'jarvis-assistant', 'personal'),
      block(2, 7, 'preference', 'Coffee order', 'Orders a flat white at the office', 'jarvis-assistant', 'personal'),
      block(3, 2, 'decision', 'Auth uses JWT', 'The coffee shop app auth uses JWT tokens', 'shopapp'),
    ),
    shop: found(block(1, 2, 'decision', 'Auth uses JWT', 'The coffee shop app auth uses JWT tokens', 'shopapp'), block(2, 9, 'bugfix', 'Fixed cart total', 'Cart total rounded twice', 'shopapp')),
  };
  const fake = fakeEngram({ searches }), { e, logs } = make(fake);
  const r = await e.recall('what coffee shop do I like', { ownFacts: ['Prefers dark roast coffee, black.'] });
  // One search per keyword, across every project; own notes split from other projects'.
  assert.deepEqual(fake.calls.map((c) => c.args), [['search', 'coffee', '--all', '--limit', '8'], ['search', 'shop', '--all', '--limit', '8']]);
  assert.ok(fake.calls.every((c) => c.opts.timeout <= 1500), 'short timeout');
  assert.deepEqual(r.own.map((x) => x.id), [7], 'a fact Jarvis already has is left out');
  assert.deepEqual(r.projects.map((x) => [x.id, x.project]), [[2, 'shopapp'], [9, 'shopapp']], 'found by more keywords first, each once');
  assert.ok(r.projects.every((x) => x.project !== PROJECT));
  const text = recallText(r);
  assert.match(text, /^From your Engram memory/);
  assert.match(text, /- Coffee order: Orders a flat white at the office/);
  assert.match(text, /From your projects:\n- shopapp: Auth uses JWT: The coffee shop app auth uses JWT tokens/);
  assert.ok(text.indexOf('Coffee order') < text.indexOf('From your projects'), 'own notes first');
  assert.equal(recallText({ own: [], projects: [] }), '', 'nothing found: no section');
  assert.ok(logs.some((l) => l.recall === 3) && !JSON.stringify(logs).includes('coffee'), 'counts logged, never the words');
}
// A mirrored fact is never recalled, even when its text drifted (a delete that failed would bring it back).
{
  const fake = fakeEngram({ searches: { tea: found(block(1, 1, 'preference', 'Jarvis: Likes tea', 'Likes green tea', 'jarvis-assistant', 'personal')) } });
  const { e } = make(fake);
  await e.mirrorFact(fact('f400001', 'Likes tea'));
  assert.deepEqual((await e.recall('tea', { ownFacts: [] })).own, []);
}
// Capped: 8 notes, 300 characters each.
{
  const many = Array.from({ length: 8 }, (_, i) => block(i + 1, 100 + i, 'manual', `Note ${i}`, 'x'.repeat(500), `proj${i}`));
  const fake = fakeEngram({ searches: { deploy: found(...many), release: found(...many.map((b) => b.replace(/#10(\d)/, '#20$1'))) } });
  const { e } = make(fake);
  const r = await e.recall('deploy release', { ownFacts: [] });
  assert.equal(r.own.length + r.projects.length, 8);
  assert.ok([...r.own, ...r.projects].every((x) => x.text.length <= 300));
}
// Timeouts and failures: nothing recalled, one log line, and the request goes on.
{
  const fake = fakeEngram({ slow: () => true }), { e, logs } = make(fake, { timeout: 30 });
  const t0 = Date.now();
  const r = await e.recall('deploy release', { ownFacts: [] });
  assert.deepEqual(r, { own: [], projects: [] });
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(logs.filter((l) => l.recallFailed).length, 1, 'logged once');
  const f2 = fakeEngram({ fail: () => true }), m2 = make(f2);
  assert.deepEqual(await m2.e.recall('deploy release', { ownFacts: [] }), { own: [], projects: [] });
  assert.equal(m2.logs.filter((l) => l.recallFailed).length, 1);
  const f3 = fakeEngram(), m3 = make(f3);
  assert.deepEqual(await m3.e.recall('the and of', { ownFacts: [] }), { own: [], projects: [] });
  assert.equal(f3.calls.length, 0, 'no telling words: no search');
}
// A run() that throws (a broken spawn) is a failure like any other.
{
  const { e, logs } = make({ run: () => { throw new Error('spawn EACCES'); } });
  assert.equal(await e.mirrorFact(fact('f500001', 'A')), null);
  assert.deepEqual(await e.recall('deploy', { ownFacts: [] }), { own: [], projects: [] });
  assert.ok(logs.length >= 1);
}

// ---- finding the binary ----
{
  const bin = path.join(tmp, 'bin'), other = path.join(tmp, 'other');
  fs.mkdirSync(bin); fs.mkdirSync(other);
  const exe = path.join(bin, process.platform === 'win32' ? 'engram.exe' : 'engram');
  fs.writeFileSync(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(findEngram({ env: { PATH: [other, bin].join(path.delimiter) }, extra: [] }), exe, 'found on PATH');
  assert.equal(findEngram({ env: { PATH: other }, extra: [bin] }), exe, 'or in the usual install folders');
  assert.equal(findEngram({ env: { PATH: other }, extra: [] }), null, 'not there');
  assert.equal(findEngram({ env: { PATH: bin, JARVIS_ENGRAM: 'off' }, extra: [] }), null, 'turned off');
  assert.equal(findEngram({ env: { PATH: other, JARVIS_ENGRAM: exe }, extra: [] }), exe, 'named');
  assert.equal(findEngram({ env: { PATH: bin, JARVIS_DATA_DIR: tmp }, extra: [] }), null, 'tests and benchmarks never use the real one');
  if (process.platform !== 'win32') {
    const plain = path.join(other, 'engram');
    fs.writeFileSync(plain, 'not runnable', { mode: 0o644 });
    assert.equal(findEngram({ env: { PATH: other }, extra: [] }), null, 'a file that can\'t run is not it');
  }
}

// ---- wiring in the sidecar and the panel (source checks, like prompt.test.mjs) ----
// Line ends as \n whatever the checkout uses (Windows checks out \r\n), so the line-spanning checks below hold there too.
const side = fs.readFileSync(fileURLToPath(new URL('../sidekick.mjs', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const panel = fs.readFileSync(fileURLToPath(new URL('../../../panel/panel.js', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
assert.match(side, /from '\.\/engram\.mjs'/, 'the sidecar uses engram.mjs');
assert.match(side, /\n  engram: null, \/\/ /, 'the setting: null follows whether engram is found');
assert.match(side, /const engramOn = \(\) => !!engram && config\.engram !== false;/, 'on by default when found, off when turned off');
assert.match(side, /else if \(id === 'engram'\) \{/, 'the panel toggle is handled');
assert.match(side, /engram: \{ available: !!engram, on: engramOn\(\) \}/, 'the panel learns whether it is there and on');
for (const where of [/async function learnFacts\(facts\) \{[^]{0,300}?mirrorSoon\(\)/, /id\.startsWith\('forget:'\)\) \{ await forgetFact\(id\.slice\(7\)\); mirrorSoon\(\);/, /id === 'forgetall:yes'\) \{ const n = await clearFacts\(\); mirrorSoon\(\);/, /m\.type === 'chat_forget'[^\n]*mirrorSoon\(\)/, /logLine\('sync', \{ applied: true[^\n]*\n\s*mirrorSoon\(\);/])
  assert.match(side, where, `facts reach Engram: ${where}`);
assert.match(side, /if \(engramOn\(\)\) engram\.sync\(listFacts\)/, 'mirroring only while on');
assert.match(side, /const recalled = recallFor\(text/, 'recall starts early in the request');
assert.match(side, /engramNow = await recalled;\n\s*const ctl = controller;\n\s*watch = stallWatch\([^\n]*\n\s*for await \(const e of agentEvents\(agent\.prompt\(content\)\)\)/, 'and is waited for (with a cap) just before the model call, before the stall watch starts');
assert.match(side, /return Promise\.race\(\[found, late\]\)/, 'never longer than the cap');
assert.match(side, /if \(!engramOn\(\) \|\| skip\) return Promise\.resolve\(''\);/, 'off: no searches');
assert.match(side, /const esig = live\.engram \? sigOf\(live\.engram\) : null, esend = !!esig && esig !== carriedE;/, 'the Engram section is sent only when there is one and it changed');
assert.match(side, /return \{ turn, memory, engram: live \? '' : engramNow \};/, 'Live calls are left as they were');
assert.match(panel, /state\.engram\?\.available \? toggle\(t\('Engram memory'\), [^\n]*state\.engram\.on, \(\) => act\('engram'\), 'engram'\)/, 'the Memory page has the toggle, only when Engram is there');

fs.rmSync(tmp, { recursive: true, force: true });
console.log('engram tests: passed');

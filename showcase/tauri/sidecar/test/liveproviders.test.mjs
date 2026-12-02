// Live voice providers (liveproviders.mjs): one card per provider says which protocol adapter runs it, where its key
// comes from, its models and voices, whether it takes images, and whether Jarvis's own level-based cut-in runs (Gemini:
// yes; Grok decides turns with its own server voice detection). Gemini is the default. Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIVE_PROVIDERS, declarationsFor, liveProviderOf } from '../liveproviders.mjs';
import { liveDeclarations } from '../livebrain.mjs';
import { DEFAULT_LIVE_MODEL } from '../voicemode.mjs';
import { z } from 'zod';

const { gemini, grok } = LIVE_PROVIDERS;
for (const card of Object.values(LIVE_PROVIDERS)) {
  for (const k of ['id', 'label', 'adapter', 'keyFrom', 'defaultModel', 'defaultVoice']) assert.ok(card[k], `${card.id} has ${k}`);
  assert.equal(typeof card.images, 'boolean', `${card.id} says whether it takes images`);
  assert.equal(typeof card.localCutIn, 'boolean', `${card.id} says whether the local cut-in runs`);
  assert.ok(Array.isArray(card.voices) && card.voices.includes(card.defaultVoice), `${card.id}'s default voice is one of its voices`);
}
assert.deepEqual([gemini.adapter, gemini.keyFrom, gemini.defaultModel, gemini.images, gemini.localCutIn], ['gemini', 'gemini', DEFAULT_LIVE_MODEL, true, true]);
assert.deepEqual([grok.adapter, grok.keyFrom, grok.images, grok.localCutIn], ['realtime', 'xai', false, false]);
assert.equal(grok.url, 'wss://api.x.ai/v1/realtime');
assert.equal(grok.defaultModel, 'grok-voice-3.0');
assert.equal(grok.defaultVoice, 'eve');
assert.deepEqual([grok.inRate, grok.outRate], [16000, 24000]);

// The provider a config picks: Gemini unless a known other one is set.
assert.equal(liveProviderOf({}), gemini);
assert.equal(liveProviderOf({ liveProvider: 'grok' }), grok);
assert.equal(liveProviderOf({ liveProvider: 'nonsense' }), gemini);

// Tools in each protocol's shape: Gemini's as before, the Realtime protocol's flat functions.
const tools = [{ name: 'remember', description: 'Save a fact', parameters: z.object({ fact: z.string() }) }, { name: 'web_search', description: 'Search', parameters: z.object({ query: z.string() }) }];
const slow = new Set(['web_search']);
assert.deepEqual(declarationsFor(gemini, tools, slow), liveDeclarations(tools, slow), 'Gemini unchanged');
const flat = declarationsFor(grok, tools, slow);
assert.deepEqual(flat.map((t) => [t.type, t.name, t.description]), [['function', 'remember', 'Save a fact'], ['function', 'web_search', 'Search']]);
assert.equal(flat[0].parameters.type, 'object');
assert.deepEqual(Object.keys(flat[0].parameters.properties), ['fact']);
assert.ok(!flat.some((t) => 'behavior' in t), 'no Gemini-only fields');
console.log('live provider tests: passed');

// The brain runs the provider's adapter (by its card) and, for one without pictures, sends none: a tool's picture
// becomes a line in its answer, and a screen area shown in the call becomes a note telling her she can't see it.
{
  const { createLiveBrain, NO_IMAGES_NOTE, NO_IMAGES_TOOL } = await import('../livebrain.mjs');
  const made = [], pushed = { images: 0, notes: [] , responses: [] };
  let emitUp = null;
  const fakeAdapter = (opts) => {
    made.push(opts); emitUp = opts.emit;
    return { state: 'listening', start() {}, stop() {}, pushAudio() {}, pushImage() { pushed.images++; }, pushNote(t) { pushed.notes.push(t); }, respond(r) { pushed.responses.push(...r); } };
  };
  const shot = { name: 'take_screenshot', description: 'Look', parameters: z.object({}), execute: async () => ({ content: [{ type: 'text', text: 'Safari is open.' }, { type: 'image', data: 'AAAA', mediaType: 'image/png' }] }) };
  const brain = createLiveBrain({ emit: () => {}, tools: [shot], system: () => 'You are Jarvis.', provider: grok, adapters: { realtime: fakeAdapter }, key: 'k' });
  assert.equal(made.length, 1, 'the realtime adapter made the call');
  assert.equal(made[0].card, grok, 'and got the card');
  assert.deepEqual(made[0].tools().map((t) => t.name), ['take_screenshot'], 'tools in the flat shape');
  emitUp({ type: 'toolCall', calls: [{ id: 'c1', name: 'take_screenshot', args: {} }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pushed.images, 0, 'no picture sent');
  assert.match(pushed.responses[0].response.output, /Safari is open\./);
  assert.ok(pushed.responses[0].response.output.includes(NO_IMAGES_TOOL), 'the answer says a picture came back');
  brain.pushImage('BBBB', 'image/png');
  assert.equal(pushed.images, 0);
  assert.deepEqual(pushed.notes, [NO_IMAGES_NOTE], 'a shown area becomes a note');
  assert.throws(() => createLiveBrain({ emit: () => {}, tools: [], system: () => '', provider: grok, adapters: {} }), /No Live adapter/);
}
// Eyes for a provider without pictures: the chat's model describes each picture, and the call gets the words.
{
  const { createLiveBrain, NO_IMAGES_NOTE, NO_IMAGES_TOOL } = await import('../livebrain.mjs');
  const pushed = { images: 0, notes: [], responses: [] };
  let emitUp = null, fail = false;
  const asked = [];
  const see = async (pictures, { hint, signal }) => {
    asked.push({ pictures, hint, signal: !!signal });
    if (fail) throw new Error('no vision');
    return 'A Safari window with the Rome flight search, cheapest at EUR 89.';
  };
  const fakeAdapter = (opts) => {
    emitUp = opts.emit;
    return { state: 'listening', start() {}, stop() {}, pushAudio() {}, pushImage() { pushed.images++; }, pushNote(t) { pushed.notes.push(t); }, respond(r) { pushed.responses.push(...r); } };
  };
  const shot = { name: 'take_screenshot', description: 'Look', parameters: z.object({}), execute: async () => ({ content: [{ type: 'text', text: 'Safari is open.' }, { type: 'image', data: 'AAAA', mediaType: 'image/png' }] }) };
  const brain = createLiveBrain({ emit: () => {}, tools: [shot], system: () => 'You are Jarvis.', provider: grok, adapters: { realtime: fakeAdapter }, key: 'k', see });

  // A tool's picture: described, and the description is in its answer (no picture sent to Grok).
  emitUp({ type: 'toolCall', calls: [{ id: 'c1', name: 'take_screenshot', args: {} }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pushed.images, 0, 'still no picture sent');
  const out = pushed.responses[0].response.output;
  assert.match(out, /Safari is open\./);
  assert.match(out, /EUR 89/, 'the description is in the answer');
  assert.ok(!out.includes(NO_IMAGES_TOOL), 'not the "can\'t see" line');
  assert.deepEqual(asked[0].pictures, [{ type: 'image', data: 'AAAA', mediaType: 'image/png' }], 'the picture went to the describer');
  assert.match(asked[0].hint, /Safari is open\./, 'with what the tool said, for context');
  assert.equal(asked[0].signal, true, 'and the call\'s signal, so a cancelled call stops it');

  // A screen area shown in the call: described into a note.
  brain.pushImage('BBBB', 'image/jpeg');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pushed.images, 0);
  assert.equal(pushed.notes.length, 1);
  assert.match(pushed.notes[0], /They showed you part of their screen/);
  assert.match(pushed.notes[0], /EUR 89/);
  assert.deepEqual(asked[1].pictures, [{ type: 'image', data: 'BBBB', mediaType: 'image/jpeg' }]);

  // The describer fails (no vision, no credit): as before, the call says it can't see.
  fail = true; pushed.responses.length = 0; pushed.notes.length = 0;
  emitUp({ type: 'toolCall', calls: [{ id: 'c2', name: 'take_screenshot', args: {} }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(pushed.responses[0].response.output.includes(NO_IMAGES_TOOL), 'falls back to the "can\'t see" line');
  brain.pushImage('CCCC', 'image/png');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(pushed.notes, [NO_IMAGES_NOTE], 'and the "can\'t see" note');
}
// The describer is wired from the chat's model, for Live calls only.
{
  const side = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
  const live = side.slice(side.indexOf('async function liveBrainFor('), side.indexOf('\n}\n', side.indexOf('async function liveBrainFor(')));
  assert.match(live, /see: describePictures/, 'Live gets eyes from the chat model');
  assert.match(side, /async function describePictures\(pictures, \{ hint, signal \}\)/);
  assert.match(side, /oneShot\(\{ \.\.\.\(await sideRoute\(\)\), system: LOOK_PROMPT/);
}
console.log('live provider brain tests: passed');

// A call's error card names the provider in use and where its key goes; Gemini's wording stays as it was.
{
  const { liveErrorText } = await import('../livecall.mjs');
  assert.match(liveErrorText('key', grok), /Grok Voice needs your xAI key\. Add it on the Model page/);
  assert.match(liveErrorText('network', grok), /couldn't reach Grok Voice/);
  assert.equal(liveErrorText('key', gemini), liveErrorText('key'), 'Gemini as before');
  assert.equal(liveErrorText('dropped', grok), liveErrorText('dropped'));
}
console.log('live provider error tests: passed');

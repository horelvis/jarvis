// Live voice providers: one card per provider, so adding one is a card (and an adapter only for a new protocol).
// Every adapter speaks the same contract to livebrain.mjs and livecall.mjs (live.mjs's header lists it): the events
// state, turn, audio {id, rate, pcm}, audioEnd, caption {who, text, done}, interrupted, toolCall {calls},
// toolCancel {ids} and error {reason, message}; the methods start, stop, pushAudio, pushImage, pushNote, respond.
//   adapter     'gemini' (live.mjs, Google's Live API) or 'realtime' (realtime.mjs, the OpenAI Realtime protocol)
//   keyFrom     the sign-in key it uses (gg-core's auth key, as the Model page stores it)
//   images      whether a picture (a screen area, a screenshot) can go into the call
//   localCutIn  whether Jarvis's own level-based cut-in and echo gating run (livecall.mjs CUT_IN). Grok decides turns
//               and interruptions with its own server voice detection, so it doesn't.
import { GEMINI_DEFAULT_VOICE, GEMINI_VOICES } from './gemini.mjs';
import { liveDeclarations } from './livebrain.mjs';
import { DEFAULT_LIVE_MODEL } from './voicemode.mjs';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';

export const LIVE_PROVIDERS = {
  gemini: {
    id: 'gemini', label: 'Gemini Live', adapter: 'gemini', keyFrom: 'gemini',
    defaultModel: DEFAULT_LIVE_MODEL, voices: GEMINI_VOICES.map((v) => v.id), defaultVoice: GEMINI_DEFAULT_VOICE,
    images: true, localCutIn: true,
  },
  // docs.x.ai: model-capabilities/audio/speech-to-speech and voice-realtime.ws.json (checked 2026-11-30).
  grok: {
    id: 'grok', label: 'Grok Voice', adapter: 'realtime', keyFrom: 'xai',
    url: 'wss://api.x.ai/v1/realtime', defaultModel: 'grok-voice-3.0',
    // GET /v1/tts/voices' documented list; custom voice ids also work there.
    voices: ['eve', 'ara', 'leo', 'rex', 'sal', 'atlas', 'naksh', 'castor', 'lumen', 'sirius', 'ursa', 'celeste', 'cosmo', 'rigel',
      'altair', 'carina', 'helios', 'helix', 'iris', 'kepler', 'luna', 'lux', 'orion', 'perseus', 'zagan', 'zenith'],
    defaultVoice: 'eve',
    inRate: 16000, outRate: 24000, images: false, localCutIn: false,
  },
};

/** The provider a config picks: Gemini unless another known one is set. */
export const liveProviderOf = (config = {}) => LIVE_PROVIDERS[config.liveProvider] ?? LIVE_PROVIDERS.gemini;

/** The tools in a provider's protocol shape: Gemini's function declarations, or the Realtime protocol's flat functions. */
export function declarationsFor(card, tools, slow) {
  if (card.adapter === 'gemini') return liveDeclarations(tools, slow);
  const out = [];
  for (const t of tools) {
    let schema;
    try { schema = resolveToolSchema(t); } catch { continue; } // unconvertible schema: left out, as for Gemini
    out.push({ type: 'function', name: t.name, description: t.description, parameters: schema });
  }
  return out;
}

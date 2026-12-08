// Live voice cards that are plain data, with nothing from Node, so the phone's page can use them too
// (liveproviders.mjs holds the full list and what each field means).

// docs.x.ai: model-capabilities/audio/speech-to-speech and voice-realtime.ws.json (checked 2026-11-30).
export const GROK_CARD = {
  id: 'grok', label: 'Grok Voice', adapter: 'realtime', keyFrom: 'xai',
  url: 'wss://api.x.ai/v1/realtime', defaultModel: 'grok-voice-3.0',
  // GET /v1/tts/voices' documented list; custom voice ids also work there.
  voices: ['eve', 'ara', 'leo', 'rex', 'sal', 'atlas', 'naksh', 'castor', 'lumen', 'sirius', 'ursa', 'celeste', 'cosmo', 'rigel',
    'altair', 'carina', 'helios', 'helix', 'iris', 'kepler', 'luna', 'lux', 'orion', 'perseus', 'zagan', 'zenith'],
  defaultVoice: 'eve',
  inRate: 16000, outRate: 24000, images: false, localCutIn: false,
  // Tools the provider runs itself, with nothing to answer from here: the phone's call asks for them.
  search: [{ type: 'web_search' }, { type: 'x_search' }],
};

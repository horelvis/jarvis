// The setup code that carries the cloud agent's settings from the desktop to the phone, so nobody types an API key
// on a phone keyboard: the desktop shows it as a QR code (cloudqr.mjs) and Jarvis on iOS reads it with the camera.
// It holds the API key, so it is only ever drawn or copied when the user asks, and never logged.
//   jarvis-cloud:1:{"k":"<API key>","a":"agent_…","e":"env_…","v":["vlt_…"],"c":5,"x":"<xAI key>"}
// v, c and x are optional. x is the key for live voice (Grok Voice); a phone that doesn't know it ignores it.
// No Node built-ins here: this file is bundled into the phone's page too.
const PREFIX = 'jarvis-cloud:';
const MAX = 2000;

/** What cloudSettings returned (and the xAI key, when one is saved) → the setup code. Throws when those settings
 *  couldn't start a session themselves. */
export function linkText(s, { xai = null } = {}) {
  if (!s || s.error) throw new Error(s?.error ?? 'no cloud agent is set up');
  if (!s.apiKey) throw new Error('no Anthropic API key is saved for cloud agents');
  const o = { k: s.apiKey, a: s.agent, e: s.environment };
  if (s.vaults?.length) o.v = s.vaults;
  if (s.cap != null) o.c = s.cap;
  if (xai) o.x = xai;
  return `${PREFIX}1:${JSON.stringify(o)}`;
}

const DAMAGED = 'This setup code is damaged. Show it again on your computer.';
const id = (prefix, v) => typeof v === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(v) && v.length <= 100;

const secret = (v) => typeof v === 'string' && /^[\x21-\x7e]{20,300}$/.test(v);

/** A scanned or pasted code → { ok: true, key, agent, environment, vaults, cap, xai } with vaults and cap as the phone's
 *  settings keep them (text) and xai '' when the code has no xAI key, or { ok: false, error }. Everything in it is checked: a QR code can come from anyone. */
export function readLink(text) {
  text = String(text ?? '').trim();
  if (!text.startsWith(PREFIX) || text.length > MAX) return { ok: false, error: "That isn't a Jarvis setup code. On your computer: Settings → Agents → Cloud agent → Connect an iPhone." };
  const rest = text.slice(PREFIX.length), colon = rest.indexOf(':');
  if (rest.slice(0, colon) !== '1') return { ok: false, error: 'This setup code is from a newer version of Jarvis. Update Jarvis on this iPhone.' };
  let o;
  try { o = JSON.parse(rest.slice(colon + 1)); } catch { return { ok: false, error: DAMAGED }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, error: DAMAGED };
  const vaults = o.v ?? [], cap = o.c ?? null;
  const fine = secret(o.k) && (o.x === undefined || secret(o.x)) && id('agent', o.a) && id('env', o.e)
    && Array.isArray(vaults) && vaults.length <= 20 && vaults.every((v) => id('vlt', v))
    && (cap === null || (typeof cap === 'number' && Number.isFinite(cap) && cap >= 0.01 && cap <= 1e6));
  if (!fine) return { ok: false, error: DAMAGED };
  return { ok: true, key: o.k, agent: o.a, environment: o.e, vaults: vaults.join(', '), cap: cap === null ? '' : String(cap), xai: o.x ?? '' };
}

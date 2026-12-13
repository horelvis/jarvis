// The setup code that carries the cloud agent's settings from the desktop to the phone, so nobody types an API key
// on a phone keyboard: the desktop shows it as a QR code (cloudqr.mjs) and Jarvis on iOS reads it with the camera.
// It holds the API key, so it is only ever drawn or copied when the user asks, and never logged.
//   jarvis-cloud:1:{"k":"<API key>","a":"agent_…","e":"env_…","v":["vlt_…"],"c":5,"x":"<xAI key>","n":"Ana"}
// v, c, x and n are optional. x is the key for live voice (Grok Voice); a phone that doesn't know it ignores it.
// n is who the phone is for, when the code was made for someone else in the house (linkFor): the same agent and keys,
// with their vaults (their accounts) instead of yours.
// No Node built-ins here: this file is bundled into the phone's page too.
const PREFIX = 'jarvis-cloud:';
const MAX = 2000;

// A person's name, as it is told to the agent: up to four words of letters (with ' and -) and 40 characters, starting
// with a letter, so a code can't slip it a sentence of instructions.
const NAME = /^(?=.{1,40}$)\p{L}[\p{L}\p{M}'’-]*(?: [\p{L}\p{M}'’-]+){0,3}$/u;
const MAX_VAULTS = 20;
/** A name as typed → the name as kept ('' when nothing was typed), or null when it can't be one. */
export function personName(text) {
  if (text == null) return '';
  if (typeof text !== 'string') return null;
  const name = text.replace(/^ +| +$/g, '').replace(/ +/g, ' '); // spaces only: a line break is not part of a name
  return !name || NAME.test(name) ? name : null;
}

/** What Connect an iPhone was told about who the code is for (a name, their vault ids, both as typed) →
 *  { name, vaults }, null when nothing was typed (the code is your own), or { error }. */
export function linkFor(name, vaults) {
  const who = personName(name);
  if (who === null) return { error: "That name can't be used: letters and spaces only, up to 40" };
  if (vaults != null && typeof vaults !== 'string') return { error: 'The vault ids must be text' };
  const ids = String(vaults ?? '').split(/[\s,]+/).filter(Boolean);
  if (ids.length > MAX_VAULTS || ids.some((v) => !id('vlt', v))) return { error: 'A vault id looks like vlt_…: check the ones you typed' };
  return who || ids.length ? { name: who, vaults: ids } : null;
}

/** What cloudSettings returned (and the xAI key, when one is saved) → the setup code. Throws when those settings
 *  couldn't start a session themselves. person (from linkFor) makes it someone else's code: it carries their vaults
 *  only, never the ones saved here, so a name with no vault gets no accounts at all. */
export function linkText(s, { xai = null, person = null } = {}) {
  if (!s || s.error) throw new Error(s?.error ?? 'no cloud agent is set up');
  if (!s.apiKey) throw new Error('no Anthropic API key is saved for cloud agents');
  const o = { k: s.apiKey, a: s.agent, e: s.environment };
  const vaults = person ? person.vaults : s.vaults;
  if (vaults?.length) o.v = vaults;
  if (s.cap != null) o.c = s.cap;
  if (xai) o.x = xai;
  if (person?.name) o.n = person.name;
  // Plain ASCII, whatever the name: every QR reader agrees on it.
  return `${PREFIX}1:${JSON.stringify(o).replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`;
}

const DAMAGED = 'This setup code is damaged. Show it again on your computer.';
function id(prefix, v) { return typeof v === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9]+$`).test(v) && v.length <= 100; }

const secret = (v) => typeof v === 'string' && /^[\x21-\x7e]{20,300}$/.test(v);

/** A scanned or pasted code → { ok: true, key, agent, environment, vaults, cap, xai, name } with vaults and cap as the phone's
 *  settings keep them (text), xai '' when the code has no xAI key and name '' when it is nobody's in particular, or { ok: false, error }. Everything in it is checked: a QR code can come from anyone. */
export function readLink(text) {
  text = String(text ?? '').trim();
  if (!text.startsWith(PREFIX) || text.length > MAX) return { ok: false, error: "That isn't a Jarvis setup code. On your computer: Settings → Model → Cloud & Docker → Connect an iPhone." };
  const rest = text.slice(PREFIX.length), colon = rest.indexOf(':');
  if (rest.slice(0, colon) !== '1') return { ok: false, error: 'This setup code is from a newer version of Jarvis. Update Jarvis on this iPhone.' };
  let o;
  try { o = JSON.parse(rest.slice(colon + 1)); } catch { return { ok: false, error: DAMAGED }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, error: DAMAGED };
  const vaults = o.v ?? [], cap = o.c ?? null;
  const fine = secret(o.k) && (o.x === undefined || secret(o.x)) && id('agent', o.a) && id('env', o.e)
    && (o.n === undefined || (typeof o.n === 'string' && NAME.test(o.n) && personName(o.n) === o.n))
    && Array.isArray(vaults) && vaults.length <= MAX_VAULTS && vaults.every((v) => id('vlt', v))
    && (cap === null || (typeof cap === 'number' && Number.isFinite(cap) && cap >= 0.01 && cap <= 1e6));
  if (!fine) return { ok: false, error: DAMAGED };
  return { ok: true, key: o.k, agent: o.a, environment: o.e, vaults: vaults.join(', '), cap: cap === null ? '' : String(cap), xai: o.x ?? '', name: o.n ?? '' };
}

/**
 * A setup code made while the panel was closed, kept for when it opens again: the Keychain asks before giving the key,
 * its window takes the panel's focus, and the panel hides when it loses it. Kept a short while and handed over once: a
 * code holds the API key. → { keep(code), take() → the code, or null }.
 */
export function codeHolder(ms = 20_000, now = Date.now) {
  let held = null;
  return {
    keep(code) { held = { code, until: now() + ms }; },
    take() { const h = held; held = null; return h && now() <= h.until ? h.code : null; },
  };
}

/**
 * Whether a code that found the panel closed is worth holding for it. why: what closed the panel (the shell says:
 * blur, icon, esc, panel); waited: ms since the code was asked for. Only a panel that lost its focus, and not long
 * ago: one the user closed stays closed.
 */
export const worthHolding = ({ why, waited }) => why === 'blur' && waited <= 120_000;

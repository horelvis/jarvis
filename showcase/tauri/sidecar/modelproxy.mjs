// The model proxy for container agents (containerrun.mjs), adapted from personal-bots (server/src/lib/model-proxy.ts,
// MIT, see THIRD_PARTY_NOTICES.md). A container holds only a placeholder token, one per agent; this proxy, on
// 127.0.0.1 in the sidecar, checks it and sends the request on to Anthropic with the user's real subscription token
// (`claude setup-token`), which never leaves this computer. The gate in front of the containers is its only caller.
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';

/** The provider paths Claude Code uses. Anything else is refused. */
export const MODEL_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens', '/api/hello']);
const PREFIX = '/cli-model/';

/** Headers that are not passed on: the caller's credentials, cookies and hop-by-hop headers. */
const DROP_REQUEST = new Set(['authorization', 'x-api-key', 'cookie', 'host', 'connection', 'keep-alive', 'transfer-encoding', 'te', 'upgrade', 'proxy-authorization', 'content-length', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']);
/** fetch already decoded the body, so its length and encoding no longer apply. */
const DROP_RESPONSE = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie']);

/** The token an agent's container uses for the model. Shaped like a subscription token so Claude Code accepts it. */
export const placeholderToken = (secret, agentId) => `sk-ant-oat01-jarvis-${crypto.createHmac('sha256', secret).update(`cli-model:${agentId}`).digest('hex')}`;

const sameToken = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** `/cli-model/<agentId>/<provider path>?query` → its parts, or null. Agent ids are Jarvis's (`a` and a few letters). */
export function parseModelUrl(url) {
  const raw = String(url ?? '');
  if (!raw.startsWith(PREFIX)) return null;
  const q = raw.indexOf('?'), pathPart = q < 0 ? raw : raw.slice(0, q), query = q < 0 ? '' : raw.slice(q);
  const rest = pathPart.slice(PREFIX.length), slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const agentId = rest.slice(0, slash), path = rest.slice(slash);
  if (!/^[a-z0-9]{1,12}$/.test(agentId)) return null;
  return { agentId, path, query };
}

/**
 * The proxy. token() gives the real subscription token (empty when none is saved); secret signs the placeholders.
 * → { handle(req, res), listen(host?) → port, close() }
 */
export function createModelProxy({ secret, token, upstream = 'https://api.anthropic.com', fetchImpl = fetch, log = () => {} }) {
  const refuse = (res, status, message) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: status === 401 ? 'authentication_error' : 'permission_error', message } }));
  };
  async function handle(req, res) {
    const at = parseModelUrl(req.url);
    if (!at) return refuse(res, 404, 'Not a model path.');
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim() || String(req.headers['x-api-key'] ?? '').trim();
    if (!given || !sameToken(given, placeholderToken(secret, at.agentId))) return refuse(res, 401, 'Not a token of this agent.');
    if (!MODEL_PATHS.has(at.path)) return refuse(res, 403, 'This path is not available to agents.');
    const real = String((await Promise.resolve(token()).catch(() => '')) ?? '').trim();
    if (!real) return refuse(res, 503, 'No Claude subscription token is saved for container agents. Run `claude setup-token` and paste it in Settings → Agents → Container agents.');
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQUEST.has(k.toLowerCase()) && v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
    headers.set('authorization', `Bearer ${real}`);
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    let up;
    try {
      up = await fetchImpl(`${upstream.replace(/\/+$/, '')}${at.path}${at.query}`, {
        method: req.method, headers, redirect: 'manual', signal: abort.signal,
        ...(hasBody ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      });
    } catch (e) {
      log('model_proxy', { error: String(e?.message ?? e).slice(0, 120) });
      return refuse(res, 502, `The model provider could not be reached (${String(e?.message ?? e).slice(0, 120)}).`);
    }
    const out = {};
    up.headers.forEach((v, k) => { if (!DROP_RESPONSE.has(k.toLowerCase())) out[k] = v; });
    res.writeHead(up.status, out);
    if (!up.body) return res.end();
    Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
  }
  let server = null;
  return {
    handle,
    listen(host = '127.0.0.1') {
      server = http.createServer((req, res) => { handle(req, res).catch((e) => { if (!res.headersSent) refuse(res, 500, String(e?.message ?? e).slice(0, 120)); else res.destroy(); }); });
      return new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, () => resolve(server.address().port)); });
    },
    close: () => new Promise((r) => (server ? server.close(() => r()) : r())),
  };
}

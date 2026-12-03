// Sign-in for a remote MCP connection that has its own OAuth app (a client ID, maybe a secret). gg's login first
// connects and lists the tools, and stops there if that works; some servers (Gmail) list their tools without signing
// in and only ask for it when a tool runs, so that sign-in ends without ever reaching the provider. This one always
// goes through the provider's consent when there are no tokens: the MCP SDK's auth() starts the authorization (the
// browser opens), gg's loopback address gets the browser back, and auth() exchanges the code. It uses gg's own
// provider and store, so the tokens land where gg's connections read them (~/.gg/mcp-auth.json).
import http from 'node:http';

const CALLBACK_PATH = '/oauth/callback';
// Text content only (never an attribute), so &, < and > are all that need escaping.
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px system-ui;margin:3em"><h1>${esc(title)}</h1><p>${esc(text)}</p></body>`;

// Google hands over a refresh token only when asked for offline access (and, on a repeat sign-in, only with
// prompt=consent); without it the sign-in lasts an hour. Other providers' pages stay as the SDK built them.
export function withOfflineAccess(u) {
  const url = new URL(u);
  if (url.hostname !== 'accounts.google.com') return url.toString();
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  return url.toString();
}

async function defaultDeps() {
  const [{ auth }, { McpOAuthProvider, McpOAuthStore }] = await Promise.all([import('@modelcontextprotocol/client'), import('@kenkaiiii/ggcoder/mcp')]);
  return { auth, McpOAuthProvider, McpOAuthStore };
}

/** Signs in to `url` as `name` with the saved client `clientId`; onUrl opens the consent page in the browser.
 * The scope is what the server publishes (the SDK's choice). Resolves { ok: true }, or throws a readable error. */
export async function forceLogin({ name, url, clientId, callbackPort = 41999, onUrl, timeoutMs = 180_000, deps = null }) {
  const { auth, McpOAuthProvider, McpOAuthStore } = deps ?? await defaultDeps();
  const store = new McpOAuthStore();
  const fresh = () => store.patch(name, { codeVerifier: undefined, state: undefined });
  await fresh(); // a half-finished attempt can't poison this one
  const provider = new McpOAuthProvider({ serverName: name, store, clientId, callbackPort, onRedirect: (u) => onUrl(withOfflineAccess(u)) });
  const expected = await provider.state();

  let gotCode, failed;
  const back = new Promise((res, rej) => { gotCode = res; failed = rej; });
  back.catch(() => {});
  const server = http.createServer((req, res) => {
    const q = new URL(req.url || '/', `http://localhost:${callbackPort}`);
    if (q.pathname !== CALLBACK_PATH) { res.writeHead(404).end('Not found'); return; }
    const bad = (why, err) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page("Sign-in didn't finish", why)); failed(err); };
    const err = q.searchParams.get('error'), code = q.searchParams.get('code');
    if (err) return bad(err, new Error(`The provider refused the sign-in: ${err}.`));
    if (q.searchParams.get('state') !== expected) return bad('This page belongs to another sign-in attempt.', new Error('The sign-in came back from another attempt (state mismatch).'));
    if (!code) return bad('No authorization code came back.', new Error('No authorization code came back from the provider.'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Signed in', 'You can close this tab and go back to Jarvis.'));
    gotCode(q.searchParams);
  });
  try {
    await new Promise((res, rej) => { server.once('error', rej); server.listen(callbackPort, '127.0.0.1', res); });
  } catch (e) {
    throw new Error(e?.code === 'EADDRINUSE' ? `Port ${callbackPort} is in use (another sign-in, or another app): close it and try again.` : `The sign-in couldn't start: ${e?.message ?? e}`);
  }
  const timer = setTimeout(() => failed(new Error('The sign-in timed out waiting for the browser.')), timeoutMs);
  timer.unref?.();
  try {
    // No tokens: this starts the authorization (the consent page opens) and says REDIRECT. Valid tokens: AUTHORIZED.
    if (await auth(provider, { serverUrl: url }) === 'AUTHORIZED') return { ok: true };
    const params = await back;
    const done = await auth(provider, { serverUrl: url, authorizationCode: params.get('code'), iss: params.get('iss') ?? undefined });
    if (done !== 'AUTHORIZED') throw new Error("The sign-in didn't finish: the provider didn't hand over a token.");
    return { ok: true };
  } finally {
    clearTimeout(timer);
    server.close();
    await fresh().catch(() => {});
  }
}
